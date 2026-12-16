import test from 'node:test'
import assert from 'node:assert/strict'
import { JobWatcher } from '../lib/watcher.js'

function harness(registry, options = {}) {
  let now = options.now ?? 0
  const watcher = new JobWatcher({
    getRegistry: () => registry,
    now: () => now,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
    // Existing tests track plain shell jobs; the quantifiable filter is tested
    // in test/quantifiable.test.mjs (and can be opted in via `options`).
    onlyQuantifiable: false,
    ...options,
  })
  return {
    watcher,
    advance(ms) {
      now += ms
      return now
    },
    get now() {
      return now
    },
  }
}

test('a running job that keeps printing has a rate and is not stalled', () => {
  let bytes = 0
  const registry = {
    list: () => [{ id: 'job_1', kind: 'shell', label: 'npm install', status: 'running', startedAt: 0, output: { total: bytes } }],
  }
  const h = harness(registry)
  h.watcher.tick()
  for (let i = 1; i <= 4; i += 1) {
    bytes = i * 1000
    h.advance(1000)
    h.watcher.tick()
  }
  const view = h.watcher.snapshot()
  const job = view.jobs[0]
  assert.equal(view.available, true)
  assert.equal(job.bytes, 4000)
  assert.equal(job.rateBps, 1000)
  assert.equal(job.stalled, false)
  assert.equal(job.running, true)
  assert.equal(job.elapsedMs, 4000)
  assert.equal(job.series.length, 4)
})

test('a silent running job is flagged stalled, not failed', () => {
  const registry = {
    list: () => [{ id: 'job_2', kind: 'shell', label: 'curl', status: 'running', startedAt: 0, output: { total: 12 } }],
  }
  const h = harness(registry)
  h.watcher.tick()
  h.advance(31000)
  h.watcher.tick()
  const job = h.watcher.snapshot().jobs[0]
  assert.equal(job.stalled, true)
  assert.equal(job.status, 'running')
  assert.equal(job.rateBps, 0)
  assert.equal(job.idleMs, 31000)
})

test('a finished job stops being stalled and keeps its final size', () => {
  let status = 'running'
  const registry = {
    list: () => [{ id: 'job_3', kind: 'shell', label: 'git clone', status, startedAt: 0, finishedAt: status === 'completed' ? 5000 : undefined, output: { total: 2048 } }],
  }
  const h = harness(registry)
  h.watcher.tick()
  h.advance(5000)
  status = 'completed'
  h.watcher.tick()
  const job = h.watcher.snapshot().jobs[0]
  assert.equal(job.running, false)
  assert.equal(job.stalled, false)
  assert.equal(job.bytes, 2048)
})

test('running jobs sort before finished ones', () => {
  const registry = {
    list: () => [
      { id: 'a', kind: 'shell', label: 'done', status: 'completed', startedAt: 100, finishedAt: 200, output: { total: 1 } },
      { id: 'b', kind: 'shell', label: 'live', status: 'running', startedAt: 900, output: { total: 2 } },
    ],
  }
  const h = harness(registry)
  h.watcher.tick()
  const ids = h.watcher.snapshot().jobs.map((job) => job.id)
  assert.deepEqual(ids, ['b', 'a'])
})

test('a missing jobs service degrades to unavailable instead of throwing', () => {
  const h = harness(undefined)
  h.watcher.tick()
  const view = h.watcher.snapshot()
  assert.equal(view.available, false)
  assert.deepEqual(view.jobs, [])
  assert.match(view.reason, /not available/)
})

test('a registry that throws is contained', () => {
  const h = harness({
    list: () => {
      throw new Error('registry exploded')
    },
  })
  h.watcher.tick()
  const view = h.watcher.snapshot()
  assert.equal(view.available, true)
  assert.deepEqual(view.jobs, [])
})

test('kill forwards the id and reports the registry outcome', () => {
  const calls = []
  const h = harness({
    list: () => [],
    kill: (id, caller, reason) => {
      calls.push({ id, caller, reason })
      return 'requested'
    },
  })
  const result = h.watcher.kill('job_9')
  assert.deepEqual(result, { ok: true, outcome: 'requested', reason: null })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, 'job_9')
  assert.equal(calls[0].caller, undefined)
})

test('kill without a registry or id refuses cleanly', () => {
  const h = harness(undefined)
  assert.equal(h.watcher.kill('x').ok, false)
  const withRegistry = harness({ list: () => [], kill: () => 'requested' })
  assert.equal(withRegistry.watcher.kill('').ok, false)
})

test('the retention window drops jobs that vanished long ago', () => {
  let running = true
  const registry = {
    list: () => (running ? [{ id: 'job_4', kind: 'shell', label: 'x', status: 'running', startedAt: 0, output: { total: 0 } }] : []),
  }
  const h = harness(registry)
  h.watcher.tick()
  running = false
  h.advance(10000)
  h.watcher.tick()
  assert.equal(h.watcher.snapshot().jobs.length, 1)
  h.advance(120001)
  h.watcher.tick()
  assert.equal(h.watcher.snapshot().jobs.length, 0)
})
