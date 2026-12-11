import test from 'node:test'
import assert from 'node:assert/strict'
import { supportsQuickCheck, quickCheck } from '../lib/quickcheck.js'

test('扩展名白名单', () => {
  assert.equal(supportsQuickCheck(['.js', '.json'], 'D:/a/b.js'), true)
  assert.equal(supportsQuickCheck(['.js'], 'D:/a/b.ts'), false)
  assert.equal(supportsQuickCheck(['.js'], ''), false)
})

test('检查器不存在时按“跳过”处理，不误报也不抛错', async () => {
  const result = await quickCheck('D:/a/b.js', { nodePath: 'definitely-missing-node-binary-xyz' })
  assert.equal(result.ok, true)
  assert.equal(typeof result.skipped, 'string')
})

test('检查器同步抛错时也按“跳过”处理', async () => {
  // nodePath 传空串会让 execFile 同步抛错（TypeError），必须被兜住。
  const result = await quickCheck('D:/a/b.js', { nodePath: '' })
  assert.equal(result.ok, true)
  assert.equal(typeof result.skipped, 'string')
})
