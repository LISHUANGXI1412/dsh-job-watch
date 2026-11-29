// Alert rules: sustained evidence, one shot per job, and honest percentages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createTracker, derive, recordSample } from '../lib/metrics.js'
import { DEFAULT_SETTINGS } from '../lib/settings.js'
import { evaluateAlerts, estimateEtaMs, parseProgress, resetAlerts } from '../lib/alerts.js'

function tracker(job, samples) {
  const t = createTracker(job, { now: samples[0]?.t ?? 0, pollMs: 1000, historySeconds: 600 })
  for (const sample of samples) record(t, sample)
  t.job = job
  return t
}

// `recordSample` takes `now`; the fixtures describe absolute sample times as
// `t` because that is how they read on the tracker. Keeping the conversion in
// one place stops a fixture from silently sampling the real clock.
function record(t, sample) {
  return recordSample(t, {
    now: sample.t,
    bytes: sample.bytes,
    status: sample.status,
    progress: sample.progress,
  })
}

function view(t, now) {
  return derive(t, { now, stallMs: 30000 })
}

function fire(t, now, overrides = {}) {
  return evaluateAlerts(t, { now, view: view(t, now), settings: { ...DEFAULT_SETTINGS, ...overrides } })
}

const running = (overrides = {}) => ({ id: 'job_1', kind: 'shell', label: 'curl', status: 'running', startedAt: 0, output: { total: 0 }, ...overrides })

// ---- stalled ---------------------------------------------------------------

test('stalled fires once the silence reaches the threshold', () => {
  const t = tracker(running(), [{ t: 0, bytes: 0, status: 'running' }])
  assert.equal(fire(t, 599999, { stallAutoKillMs: 600000, minRateBps: 0 }).length, 0)
  const alerts = fire(t, 600000, { stallAutoKillMs: 600000, minRateBps: 0 })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'stalled')
  assert.equal(alerts[0].jobId, 'job_1')
  assert.equal(alerts[0].jobKind, 'shell')
  assert.equal(alerts[0].evidence.idleMs, 600000)
  assert.equal(alerts[0].evidence.thresholdMs, 600000)
})

test('stalled does not fire while output keeps arriving', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 500000, bytes: 10, status: 'running' },
    { t: 600000, bytes: 20, status: 'running' },
  ])
  assert.equal(fire(t, 600000, { stallAutoKillMs: 600000, minRateBps: 0 }).length, 0)
})

test('stalled does not fire for a finished job', () => {
  const t = tracker(running({ status: 'completed', finishedAt: 1000 }), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 1000, bytes: 5, status: 'completed' },
  ])
  assert.equal(fire(t, 900000, { stallAutoKillMs: 600000, minRateBps: 0 }).length, 0)
})

// ---- lowRate ---------------------------------------------------------------

test('lowRate needs the whole window below the threshold', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 180000, bytes: 0, status: 'running' },
  ])
  assert.equal(fire(t, 0, { lowRateMs: 180000, stallAutoKillMs: 86400000 }).length, 0)
  assert.equal(fire(t, 60000, { lowRateMs: 180000, stallAutoKillMs: 86400000 }).length, 0)
  const alerts = fire(t, 180000, { lowRateMs: 180000, stallAutoKillMs: 86400000 })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'lowRate')
  assert.equal(alerts[0].evidence.avgBps, 0)
  assert.equal(alerts[0].evidence.thresholdBps, DEFAULT_SETTINGS.minRateBps)
  assert.equal(alerts[0].evidence.windowMs, 180000)
})

test('lowRate does not fire when the rate is above the threshold', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 180000, bytes: 180000 * 50000, status: 'running' },
  ])
  assert.equal(fire(t, 180000, { lowRateMs: 180000, stallAutoKillMs: 86400000 }).length, 0)
})

test('a brief burst resets the low-rate window', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 120000, bytes: 0, status: 'running' },
  ])
  const opts = { lowRateMs: 180000, stallAutoKillMs: 86400000 }
  assert.equal(fire(t, 120000, opts).length, 0)

  // Bytes jump: the sampled rate is now far above the threshold.
  const burst = 50 * 1024 * 1024
  record(t, { t: 121000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 121000, opts).length, 0)
  assert.equal(t.alerts.lowSince, null, 'the burst resets the streak')

  // Five quiet samples push the burst out of the averaging window; the streak
  // restarts at 126000 and needs another full window.
  for (let i = 1; i <= 5; i += 1) record(t, { t: 121000 + i * 1000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 126000, opts).length, 0)
  assert.equal(t.alerts.lowSince, 126000)
  assert.equal(fire(t, 305999, opts).length, 0)
  assert.equal(fire(t, 306000, opts).length, 1)
})

// ---- slowEta ---------------------------------------------------------------

test('slowEta fires when the estimate stays above the ceiling', () => {
  const t = tracker(running({ progress: '1/1000' }), [
    { t: 0, bytes: 0, status: 'running', progress: '1/1000' },
    { t: 60000, bytes: 0, status: 'running', progress: '2/1000' },
    { t: 240000, bytes: 0, status: 'running', progress: '4/1000' },
  ])
  const opts = { maxEtaMs: 1800000, lowRateMs: 180000, minRateBps: 0, stallAutoKillMs: 86400000 }
  assert.equal(fire(t, 60000, opts).length, 0)
  const alerts = fire(t, 240000, opts)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'slowEta')
  assert.ok(alerts[0].evidence.etaMs > 1800000)
  assert.ok(Math.abs(alerts[0].evidence.fraction - 4 / 1000) < 1e-9)
})

test('slowEta stays silent without a parseable progress fraction', () => {
  const t = tracker(running({ progress: 'working hard' }), [
    { t: 0, bytes: 0, status: 'running', progress: 'working hard' },
    { t: 240000, bytes: 5, status: 'running', progress: 'working hard' },
  ])
  assert.equal(fire(t, 240000, { maxEtaMs: 1800000, lowRateMs: 180000, minRateBps: 0 }).length, 0)
})

test('slowEta stays silent when the estimate is under the ceiling', () => {
  const t = tracker(running({ progress: '900/1000' }), [
    { t: 0, bytes: 0, status: 'running', progress: '900/1000' },
    { t: 240000, bytes: 5, status: 'running', progress: '950/1000' },
  ])
  assert.equal(fire(t, 240000, { maxEtaMs: 1800000, lowRateMs: 180000, minRateBps: 0 }).length, 0)
})

// ---- once per job and rule -------------------------------------------------

test('the same rule fires only once for one job', () => {
  const t = tracker(running(), [{ t: 0, bytes: 0, status: 'running' }])
  const opts = { stallAutoKillMs: 600000, minRateBps: 0 }
  assert.equal(fire(t, 600000, opts).length, 1)
  assert.equal(fire(t, 900000, opts).length, 0)
  assert.equal(fire(t, 1200000, opts).length, 0)
})

test('resetting the rule memory lets a new run report again', () => {
  const t = tracker(running(), [{ t: 0, bytes: 0, status: 'running' }])
  const opts = { stallAutoKillMs: 600000, minRateBps: 0 }
  assert.equal(fire(t, 600000, opts).length, 1)
  resetAlerts(t)
  assert.equal(fire(t, 600001, opts).length, 1)
})

// ---- progress parsing ------------------------------------------------------

test('progress labels parse in the shapes jobs actually print', () => {
  assert.deepEqual(parseProgress('12/900'), { fraction: 12 / 900, current: 12, total: 900 })
  assert.equal(parseProgress('45%').fraction, 0.45)
  assert.equal(parseProgress('3/8 pages').fraction, 0.375)
  assert.equal(parseProgress('3 of 8').fraction, 0.375)
  assert.equal(parseProgress('1.2 GB / 4 GB').fraction, 0.3)
  assert.equal(parseProgress('  45 % ').fraction, 0.45)
})

test('unparseable or meaningless progress yields null', () => {
  assert.equal(parseProgress(''), null)
  assert.equal(parseProgress(undefined), null)
  assert.equal(parseProgress('done'), null)
  assert.equal(parseProgress('1/0'), null)
  assert.equal(parseProgress('0%'), null)
  assert.equal(parseProgress('0/10'), null)
})

test('ETA is derived from the observed progress rate', () => {
  assert.equal(estimateEtaMs(60000, 0.5), 60000)
  assert.equal(estimateEtaMs(60000, 1), null)
  assert.equal(estimateEtaMs(60000, 0), null)
  assert.equal(estimateEtaMs(0, 0.5), null)
})
