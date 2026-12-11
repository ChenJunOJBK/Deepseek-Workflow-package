import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { apply } from '../index.js'

/** 最小 ctx 替身：只记录事件处理器，不启动真实宿主。 */
function fakeContext() {
  const handlers = new Map()
  const logs = []
  const ctx = {
    logger: { info: message => logs.push(`info:${message}`), warn: message => logs.push(`warn:${message}`) },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    get() {
      return undefined
    },
    handlers,
    logs,
  }
  return ctx
}

const allow = async () => ({ kind: 'allow' })
const accept = async () => ({ kind: 'accept' })

test('mode=off 不注册任何处理器', () => {
  const ctx = fakeContext()
  apply(ctx, { mode: 'off' })
  assert.equal(ctx.handlers.size, 0)
})

test('危险命令被拒绝，安全命令放行', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const pre = ctx.handlers.get('tools/pre-execute')
  assert.ok(pre)
  const denied = await pre({ name: 'ops_bash', arguments: { command: 'rm -rf /' } }, allow)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /rm-rf-root/)
  const asked = await pre({ name: 'ops_bash', arguments: { command: 'git push --force' } }, allow)
  assert.equal(asked.kind, 'ask')
  assert.equal(asked.displayReason.zh.length > 0, true)
  const passed = await pre({ name: 'ops_bash', arguments: { command: 'echo hi' } }, allow)
  assert.equal(passed.kind, 'allow')
  const nonShell = await pre({ name: 'read', arguments: { file_path: 'a.txt' } }, allow)
  assert.equal(nonShell.kind, 'allow')
})

test('advise 模式只记录日志不拦截', async () => {
  const ctx = fakeContext()
  apply(ctx, { mode: 'advise' })
  const pre = ctx.handlers.get('tools/pre-execute')
  const decision = await pre({ name: 'ops_bash', arguments: { command: 'rm -rf /' } }, allow)
  assert.equal(decision.kind, 'allow')
  assert.ok(ctx.logs.some(line => line.includes('advise')))
})

test('语法错误被 block 并回灌，合法文件不打扰', async () => {
  const dir = join(process.cwd(), '.wgtmp')
  await mkdir(dir, { recursive: true })
  const badFile = join(dir, 'wg-bad.js')
  const goodFile = join(dir, 'wg-good.js')
  await writeFile(badFile, 'export const = ;\n', 'utf8')
  await writeFile(goodFile, 'export const ok = 1\n', 'utf8')
  const ctx = fakeContext()
  // 沙箱内不允许子进程，检查器由测试注入；真实检查器行为见 quickcheck.test.mjs。
  apply(ctx, {}, {
    quickCheck: async filePath => (String(filePath).includes('bad')
      ? { ok: false, output: 'SyntaxError: Unexpected token' }
      : { ok: true }),
  })
  const post = ctx.handlers.get('tools/post-execute')
  const agent = {}
  const blocked = await post({ name: 'ops_write_file', arguments: { file_path: badFile }, agent }, { isError: false, content: [] }, accept)
  assert.equal(blocked.kind, 'block')
  assert.match(blocked.feedback[0].text, /语法快检未通过/)
  assert.equal(blocked.info.code, 'WORKFLOW_GUARD_QUICK_CHECK')
  const fine = await post({ name: 'ops_write_file', arguments: { file_path: goodFile }, agent }, { isError: false, content: [] }, accept)
  assert.equal(fine.kind, 'accept')
  await rm(dir, { recursive: true, force: true })
})

test('测试成功清空待验证，收尾不再 steer', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const post = ctx.handlers.get('tools/post-execute')
  const stop = ctx.handlers.get('agent/turn-stopping')
  const steers = []
  const agent = { steer: message => steers.push(message) }
  await post({ name: 'ops_write_file', arguments: { file_path: 'D:/repo/src/a.js' }, agent }, { isError: false, content: [] }, accept)
  await post({ name: 'ops_bash', arguments: { command: 'npm test' }, agent }, { isError: false, content: [{ type: 'text', text: 'ok' }] }, accept)
  await stop({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(steers.length, 0)
})

test('未验证时 steer 一次，同轮达到上限后放行', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const post = ctx.handlers.get('tools/post-execute')
  const stop = ctx.handlers.get('agent/turn-stopping')
  const steers = []
  const agent = { steer: message => steers.push(message) }
  // 工作区根有 scripts.test，自动探测为 npm test
  await post({ name: 'ops_write_file', arguments: { file_path: 'D:/repo/src/a.js' }, agent }, { isError: false, content: [] }, accept)
  const signal = new AbortController().signal
  await stop({ agent, turn: 1, signal })
  assert.equal(steers.length, 1)
  assert.match(steers[0].content[0].text, /收尾前请先验证/)
  await stop({ agent, turn: 1, signal })
  assert.equal(steers.length, 2)
  await stop({ agent, turn: 1, signal })
  assert.equal(steers.length, 2)
})

test('下游 block 不被覆盖', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const post = ctx.handlers.get('tools/post-execute')
  const downstream = { kind: 'block', feedback: [{ type: 'text', text: '下游阻断' }] }
  const decision = await post({ name: 'ops_write_file', arguments: { file_path: 'D:/repo/src/a.js' } }, { isError: false, content: [] }, async () => downstream)
  assert.equal(decision, downstream)
})

test('检查器无法运行时跳过而不是误报语法错误', async () => {
  const ctx = fakeContext()
  apply(ctx, {}, { quickCheck: async () => ({ ok: true, skipped: '检查器无法启动（EPERM）' }) })
  const post = ctx.handlers.get('tools/post-execute')
  const decision = await post(
    { name: 'ops_write_file', arguments: { file_path: 'D:/repo/src/a.js' }, agent: {} },
    { isError: false, content: [] },
    accept,
  )
  assert.equal(decision.kind, 'accept')
  assert.ok(ctx.logs.some(line => line.includes('跳过快检')))
})

test('agent/created 注入通用约定，同一 agent 只注入一次', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const created = ctx.handlers.get('agent/created')
  assert.ok(created)
  const injected = []
  const agent = { inject: message => injected.push(message) }
  await created({ agent })
  await created({ agent })
  assert.equal(injected.length, 1)
  assert.equal(injected[0].role, 'user')
  assert.match(injected[0].content[0].text, /先计划后动手/)
  assert.ok(ctx.logs.some(line => line.includes('已注入通用约定')))
})

test('conventions.enabled=false 时不注册注入处理器', () => {
  const ctx = fakeContext()
  apply(ctx, { conventions: { enabled: false } })
  assert.equal(ctx.handlers.has('agent/created'), false)
})

test('conventions.text 覆盖注入内容', async () => {
  const ctx = fakeContext()
  apply(ctx, { conventions: { text: '只遵守这一条' } })
  const injected = []
  await ctx.handlers.get('agent/created')({ agent: { inject: message => injected.push(message) } })
  assert.equal(injected[0].content[0].text, '只遵守这一条')
})

test('注入失败时按 failOpen 只告警不抛出', async () => {
  const ctx = fakeContext()
  apply(ctx, {})
  const agent = { inject: async () => { throw new Error('inject boom') } }
  await ctx.handlers.get('agent/created')({ agent })
  assert.ok(ctx.logs.some(line => line.includes('通用约定注入失败')))
})
