# Workflow Guard — 机制细节 / Design Notes

## 1. 为什么是“钩子”而不是“提示词”

提示词护栏的失败模式，是模型在长上下文里逐渐忽略约束，或在压力下自行解释规则。DSH 的 `tools/pre-execute`、`tools/post-execute`、`agent/turn-stopping` 都是宿主 await 的接缝：插件的返回值直接改变行为（deny / block / steer），不经过模型。代价是确定性换来灵活性：规则只认代码能判定的东西。第四条接缝 `agent/created` 用于注入通用约定，它是软约束（模型可能忽略），作用是给“只装插件”的机器补齐默认工作习惯，而不是替代前三条。

## 2. 四个挂点与契约

```js
// 执行前：返回 deny 终止本次调用；ask 交给宿主确认 UI；allow/next 放行
ctx.on('tools/pre-execute', async (exec, next) => {
  return { kind: 'deny', reason: '...' }       // 拒绝
  return { kind: 'ask', reason, displayReason } // 询问
  return next()                                 // 放行
})

// 执行后：先跑下游，再观察结果；block 会把 feedback 作为工具结果回灌给模型
ctx.on('tools/post-execute', async (exec, result, next) => {
  const decision = await next()
  return { kind: 'block', feedback: [{ type: 'text', text }], info }
})

// 收尾：本可结束的一轮保持打开，直到模型补完验证
ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
  agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'workflow-guard' } }))
})

// 新会话：注入通用约定（软约束；同一 agent 只注入一次）
ctx.on('agent/created', async ({ agent }) => {
  await agent.inject(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'workflow-guard-conventions' } }))
})
```

以上形状取自 `@deepseek-ai/dsh-tools@0.2.2-rc.5`、`@deepseek-ai/dsh-agent@0.2.2-rc.5` 的类型声明，并与 `@deepseek-ai/dsh-hooks-claude-code` 的实现一致（后者自留了 `TODO(stop-loop-guard)`，说明连续强制继续必须由调用方限次；本插件用 `maxSteers` 做了这件事）。

## 3. 状态机

每个 agent 在内存里有一份 `{ dirty, verified, steers, turn }`：

1. 编辑工具成功（`post-execute` 的 `accept`）→ 记入 `dirty`，`verified=false`；
2. 同一文件语法检查失败 → 返回 `block`，不记为已验证；
3. 出现测试命令且结果成功（`isError=false` 或输出里没有非零 exit code）→ `recordVerified`，清空 `dirty`；
4. 收尾时有 `dirty` 且未验证 → `takeSteer`；同一轮最多 `maxSteers` 次，换轮归零。

## 4. 为什么动态 import `createUserMessage`

插件运行在 profile 的 `node_modules` 里，只保证解析得到 `@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery`。静态 import 任何 `@deepseek-ai/dsh-*` 私有包都有“装得上、跑不起来”的风险；因此 `createUserMessage` 先动态 import，失败时退化为同形状的纯对象（`id/role/content/source`）。工作目录服务同理：`ctx.get('workingDirectory')?.ensure(agent, signal)`，不可用就退回 `process.cwd()`。

## 5. 安全边界

- `failOpen: true` 是默认值：护栏自身出 bug 时不能把工作流卡死；需要“宁可卡住”的安全场景请显式改成 `false`。
- `maxSteers` 防的是“模型改不动 → 被无限 steer”的死循环；超过上限只告警并放行。
- 规则是正则，不是 shell 解析器：引号、变量展开、子 shell 可绕过；`&`、`;` 拼接的多段命令会被当作一整段文本匹配，可能误伤也可能漏判。
- 不读 `script_path`：`pwsh -File run.ps1` 里的危险内容不可见。要在这一层收紧，需要再加“脚本内容扫描”，属于后续扩展。

## 6. 验收矩阵

| 场景 | 期望 |
| --- | --- |
| `rm -rf /` | deny，调用不执行 |
| `rm -rf node_modules` | allow，正常执行 |
| `git push --force` | ask，弹确认 |
| `git push --force-with-lease` | allow |
| 写一个语法错误的 `.js` | block，模型收到报错 |
| 写一个合法 `.js` | allow，不打扰 |
| 改文件后直接结束本轮（有 test 脚本） | steer 一次，要求跑测试 |
| 测试通过后结束本轮 | 放行 |
| 同一轮反复不跑测试 | 第 3 次起放行并告警 |
| 新会话创建（`conventions.enabled: true`） | 注入一次通用约定，日志 `已注入通用约定` |
| `conventions.enabled: false` | 不注册 `agent/created`，不注入 |
| `mode: advise` | 一切放行，只记日志 |
| 工作区无 `scripts.test` | 收尾验证跳过 |

## 7. 排障

- 包装后看不到日志：看 DSH 进程 stderr / 插件详情页日志；日志前缀统一为 `workflow-guard:`。
- 规则没生效：确认 `mode` 是 `enforce`；确认工具名或参数形状被 `isShellTool` 识别（自定义 shell 工具名以 `_bash`/`_shell` 结尾也能识别）。
- 收到 ask 但没人点：宿主需要可用的确认 UI；纯自动化场景应改规则或改用 `advise`。
- 本机跑测试报 `spawn EPERM`：沙箱限制下 `node --test` 默认会为每个文件起子进程；用 `--test-isolation=none`（`npm test` 已内置）。

## 8. 扩展点

- 加规则：`rules.deny/ask` 里加 `{id, pattern, reason:{zh,en}}`；
- 加检查器：`lib/quickcheck.js` 里按扩展名分派（当前只处理 JS/JSON）；
- 加硬拦截层：在插件里再注册 `ctx.tools.guard`（单调、不可被下游撤销），用于“绝不允许”的红线；
- 记录审计：把每次命中追加到 `ctx.logger` 或工作区日志文件（注意不要写入用户仓库）。

---

## English summary

`dsh-workflow-guard` registers four host seams: `tools/pre-execute` (deny/ask by regex), `tools/post-execute` (syntax check with `node --check`, failure becomes `block` feedback), `agent/turn-stopping` (steer a continuation so tests run before the turn closes, capped by `maxSteers`) and `agent/created` (inject the shared conventions once as advisory context). Decisions on the first three are deterministic and awaited by the host. Private DSH packages are loaded dynamically with a literal fallback, because only Cordis and schemastery are guaranteed at runtime. `failOpen` defaults to true; rules are regexes and bypassable by shell quoting; `script_path` files are not inspected. See the acceptance matrix above for the expected behavior of each scenario.
