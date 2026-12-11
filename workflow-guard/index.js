// dsh-workflow-guard：把“危险操作拦截 / 编辑后快检 / 收尾必验证”从提示词
// 提升为挂载在宿主生命周期上的确定性机制（三根挂点，无模型判断）。
import { readFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_DENY, DEFAULT_ASK, compileRules, extractCommand, isShellTool, isEditTool,
  extractFilePath, judgeCommand, isExcludedPath, isTestCommand,
} from './lib/policy.js'
import { quickCheck, supportsQuickCheck } from './lib/quickcheck.js'
import { stateOf, recordEdit, recordVerified, takeSteer, pendingChanges } from './lib/state.js'
import { buildConventionsText } from './lib/conventions.js'

export const name = 'workflow-guard'

const MODES = new Set(['enforce', 'advise', 'off'])
const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/.tmp/**']
const DEFAULT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.json']

/** 配置归一化：容错、限幅、非法值回退默认；导出供单测直接覆盖。 */
export function normalizeConfig(raw, warn = () => {}) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const rawRules = input.rules !== null && typeof input.rules === 'object' ? input.rules : {}
  const rawQuick = input.quickCheck !== null && typeof input.quickCheck === 'object' ? input.quickCheck : {}
  const rawStop = input.turnStop !== null && typeof input.turnStop === 'object' ? input.turnStop : {}
  // 注意：规则列表占用 rules.deny / rules.ask；“通用约定注入”用独立的 conventions 键，避免语义冲突。
  const rawConventions = input.conventions !== null && typeof input.conventions === 'object' ? input.conventions : {}
  let mode = input.mode
  if (!MODES.has(mode)) {
    if (mode !== undefined) warn(`未知 mode=${String(mode)}，回退 enforce`)
    mode = 'enforce'
  }
  const extensions = Array.isArray(rawQuick.extensions)
    ? rawQuick.extensions.filter(item => typeof item === 'string' && item.startsWith('.'))
    : DEFAULT_EXTENSIONS
  const maxSteers = Number.isInteger(rawStop.maxSteers) && rawStop.maxSteers >= 1 ? Math.min(rawStop.maxSteers, 5) : 2
  return {
    mode,
    failOpen: input.failOpen !== false,
    excludeGlobs: Array.isArray(input.excludeGlobs) && input.excludeGlobs.length > 0 ? input.excludeGlobs.filter(item => typeof item === 'string') : DEFAULT_EXCLUDE,
    rules: {
      deny: Array.isArray(rawRules.deny) ? rawRules.deny : DEFAULT_DENY,
      ask: Array.isArray(rawRules.ask) ? rawRules.ask : DEFAULT_ASK,
    },
    conventions: {
      // conventions: false 也可整体关闭；默认开启，注入内容见 lib/conventions.js。
      enabled: input.conventions === false ? false : rawConventions.enabled !== false,
      text: typeof rawConventions.text === 'string' ? rawConventions.text : '',
      maxChars: positive(rawConventions.maxChars, 6000),
    },
    quickCheck: {
      enabled: rawQuick.enabled !== false,
      extensions: extensions.length > 0 ? extensions : DEFAULT_EXTENSIONS,
      timeoutMs: positive(rawQuick.timeoutMs, 8000),
    },
    turnStop: {
      enabled: rawStop.enabled !== false,
      maxSteers,
      command: typeof rawStop.command === 'string' && rawStop.command.trim() !== '' ? rawStop.command.trim() : null,
      timeoutMs: positive(rawStop.timeoutMs, 180000),
    },
  }
}

function positive(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

/** 插件入口：注册三个生命周期钩子；mode=off 时完全惰性。deps 仅供单测注入检查器。 */
export function apply(ctx, rawConfig, deps = {}) {
  const warn = message => ctx.logger?.warn?.(`workflow-guard: ${message}`)
  const info = message => ctx.logger?.info?.(`workflow-guard: ${message}`)
  const config = normalizeConfig(rawConfig, warn)
  if (config.mode === 'off') {
    info('mode=off，未注册任何钩子')
    return
  }
  const runQuickCheck = typeof deps.quickCheck === 'function' ? deps.quickCheck : quickCheck
  const compiled = compileRules(config.rules, warn)
  info(`已启用：${compiled.deny.length} 条拒绝规则、${compiled.ask.length} 条询问规则，mode=${config.mode}`)

  // 约定注入：agent/created 时把通用协作约定作为 model-facing 上下文注入一次。
  // 注入失败不阻断会话（failOpen），只记录日志；同一 agent 只注入一次。
  const conventionsInjected = new WeakSet()
  if (config.conventions.enabled) {
    ctx.on('agent/created', async ({ agent } = {}) => {
      try {
        if (!agent || typeof agent.inject !== 'function') return
        if (conventionsInjected.has(agent)) return
        const text = buildConventionsText(config.conventions)
        if (text === '') return
        const message = await createMessage(text, 'workflow-guard-conventions')
        await agent.inject(message)
        conventionsInjected.add(agent)
        info(`已注入通用约定（${text.length} 字符）`)
      } catch (error) {
        if (!config.failOpen) throw error
        warn(`通用约定注入失败，已跳过：${describe(error)}`)
      }
    })
  }

  // 钩子一：执行前按代码规则拦截（deny 直接拒绝，ask 走宿主确认 UI）。
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (!isShellTool(exec?.name, exec?.arguments)) return next()
      const command = extractCommand(exec)
      if (command === null) return next()
      const verdict = judgeCommand(command, compiled)
      if (verdict === null) return next()
      if (config.mode === 'advise') {
        warn(`advise：命中 ${verdict.kind}/${verdict.ruleId}，已放行：${preview(command)}`)
        return next()
      }
      if (verdict.kind === 'deny') {
        warn(`已拒绝 shell 命令（${verdict.ruleId}）：${preview(command)}`)
        return {
          kind: 'deny',
          reason: `${verdict.reason.zh}（${verdict.ruleId}）`,
          info: { name: 'WorkflowGuard', code: 'WORKFLOW_GUARD_DENIED', reason: verdict.reason.en },
        }
      }
      info(`已请求确认（${verdict.ruleId}）：${preview(command)}`)
      return {
        kind: 'ask',
        reason: `${verdict.reason.zh}（${verdict.ruleId}）`,
        displayReason: { en: verdict.reason.en, zh: verdict.reason.zh },
      }
    } catch (error) {
      if (!config.failOpen) throw error
      warn(`执行前判定异常，已放行：${describe(error)}`)
      return next()
    }
  })

  // 钩子二：编辑成功后做语法快检，失败则把错误回灌给模型（block），测试通过则清空待验证清单。
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (decision.kind !== 'accept') return decision
      const blocked = await inspectAccepted(exec, result, config, ctx)
      return blocked ?? decision
    } catch (error) {
      if (!config.failOpen) throw error
      warn(`编辑后检查异常，已放行：${describe(error)}`)
      return decision
    }
  })

  // 钩子三：收尾前若有“改过但没跑测试”的文件，steer 一次让模型补跑；每轮上限 maxSteers。
  ctx.on('agent/turn-stopping', async payload => {
    try {
      if (config.mode !== 'enforce' || !config.turnStop.enabled) return
      const agent = payload?.agent
      if (!agent || typeof agent.steer !== 'function') return
      if (payload.signal?.aborted === true) return
      const state = stateOf(agent)
      const changes = pendingChanges(state)
      if (changes.length === 0 || state.verified) return
      const cwd = await resolveWorkingDirectory(ctx, agent, payload.signal)
      const command = config.turnStop.command ?? (await detectTestCommand(cwd))
      if (command === null) {
        info('未找到可执行的测试命令，跳过收尾验证')
        return
      }
      const turn = Number.isInteger(payload.turn) ? payload.turn : 0
      if (!takeSteer(state, turn, config.turnStop.maxSteers)) {
        if (!state.warned) {
          state.warned = true
          warn(`本轮收尾纠正已达上限 ${config.turnStop.maxSteers} 次，放行结束`)
        }
        return
      }
      const message = await buildSteerMessage(command, changes, cwd)
      agent.steer(message)
      info(`已要求补跑测试：${command}`)
    } catch (error) {
      if (!config.failOpen) throw error
      warn(`收尾检查异常，已放行：${describe(error)}`)
    }
  })

  // context 仅用于日志与工作目录服务，不参与判定。
  async function inspectAccepted(exec, result, cfg, scope) {
    const agent = exec?.agent
    if (!agent) return null
    if (isShellTool(exec.name, exec.arguments)) {
      const command = extractCommand(exec)
      if (command !== null && isTestCommand(command) && !looksFailed(result)) {
        recordVerified(agent)
        scope.logger?.info?.('workflow-guard: 测试通过，待验证清单已清空')
      }
      return null
    }
    if (!isEditTool(exec.name, exec.arguments)) return null
    const filePath = extractFilePath(exec.arguments)
    if (filePath === null) return null
    if (isExcludedPath(filePath, cfg.excludeGlobs)) return null
    recordEdit(agent, filePath)
    if (!cfg.quickCheck.enabled || !supportsQuickCheck(cfg.quickCheck.extensions, filePath)) return null
    const checked = await runQuickCheck(filePath, { timeoutMs: cfg.quickCheck.timeoutMs })
    if (checked.skipped !== undefined) {
      scope.logger?.info?.(`workflow-guard: 跳过快检：${filePath}（${checked.skipped}）`)
      return null
    }
    if (checked.ok) return null
    if (cfg.mode === 'advise') {
      scope.logger?.warn?.(`workflow-guard: advise：${filePath} 语法快检未通过，已放行`)
      return null
    }
    scope.logger?.warn?.(`workflow-guard: 快检未通过，已回灌：${filePath}`)
    return {
      kind: 'block',
      feedback: [{ type: 'text', text: buildQuickCheckFeedback(filePath, checked.output) }],
      info: { name: 'WorkflowGuardQuickCheck', code: 'WORKFLOW_GUARD_QUICK_CHECK', reason: String(checked.output ?? '') },
    }
  }
}

/** 编辑工具快检失败的反馈文本：给模型可执行的修复上下文，并明确“不要假设已通过”。 */
function buildQuickCheckFeedback(filePath, output) {
  const detail = String(output ?? '').split('\n').slice(0, 40).join('\n')
  return [
    `[workflow-guard] 语法快检未通过：${filePath}`,
    '宿主已用 node 检查该文件并失败，请先修复错误再继续；不要假设这次写入已经生效。',
    '```',
    detail,
    '```',
  ].join('\n')
}

/** 判断一次工具结果是否失败：isError、结构化 exitCode、或工具回显里的 exit code 标记。 */
function looksFailed(result) {
  if (result?.isError === true) return true
  const value = result?.value
  if (value !== null && typeof value === 'object' && typeof value.exitCode === 'number') return value.exitCode !== 0
  return /\[exit code: [1-9]\d*\]/.test(renderContent(result?.content))
}

function renderContent(content) {
  if (!Array.isArray(content)) return ''
  return content.map(block => (block !== null && typeof block === 'object' && typeof block.text === 'string' ? block.text : '')).join('\n')
}

function preview(command) {
  const flat = String(command).replace(/\s+/g, ' ').trim()
  return flat.length > 160 ? `${flat.slice(0, 157)}...` : flat
}

function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 工作目录：优先宿主 workingDirectory 服务，失败退化到进程 cwd（只读，不写文件）。 */
async function resolveWorkingDirectory(ctx, agent, signal) {
  try {
    const service = ctx.get?.('workingDirectory')
    if (service !== undefined && typeof service.ensure === 'function') {
      const dir = await service.ensure(agent, signal)
      if (typeof dir === 'string' && dir !== '') return dir
    }
  } catch {
    // 服务不可用时静默退化
  }
  return process.cwd()
}

/** 自动探测测试命令：只认工作区根 package.json 的 scripts.test，并按 lockfile 选择包管理器。 */
async function detectTestCommand(cwd) {
  let script
  try {
    const raw = await readFile(join(cwd, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    script = parsed?.scripts?.test
  } catch {
    return null
  }
  if (typeof script !== 'string' || script.trim() === '' || /no test specified/i.test(script)) return null
  const candidates = [['pnpm-lock.yaml', 'pnpm test'], ['yarn.lock', 'yarn test'], ['bun.lockb', 'bun test'], ['bun.lock', 'bun test']]
  for (const [file, command] of candidates) {
    try {
      await access(join(cwd, file))
      return command
    } catch {
      // 继续下一个 lockfile
    }
  }
  return 'npm test'
}

/** 构造用户消息：优先用宿主 createUserMessage，缺失时用同形状字面量兜底（绝不静态依赖私有包）。 */
let llmModule
async function createMessage(text, sourceKind = 'workflow-guard') {
  const content = [{ type: 'text', text }]
  try {
    llmModule ??= import('@deepseek-ai/dsh-llm')
    const mod = await llmModule
    if (typeof mod.createUserMessage === 'function') {
      return mod.createUserMessage({ content, source: { kind: sourceKind } })
    }
  } catch {
    // 模块不存在时走下面的兜底
  }
  return { id: randomUUID(), role: 'user', content, source: { kind: sourceKind } }
}

async function buildSteerMessage(command, changes, cwd) {
  const list = changes.slice(0, 5).join('、')
  const more = changes.length > 5 ? ' 等' : ''
  const text = [
    `收尾前请先验证：本轮改动了 ${changes.length} 个文件（${list}${more}），但尚未跑过测试。`,
    `请运行 \`${command}\`（工作目录 ${cwd}），确认通过后再结束本轮。`,
  ].join('\n')
  return createMessage(text)
}
