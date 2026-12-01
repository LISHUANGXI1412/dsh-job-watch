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

function fire(t, now, overrides = {}, extra = {}) {
  return evaluateAlerts(t, {
    now,
    view: view(t, now),
    settings: { ...DEFAULT_SETTINGS, ...overrides },
    ...extra,
  })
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

// ---- lowRate (absolute mode, relativeOnly: false) --------------------------
// The default relative mode is covered further down and in watcher-alerts.

const absolute = { lowRateMs: 180000, stallAutoKillMs: 86400000, relativeOnly: false }

test('lowRate needs the whole window below the threshold', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 180000, bytes: 0, status: 'running' },
  ])
  assert.equal(fire(t, 0, absolute).length, 0)
  assert.equal(fire(t, 60000, absolute).length, 0)
  const alerts = fire(t, 180000, absolute)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'lowRate')
  assert.equal(alerts[0].evidence.avgBps, 0)
  assert.equal(alerts[0].evidence.thresholdBps, DEFAULT_SETTINGS.minRateBps)
  assert.equal(alerts[0].evidence.windowMs, 180000)
  assert.equal(alerts[0].evidence.relativeOnly, false)
})

test('lowRate does not fire when the rate is above the threshold', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 180000, bytes: 180000 * 50000, status: 'running' },
  ])
  assert.equal(fire(t, 180000, absolute).length, 0)
})

test('a brief burst resets the low-rate window', () => {
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 120000, bytes: 0, status: 'running' },
  ])
  assert.equal(fire(t, 120000, absolute).length, 0)

  // Bytes jump: the sampled rate is now far above the threshold.
  const burst = 50 * 1024 * 1024
  record(t, { t: 121000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 121000, absolute).length, 0)
  assert.equal(t.alerts.lowSince, null, 'the burst resets the streak')

  // Five quiet samples push the burst out of the averaging window; the streak
  // restarts at 126000 and needs another full window.
  for (let i = 1; i <= 5; i += 1) record(t, { t: 121000 + i * 1000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 126000, absolute).length, 0)
  assert.equal(t.alerts.lowSince, 126000)
  assert.equal(fire(t, 305999, absolute).length, 0)
  assert.equal(fire(t, 306000, absolute).length, 1)
})

// ---- lowRate (relative mode, the default) ---------------------------------

const relative = { lowRateMs: 180000, stallAutoKillMs: 86400000 }

test('relative lowRate never fires for a job that was never fast', () => {
  // One short line per second is a healthy 60 B/s job, not a network problem.
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 60000, bytes: 60 * 60, status: 'running' },
    { t: 180000, bytes: 60 * 180, status: 'running' },
  ])
  assert.equal(fire(t, 180000, relative, { peakBps: 60 }).length, 0)
  assert.equal(fire(t, 360000, relative, { peakBps: 60 }).length, 0)
})

test('relative lowRate fires after a fast job collapses', () => {
  const peakBps = 1024 * 1024
  const fastBytes = 60 * 1024 * 1024
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 60000, bytes: fastBytes, status: 'running' },
  ])
  assert.equal(fire(t, 60000, relative, { peakBps }).length, 0, 'still running at peak')

  // The stream stops. Five quiet samples slide the fast phase out of the
  // averaging window, which is what the per-second sampler sees in production.
  record(t, { t: 240000, bytes: fastBytes, status: 'running' })
  for (let i = 1; i <= 5; i += 1) record(t, { t: 240000 + i * 1000, bytes: fastBytes, status: 'running' })
  assert.equal(fire(t, 245000, relative, { peakBps }).length, 0, 'the streak starts here')
  const alerts = fire(t, 425000, relative, { peakBps })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'lowRate')
  assert.equal(alerts[0].evidence.relativeOnly, true)
  assert.equal(alerts[0].evidence.peakBps, peakBps)
  assert.ok(alerts[0].evidence.avgBps < DEFAULT_SETTINGS.minRateBps)
})

test('relative lowRate needs the sustained window, not one slow sample', () => {
  const peakBps = 1024 * 1024
  const fastBytes = 60 * 1024 * 1024
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 60000, bytes: fastBytes, status: 'running' },
  ])
  assert.equal(fire(t, 60000, relative, { peakBps }).length, 0)
  record(t, { t: 240000, bytes: fastBytes, status: 'running' })
  for (let i = 1; i <= 5; i += 1) record(t, { t: 240000 + i * 1000, bytes: fastBytes, status: 'running' })
  const collapseAt = fire(t, 245000, relative, { peakBps })
  assert.equal(collapseAt.length, 0)
  assert.equal(t.alerts.lowSince, 245000)
  // The collapse starts at 245000; 179999 ms later is still short of the window.
  assert.equal(fire(t, 424999, relative, { peakBps }).length, 0)
  assert.equal(fire(t, 425000, relative, { peakBps }).length, 1)
})

test('relativeOnly=false falls back to the absolute threshold', () => {
  // Never fast, but the user asked for the absolute rule: it fires.
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 180000, bytes: 0, status: 'running' },
  ])
  const opts = { ...relative, relativeOnly: false }
  assert.equal(fire(t, 0, opts, { peakBps: 0 }).length, 0)
  const alerts = fire(t, 180000, opts, { peakBps: 0 })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].rule, 'lowRate')
  assert.equal(alerts[0].evidence.relativeOnly, false)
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

test('a rule re-arms after recovery so a second stall is reported', () => {
  const opts = { stallAutoKillMs: 600000, minRateBps: 0 }
  const t = tracker(running(), [{ t: 0, bytes: 0, status: 'running' }])
  assert.equal(fire(t, 600000, opts).length, 1)
  // Output resumes: the silence ends, so the rule must go back to armed.
  record(t, { t: 700000, bytes: 100, status: 'running' })
  assert.equal(fire(t, 700000, opts).length, 0)
  // A fresh ten-minute silence is a new episode, not the tail of the old one.
  const again = fire(t, 1300000, opts)
  assert.equal(again.length, 1)
  assert.equal(again[0].rule, 'stalled')
})

test('the cooldown keeps an oscillating job from spamming alerts', () => {
  const opts = { stallAutoKillMs: 30000, lowRateMs: 180000, minRateBps: 0 }
  const t = tracker(running(), [{ t: 0, bytes: 0, status: 'running' }])
  assert.equal(fire(t, 30000, opts).length, 1)
  record(t, { t: 40000, bytes: 50, status: 'running' })
  assert.equal(fire(t, 40000, opts).length, 0)
  // Stalled again, but too soon after the first alert to speak.
  assert.equal(fire(t, 70000, opts).length, 0)
  // Past the cooldown, the same silence is reported.
  const later = fire(t, 220000, opts)
  assert.equal(later.length, 1)
  assert.equal(later[0].rule, 'stalled')
})

test('lowRate re-arms and reports a second collapse', () => {
  const opts = { minRateBps: 8192, relativeOnly: false, lowRateMs: 60000, stallAutoKillMs: 86400000 }
  const t = tracker(running(), [
    { t: 0, bytes: 0, status: 'running' },
    { t: 60000, bytes: 0, status: 'running' },
  ])
  assert.equal(fire(t, 60000, opts).length, 0)
  assert.equal(fire(t, 120000, opts).length, 1, 'the first collapse is reported')
  // A burst clears the rule.
  const burst = 50 * 1024 * 1024
  record(t, { t: 121000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 121000, opts).length, 0)
  for (let i = 1; i <= 5; i += 1) record(t, { t: 121000 + i * 1000, bytes: burst, status: 'running' })
  assert.equal(fire(t, 126000, opts).length, 0)
  // The second sustained collapse, past the cooldown, is reported too.
  const second = fire(t, 186000, opts)
  assert.equal(second.length, 1)
  assert.equal(second[0].rule, 'lowRate')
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
