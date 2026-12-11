# dsh-workflow-guard（工作流护栏）

把 Claude Code Hooks 里最常用的三类“硬触发”搬到 DeepSeek Harness：**危险命令确定性拦截、编辑后语法错误回灌、收尾前必须验证**，外加一条**通用协作约定注入**（软约束）。前三条挂在宿主生命周期上，不经过模型判断，也不依赖提示词；第四条把默认规矩随插件带进每个会话。

## 四个机制

| 机制 | 挂点 | 触发条件 | 行为 |
| --- | --- | --- | --- |
| 命令拦截 | `tools/pre-execute` | shell 命令命中 deny/ask 规则 | `deny` 直接拒绝；`ask` 交给宿主确认 UI |
| 编辑快检 | `tools/post-execute` | 编辑 JS/CJS/MJS/JSON 后 `node --check` 失败 | `block` 并把检查器报错回灌给模型 |
| 收尾验证 | `agent/turn-stopping` | 本轮改过文件、尚未跑测试、能找到测试命令 | `steer` 要求补跑测试，每轮最多 2 次 |
| 约定注入 | `agent/created` | 新会话创建 | 把通用协作约定作为模型上下文注入一次（可关闭/覆盖） |

对比：提示词护栏靠模型自觉，前三条由宿主 await 并在插件拒绝时终止，模型没有绕过的余地；约定注入是软约束，用来补齐“装完即用”的默认规矩。

## 安装

推荐用 DSH 的 `plugin_manager` 工具：

- `install_bundle`，`target` 传本目录的**绝对路径**（例如 `D:\\chenjun\\DeepSeekWork\\dsh-plugins\\workflow-guard`）；
- 等结果返回“已应用”（`application: applied` / `nextStep` 为空），然后重启 DSH 进程。

也可以走 CLI（会转发给 pnpm）：

```powershell
dsh plugin --profile desktop add "D:\\chenjun\\DeepSeekWork\\dsh-plugins\\workflow-guard"
```

验收：

1. `plugin_manager list_plugins` 能看到 `dsh-workflow-guard`，且 `application` 不是 `pending`；
2. 新开会话执行 `rm -rf /`，应被拒绝且不产生执行；
3. 新开会话写一个语法错误的 JS 文件，应收到快检反馈；
4. 改文件后想结束本轮，应被要求先跑测试；
5. 新开会话问“你收到哪些系统补充规矩”，应能列出通用约定。

### 只有 tgz 的分发

本插件可以打成单文件 `dsh-workflow-guard-<版本>.tgz`，目标机器只需要 DSH 本体：

1. 在插件目录执行 `npm pack`，把生成的 tgz 拷到目标机器；
2. 用 `plugin_manager install_bundle`，`target` 传 tgz 的**绝对路径**（在 0.2.2-rc.5 上实测被接受，会就地替换旧的 link 安装）；若某个版本不接受 tgz，则回退到 profile 目录执行 `pnpm add file:<tgz>`，再把 `dsh-workflow-guard` 补进 `dsh.profile.bundles`；
3. 重启 DSH，按上面的验收逐条检查。

tgz 不含 `test/`，安装后无需 Node 工程依赖；插件本身零第三方依赖。

## 配置

在插件详情页或 `plugin_manager set_plugin` 里改；`cordis.patch.yml` 里的值是安装时的默认值。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `mode` | `enforce` | `enforce` 生效；`advise` 只记日志；`off` 完全关闭 |
| `failOpen` | `true` | 插件内部异常时放行，避免护栏自身卡死工作流 |
| `excludeGlobs` | node_modules/.git/dist/build/coverage/.tmp | 这些目录里的编辑不做快检 |
| `rules.deny` | 10 条灾难性规则 | 自定义后**整体替换**默认值 |
| `rules.ask` | 9 条高代价规则 | 同上 |
| `conventions.enabled` | `true` | 新会话注入通用约定 |
| `conventions.text` | 空（内置 10 条） | 整体替换注入文本 |
| `conventions.maxChars` | `6000` | 注入文本上限，超出截断 |
| `quickCheck.enabled` | `true` | 编辑后语法快检 |
| `quickCheck.timeoutMs` | `8000` | 单文件快检超时 |
| `turnStop.enabled` | `true` | 收尾验证 |
| `turnStop.maxSteers` | `2` | 每轮最多纠正次数，1–5 |
| `turnStop.command` | 空（自动探测） | 覆盖自动探测的测试命令 |

示例：

```yaml
config:
  mode: enforce
  conventions:
    enabled: true
    maxChars: 6000
  turnStop:
    maxSteers: 2
  rules:
    deny:
      - id: my-protected-dir
        pattern: '\\bdel\\s+/[sqf]\\s+D:\\\\data\\b'
        reason:
          zh: 禁止删除受保护数据目录
          en: Deleting the protected data directory is forbidden
```

## 通用约定注入

插件在 `agent/created` 时把一段通用协作约定作为模型上下文注入一次，默认 10 条：先计划后动手、改动最小化、中文注释、改完必验证、不伪造通过、危险命令先确认、失败如实报告、用用户的语言回复、不擅自 git 操作、不删用户文件与证据。文本开头会声明“与项目 AGENTS.md / CLAUDE.md 冲突时以项目文件为准”。

这条机制让“只装插件”的机器也拿到默认工作习惯，但它是**软约束**，不能替代项目规则和上面三条确定性钩子。

- 关闭：`conventions.enabled: false`（也可写 `conventions: false`）；
- 整体替换：把 `conventions.text` 写成自己的文本；
- 截断上限：`conventions.maxChars`（默认 6000 字符，超出会追加“已截断”提示）。

## 默认规则

**拒绝（deny）**：`rm -rf /`、`rm -rf ~`、`rm -rf $HOME`、`rm -rf C:\\\\`（以及 `--no-preserve-root` 变体）、PowerShell 递归删根、`rd /s /q C:\\\\`、`format`、`mkfs`、`dd` 写裸盘、`bcdedit`、`cipher /w`、`chmod -R 777 /`、fork 炸弹。

**询问（ask）**：`git push --force`（`--force-with-lease`/`--force-if-includes` 豁免）、`git reset --hard`、`git clean -fdx`、`git branch -D`、`npm/pnpm/yarn/bun publish`、`DROP/TRUNCATE TABLE/DATABASE`、关机重启、`diskpart`、全局安装。

## 误伤与回滚

- 只告警不拦截：`mode: advise`；
- 完全关闭：`mode: off`；
- 只替换某类规则：在 `rules.deny` 里给完整列表（局部合并没有实现，避免行为不可预测）；
- 卸载：`plugin_manager set_plugin` 禁用，或移除该 bundle 后重启。

已知误伤面：静态正则扫描整条命令文本，`echo "rm -rf /"` 这类“提到但不执行”的写法也会命中。需要精确语义时请把规则改窄，或改用 `advise` 观察一段时间。

## 限制（明确写出来，避免过度承诺）

- 只检查 `arguments.command`；`script_path` 和脚本文件内容不读；
- `run_code` 这类任意代码执行工具无法做静态判定；
- 快检只查语法，不查逻辑、类型与测试；
- 检查器起不来（受限沙箱、node 不可用）时按“跳过”处理并记日志，不会误报语法错误；
- 收尾验证只在“工作区根 `package.json` 存在非空 `scripts.test`”时生效；
- 每个 agent 的待验证状态在内存中，DSH 进程重启后清空；
- 规则是正则，不是 shell 解析器，复杂引用/变量展开可能绕过；
- 约定注入是软约束，模型仍可能忽略，不能替代项目 AGENTS.md；
- 每个新会话注入一次，默认文本约 500 字符（≈400–600 tokens）；不需要时用 `conventions.enabled: false` 关闭。

## 测试

```powershell
npm test
```

等价于 `node --test --test-isolation=none "test/*.test.mjs"`，共 37 项，覆盖规则命中/误伤、工具识别、配置回退、每轮限次与约定注入。

## 许可

MIT。

## English

See [README.md](./README.md) for the English version.
