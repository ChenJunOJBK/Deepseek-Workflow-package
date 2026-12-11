import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../index.js'

test('默认配置符合计划', () => {
  const config = normalizeConfig()
  assert.equal(config.mode, 'enforce')
  assert.equal(config.failOpen, true)
  assert.equal(config.quickCheck.enabled, true)
  assert.equal(config.turnStop.enabled, true)
  assert.equal(config.turnStop.maxSteers, 2)
  assert.ok(config.rules.deny.length >= 10)
  assert.ok(config.rules.ask.length >= 9)
})

test('非法值回退默认并告警', () => {
  const warnings = []
  const config = normalizeConfig(
    { mode: 'nope', quickCheck: { timeoutMs: -5 }, turnStop: { maxSteers: 99 } },
    message => warnings.push(message),
  )
  assert.equal(config.mode, 'enforce')
  assert.equal(config.quickCheck.timeoutMs, 8000)
  assert.equal(config.turnStop.maxSteers, 5)
  assert.equal(warnings.length, 1)
})

test('自定义规则覆盖同类默认规则', () => {
  const config = normalizeConfig({ rules: { deny: [{ id: 'mine', pattern: 'evil-cmd', reason: '自定义' }] } })
  assert.equal(config.rules.deny.length, 1)
  assert.ok(config.rules.ask.length > 0)
})

test('mode=off 与 failOpen=false 被保留', () => {
  const config = normalizeConfig({ mode: 'off', failOpen: false })
  assert.equal(config.mode, 'off')
  assert.equal(config.failOpen, false)
})
