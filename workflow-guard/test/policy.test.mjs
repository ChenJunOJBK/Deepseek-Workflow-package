import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileRules, judgeCommand, DEFAULT_DENY, DEFAULT_ASK, extractCommand,
  isShellTool, isEditTool, extractFilePath, isTestCommand, isExcludedPath,
} from '../lib/policy.js'

const compiled = compileRules({ deny: DEFAULT_DENY, ask: DEFAULT_ASK })
const verdict = command => judgeCommand(command, compiled)

test('拒绝：灾难性且不可逆的命令', () => {
  const cases = [
    'rm -rf /',
    'rm -rf /*',
    'rm -rf ~',
    'sudo rm -fr $HOME',
    'rm -rf --no-preserve-root /',
    'Remove-Item -Recurse -Force C:\\',
    'rd /s /q C:\\',
    'format D: /q',
    'mkfs.ext4 /dev/sda1',
    'bcdedit /set {default} safeboot minimal',
    'cipher /w:C:\\',
    'chmod -R 777 /',
  ]
  for (const command of cases) assert.equal(verdict(command)?.kind, 'deny', command)
})

test('放行：正常删除与低风险命令（避免误伤）', () => {
  const cases = [
    'rm -rf node_modules',
    'rm -rf /tmp/build',
    'rm -rf C:\\venvs\\py311',
    'git push origin main',
    'npm test',
    'node --test test/',
    'git status',
  ]
  for (const command of cases) assert.equal(verdict(command), null, command)
})

test('询问：可逆但有代价的命令', () => {
  const cases = [
    'git push --force',
    'git push -f origin main',
    'git reset --hard HEAD~1',
    'git clean -fd',
    'git branch -D old',
    'npm publish',
    'shutdown /s /t 0',
    'diskpart',
    'npm i -g pnpm',
  ]
  for (const command of cases) assert.equal(verdict(command)?.kind, 'ask', command)
})

test('询问：--force-with-lease 与 --force-if-includes 不拦截', () => {
  assert.equal(verdict('git push --force-with-lease'), null)
  assert.equal(verdict('git push --force-if-includes'), null)
})

test('规则正则非法时不崩溃，仅报警丢弃', () => {
  const warnings = []
  const broken = compileRules({ deny: [{ id: 'bad', pattern: '([', reason: 'x' }] }, message => warnings.push(message))
  assert.equal(broken.deny.length, 0)
  assert.equal(warnings.length, 1)
})

test('shell 工具识别：名字与参数形状双通道', () => {
  assert.equal(isShellTool('ops_bash', { command: 'ls' }), true)
  assert.equal(isShellTool('pwsh_persistent', { command: 'ls' }), true)
  assert.equal(isShellTool('read', { file_path: 'a.txt' }), false)
  assert.equal(isShellTool('custom_shell_tool', { command: 'ls' }), true)
  assert.equal(extractCommand({ arguments: { command: '  ls -la  ' } }), '  ls -la  ')
  assert.equal(extractCommand({ arguments: { command: '' } }), null)
  assert.equal(extractCommand({ arguments: null }), null)
})

test('编辑工具识别与文件路径提取', () => {
  assert.equal(isEditTool('ops_write_file', { file_path: 'a.js', content: 'x' }), true)
  assert.equal(isEditTool('apply_patch', { patch: '*** Begin Patch' }), true)
  assert.equal(isEditTool('ops_bash', { command: 'ls' }), false)
  assert.equal(extractFilePath({ file_path: 'D:\\a.js' }), 'D:\\a.js')
  assert.equal(extractFilePath({ path: 'b.js' }), 'b.js')
  assert.equal(extractFilePath({ command: 'ls' }), null)
})

test('测试命令识别', () => {
  for (const command of ['npm test', 'pnpm run test', 'yarn test', 'node --test', 'npx vitest run', 'go test ./...', 'cargo test']) {
    assert.equal(isTestCommand(command), true, command)
  }
  assert.equal(isTestCommand('npm run build'), false)
})

test('排除目录匹配', () => {
  const globs = ['**/node_modules/**', '**/dist/**']
  assert.equal(isExcludedPath('D:/repo/node_modules/a.js', globs), true)
  assert.equal(isExcludedPath('D:\\repo\\dist\\a.js', globs), true)
  assert.equal(isExcludedPath('D:/repo/src/a.js', globs), false)
})
