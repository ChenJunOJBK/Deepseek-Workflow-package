import test from 'node:test'
import assert from 'node:assert/strict'
import { stateOf, recordEdit, recordVerified, takeSteer, pendingChanges } from '../lib/state.js'

test('记录编辑并按顺序保留待验证文件', () => {
  const agent = {}
  recordEdit(agent, 'a.js')
  recordEdit(agent, 'b.js')
  const state = stateOf(agent)
  assert.deepEqual(pendingChanges(state), ['a.js', 'b.js'])
  assert.equal(state.verified, false)
})

test('测试通过后清空待验证清单', () => {
  const agent = {}
  recordEdit(agent, 'a.js')
  recordVerified(agent)
  const state = stateOf(agent)
  assert.equal(state.verified, true)
  assert.deepEqual(pendingChanges(state), [])
})

test('新编辑把已验证重新置为假', () => {
  const agent = {}
  recordVerified(agent)
  recordEdit(agent, 'x.js')
  assert.equal(stateOf(agent).verified, false)
})

test('收尾纠偏每轮限次，换轮重新计数', () => {
  const state = stateOf({})
  assert.equal(takeSteer(state, 1, 2), true)
  assert.equal(takeSteer(state, 1, 2), true)
  assert.equal(takeSteer(state, 1, 2), false)
  assert.equal(takeSteer(state, 2, 2), true)
})

test('同一 agent 状态复用', () => {
  const agent = {}
  recordEdit(agent, 'a.js')
  assert.equal(stateOf(agent), stateOf(agent))
  assert.equal(stateOf({}).dirty.size, 0)
})
