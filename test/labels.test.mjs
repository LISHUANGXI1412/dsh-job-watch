// Job labels are whole commands; the UI needs one readable line.
import test from 'node:test'
import assert from 'node:assert/strict'
import { SHORT_LABEL_MAX, shortLabel } from '../lib/labels.js'

test('a short single-line label is returned unchanged', () => {
  assert.equal(shortLabel('npm install'), 'npm install')
  assert.equal(shortLabel('  git clone  https://example.com/repo.git '), 'git clone https://example.com/repo.git')
})

test('a multi-line command keeps its first line and gains an ellipsis', () => {
  const command = '$total = 600; Write-Output "== job-watch 验收任务开始 =="\nfor ($i = 1; $i -le $total; $i++) { Write-Output $i }'
  const label = shortLabel(command)
  assert.ok(label.startsWith('$total = 600; Write-Output'))
  assert.ok(label.endsWith('…'))
  assert.ok(!label.includes('\n'))
})

test('a very long line is cut to the short-tag budget', () => {
  const command = `pwsh -Command ${'Write-Output abcdefghij; '.repeat(20)}`
  const label = shortLabel(command)
  assert.ok(label.length <= SHORT_LABEL_MAX, `expected <= ${SHORT_LABEL_MAX}, got ${label.length}`)
  assert.ok(label.endsWith('…'))
  assert.ok(!label.includes('\n'))
})

test('an empty or whitespace-only label yields the empty tag', () => {
  assert.equal(shortLabel(''), '')
  assert.equal(shortLabel('   \n\t  \n '), '')
  assert.equal(shortLabel(undefined), '')
  assert.equal(shortLabel(null), '')
})

test('custom budgets are honoured', () => {
  assert.equal(shortLabel('abcdefghijklmnop', 10), 'abcdefghi…')
  assert.ok(shortLabel('x'.repeat(500)).length <= SHORT_LABEL_MAX)
})
