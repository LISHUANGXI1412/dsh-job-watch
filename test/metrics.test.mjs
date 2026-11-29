import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULTS,
  clamp,
  createTracker,
  derive,
  formatBytes,
  formatDuration,
  formatIdle,
  rateSeries,
  recordSample,
  windowRate,
} from '../lib/metrics.js'

function feed(tracker, entries) {
  for (const entry of entries) recordSample(tracker, entry)
  return tracker
}

test('clamp keeps values inside the range and rounds', () => {
  assert.equal(clamp(500, 250, 10000), 500)
  assert.equal(clamp(10, 250, 10000), 250)
  assert.equal(clamp(99999, 250, 10000), 10000)
  assert.equal(clamp('nope', 250, 10000), 250)
  assert.equal(clamp(1000.6, 250, 10000), 1001)
})

test('a new tracker starts from the registry start time', () => {
  const tracker = createTracker({ id: 'a', status: 'running', startedAt: 1000 }, { now: 5000, pollMs: 1000, historySeconds: 10 })
  assert.equal(tracker.startedAt, 1000)
  assert.equal(tracker.samples.length, 0)
  assert.equal(tracker.maxSamples, 12)
})

test('growing bytes count as activity', () => {
  const tracker = createTracker({ id: 'a', status: 'running' }, { now: 0 })
  feed(tracker, [
    { now: 0, bytes: 0, status: 'running' },
    { now: 1000, bytes: 1024, status: 'running' },
    { now: 2000, bytes: 4096, status: 'running' },
  ])
  assert.equal(tracker.lastActivityAt, 2000)
  assert.equal(tracker.lastBytes, 4096)
})

test('silence keeps the last activity timestamp, so idle grows', () => {
  const tracker = createTracker({ id: 'a', status: 'running' }, { now: 0 })
  feed(tracker, [
    { now: 0, bytes: 100, status: 'running' },
    { now: 1000, bytes: 100, status: 'running' },
    { now: 2000, bytes: 100, status: 'running' },
  ])
  assert.equal(tracker.lastActivityAt, 0)
  const view = derive(tracker, { now: 40000, stallMs: 30000 })
  assert.equal(view.idleMs, 40000)
  assert.equal(view.stalled, true)
})

test('a progress label change counts as activity even with no new bytes', () => {
  const tracker = createTracker({ id: 'a', status: 'running' }, { now: 0 })
  feed(tracker, [
    { now: 0, bytes: 0, status: 'running', progress: '1/10' },
    { now: 1000, bytes: 0, status: 'running', progress: '2/10' },
  ])
  assert.equal(tracker.lastActivityAt, 1000)
})

test('windowRate averages over the last ticks', () => {
  const samples = [
    { t: 0, bytes: 0 },
    { t: 1000, bytes: 1000 },
    { t: 2000, bytes: 3000 },
    { t: 3000, bytes: 6000 },
  ]
  // Last 2 intervals: 5000 bytes over 2s = 2500 B/s.
  assert.equal(windowRate(samples, 2), 2500)
  // Whole span: 6000 over 3s = 2000 B/s.
  assert.equal(windowRate(samples, 99), 2000)
  assert.equal(windowRate([{ t: 0, bytes: 0 }], 5), 0)
})

test('a resetting byte counter never yields a negative rate', () => {
  const samples = [
    { t: 0, bytes: 5000 },
    { t: 1000, bytes: 0 },
  ]
  assert.equal(windowRate(samples, 5), 0)
})

test('rateSeries is per-second and bounded', () => {
  const samples = [
    { t: 0, bytes: 0 },
    { t: 1000, bytes: 500 },
    { t: 2000, bytes: 1500 },
    { t: 3000, bytes: 1500 },
  ]
  assert.deepEqual(rateSeries(samples), [500, 1000, 0])
  assert.deepEqual(rateSeries(samples, 1), [0])
  assert.deepEqual(rateSeries([]), [])
})

test('derive reports a finished job as not stalled even when silent', () => {
  const tracker = createTracker({ id: 'a', status: 'running', startedAt: 0 }, { now: 0 })
  feed(tracker, [
    { now: 0, bytes: 10, status: 'running' },
    { now: 5000, bytes: 10, status: 'completed' },
  ])
  tracker.job = { id: 'a', status: 'completed', startedAt: 0, finishedAt: 5000 }
  const view = derive(tracker, { now: 600000, stallMs: 1000 })
  assert.equal(view.running, false)
  assert.equal(view.stalled, false)
  assert.equal(view.elapsedMs, 5000)
})

test('derive keeps elapsed moving while the job runs', () => {
  const tracker = createTracker({ id: 'a', status: 'running', startedAt: 1000 }, { now: 1000 })
  feed(tracker, [{ now: 1000, bytes: 0, status: 'running' }])
  const view = derive(tracker, { now: 61000, stallMs: 30000 })
  assert.equal(view.elapsedMs, 60000)
  assert.equal(view.running, true)
  assert.equal(view.stalled, true)
})

test('sample history is bounded by historySeconds and pollMs', () => {
  const tracker = createTracker({ id: 'a', status: 'running' }, { now: 0, pollMs: 1000, historySeconds: 3 })
  for (let i = 0; i <= 10; i += 1) feed(tracker, [{ now: i * 1000, bytes: i, status: 'running' }])
  assert.ok(tracker.samples.length <= tracker.maxSamples)
  assert.equal(tracker.samples[tracker.samples.length - 1].bytes, 10)
})

test('formatters stay readable at the edges', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(120 * 1024 * 1024), '120 MB')
  assert.equal(formatDuration(0), '00:00')
  assert.equal(formatDuration(61000), '01:01')
  assert.equal(formatDuration(3661000), '1:01:01')
  assert.equal(formatIdle(800), '1s')
  assert.equal(formatIdle(158000), '2m 38s')
  assert.equal(formatIdle(120000), '2m')
})

test('defaults are what the panel documents', () => {
  assert.equal(DEFAULTS.pollMs, 1000)
  assert.equal(DEFAULTS.stallMs, 30000)
})
