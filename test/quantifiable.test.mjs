// Only jobs whose progress label parses into a fraction are listed by default.
//
// The panel used to fill up with rows that could never show a progress bar
// (plain shell loops, silent downloads) and were almost always "no output";
// those are now hidden and counted, while jobs with a real progress fraction
// (45%, 3/8 pages, 12/900) stay visible and keep their alerts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { JobWatcher } from '../lib/watcher.js'
import { DEFAULT_SETTINGS } from '../lib/settings.js'

function makeWatcher(jobs, options = {}) {
  let now = 1_000
  const { settings, ...rest } = options
  const watcher = new JobWatcher({
    getRegistry: () => ({ list: () => jobs }),
    getSettings: () => ({ ...DEFAULT_SETTINGS, ...(settings ?? {}) }),
    now: () => now,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
    ...rest,
  })
  return {
    watcher,
    advance(ms) {
      now += ms
    },
  }
}

function job(id, extra = {}) {
  return { id, kind: 'pwsh', label: `cmd ${id}`, status: 'running', startedAt: 0, output: { total: 100 }, ...extra }
}

test('jobs without a quantifiable progress label are hidden and counted', () => {
  const jobs = [
    job('silent'),
    job('percent', { progress: '45%' }),
    job('fraction', { progress: '3/8 pages' }),
    job('empty-label', { progress: '  ' }),
  ]
  const { watcher } = makeWatcher(jobs)
  watcher.tick()
  const snap = watcher.snapshot()
  assert.equal(snap.onlyQuantifiable, true)
  assert.deepEqual(snap.jobs.map((item) => item.id).sort(), ['fraction', 'percent'])
  assert.equal(snap.hiddenCount, 2, 'silent and empty-label jobs are counted as hidden')
})

test('onlyQuantifiable: false restores the old behaviour of listing every job', () => {
  const jobs = [job('silent'), job('percent', { progress: '45%' })]
  const { watcher } = makeWatcher(jobs, { onlyQuantifiable: false })
  watcher.tick()
  const snap = watcher.snapshot()
  assert.equal(snap.onlyQuantifiable, false)
  assert.equal(snap.jobs.length, 2)
  assert.equal(snap.hiddenCount, 0)
})

test('a job already being watched keeps its row if its label later becomes unparseable', () => {
  const target = job('dl', { progress: '12/900' })
  const { watcher, advance } = makeWatcher([target])
  watcher.tick()
  target.progress = 'working'
  advance(1000)
  watcher.tick()
  const snap = watcher.snapshot()
  assert.deepEqual(snap.jobs.map((item) => item.id), ['dl'])
  assert.equal(snap.hiddenCount, 0)
})

test('hidden jobs do not produce alerts, even after a long silence', () => {
  const silent = job('silent')
  const { watcher, advance } = makeWatcher([silent], {
    stallMs: 3000,
    settings: { stallAutoKillMs: 30000, minRateBps: 0 },
  })
  watcher.tick()
  advance(40_000)
  watcher.tick()
  const snap = watcher.snapshot()
  assert.deepEqual(snap.jobs, [])
  assert.deepEqual(snap.alerts, [])
  assert.equal(snap.hiddenCount, 1)
})

test('a quantifiable job that goes silent is still flagged and alerted', () => {
  const dl = job('dl', { progress: '2/8 pages' })
  const { watcher, advance } = makeWatcher([dl], {
    stallMs: 3000,
    settings: { stallAutoKillMs: 30000, minRateBps: 0 },
  })
  watcher.tick()
  advance(40_000)
  watcher.tick()
  const snap = watcher.snapshot()
  assert.equal(snap.jobs.length, 1)
  assert.equal(snap.jobs[0].stalled, true)
  assert.ok(snap.alerts.some((alert) => alert.rule === 'stalled'))
})
