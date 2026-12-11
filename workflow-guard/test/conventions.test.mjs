// lib/conventions.js 的单测：默认文本、覆盖、截断与容错。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildConventionsText, DEFAULT_CONVENTIONS } from '../lib/conventions.js'

test('默认文本包含冲突优先级声明与十条约定', () => {
  const text = buildConventionsText()
  assert.match(text, /以项目文件为准/)
  assert.match(text, /先计划后动手/)
  assert.match(text, /不伪造通过/)
  assert.equal(DEFAULT_CONVENTIONS.split('\n').filter(line => /^\d+\. /.test(line)).length, 10)
})

test('自定义 text 整体覆盖默认文本', () => {
  const text = buildConventionsText({ text: '  只说这一句约定  ', maxChars: 6000 })
  assert.equal(text, '只说这一句约定')
})

test('超过 maxChars 时截断并追加提示', () => {
  const text = buildConventionsText({ text: 'a'.repeat(100), maxChars: 20 })
  assert.equal(text.startsWith('a'.repeat(20)), true)
  assert.match(text, /已截断/)
  assert.equal(text.length < 100, true)
})

test('空 text 回退默认；非法 maxChars 回退 6000', () => {
  const text = buildConventionsText({ text: '   ', maxChars: -1 })
  assert.equal(text, DEFAULT_CONVENTIONS)
})
