// Regression tests for the 0.2.1 maintenance round. Each block corresponds to a
// defect found by an adversarial audit, so a reintroduction fails loudly.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, SETTING_RANGES, SettingsStore, normalizeSettings } from '../lib/settings.js'
import { peakRate, recordPeakRate } from '../lib/metrics.js'
import { JobWatcher } from '../lib/watcher.js'
import { STALE_ALERT_MS, createPreStepHandler, formatAlert } from '../lib/notify.js'

// ---- settings: a cleared field is not zero --------------------------------

test('a cleared or malformed numeric setting falls back to the default', () => {
  const normalized = normalizeSettings({ maxEtaMs: null, stallAutoKillMs: '', minRateBps: false, lowRateMs: [] })
  for (const key of ['maxEtaMs', 'stallAutoKillMs', 'minRateBps', 'lowRateMs']) {
    assert.equal(normalized[key], DEFAULT_SETTINGS[key], `${key} must fall back, not clamp to the floor`)
  }
})

test('numeric strings still work and real bounds still clamp', () => {
  assert.equal(normalizeSettings({ maxEtaMs: '120000' }).maxEtaMs, 120000)
  assert.equal(normalizeSettings({ maxEtaMs: 1 }).maxEtaMs, SETTING_RANGES.maxEtaMs[0])
  assert.equal(normalizeSettings({ minRateBps: 1e12 }).minRateBps, SETTING_RANGES.minRateBps[1])
})

test('a repaired settings file is picked up without restarting the host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jw-settings-'))
  const file = join(dir, 'settings.json')
  try {
    writeFileSync(file, '{ broken', 'utf8')
    const store = new SettingsStore({ filePath: file, readRetryMs: 0 })
    assert.equal(store.read().maxEtaMs, DEFAULT_SETTINGS.maxEtaMs)
    assert.ok(store.lastError, 'the read failure is reported')
    writeFileSync(file, JSON.stringify({ maxEtaMs: 123456 }), 'utf8')
    assert.equal(store.read().maxEtaMs, 123456)
    assert.equal(store.lastError, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- metrics: the low-rate reference is a rolling window ------------------

test('the peak reference only looks at the recent window', () => {
  const tracker = {}
  recordPeakRate(tracker, 0, 10 * 1024 * 1024, 360000)
  assert.equal(peakRate(tracker, 0, 360000), 10 * 1024 * 1024)
  // Six minutes later the burst is outside the window.
  recordPeakRate(tracker, 400000, 200 * 1024, 360000)
  assert.equal(peakRate(tracker, 400000, 360000), 200 * 1024)
  // A fresh burst inside the window becomes the reference again.
  recordPeakRate(tracker, 401000, 5 * 1024 * 1024, 360000)
  assert.equal(peakRate(tracker, 401000, 360000), 5 * 1024 * 1024)
})

// ---- watcher: a failing listing must not erase the panel -------------------

function makeWatcher(options = {}) {
  let now = 0
  const registry = options.registry ?? { list: () => [] }
  const watcher = new JobWatcher({
    getRegistry: () => registry,
    getSessions: () => ({ list: () => options.sessions ?? [] }),
    getSettings: () => ({ ...DEFAULT_SETTINGS, ...options.settings }),
    now: () => now,
    pollMs: 1000,
    stallMs: 30000,
    // These regression tests exercise tracking/alerting of plain shell jobs;
    // the quantifiable-progress filter has its own test file.
    onlyQuantifiable: false,
  })
  return {
    watcher,
    advance(ms) {
      now += ms
      return now
    },
  }
}

function runningJob(id = 'job_1') {
  return { id, kind: 'shell', label: 'curl', status: 'running', startedAt: 0, output: { total: 0 } }
}

test('a failed listing never ages running jobs out of the panel', () => {
  let failing = false
  const registry = {
    list: () => {
      if (failing) throw new Error('jobs service down')
      return [runningJob()]
    },
  }
  const h = makeWatcher({ registry })
  h.watcher.tick()
  h.advance(1000)
  h.watcher.tick()
  failing = true
  // Well past the retention window: the row must survive because the listing
  // failed, not because nothing was running.
  for (let i = 0; i < 200; i += 1) {
    h.advance(1000)
    h.watcher.tick()
  }
  const during = h.watcher.snapshot()
  assert.equal(during.jobs.length, 1)
  assert.match(String(during.lastError), /jobs service down/)
  failing = false
  h.advance(1000)
  h.watcher.tick()
  assert.equal(h.watcher.snapshot().lastError, null)
})

// ---- watcher: a scheduler gap is not a stall ------------------------------

test('a scheduler gap does not report a stall or trigger a mass auto-stop', () => {
  let kills = 0
  const registry = {
    list: () => [runningJob()],
    kill: () => {
      kills += 1
      return 'requested'
    },
  }
  const h = makeWatcher({ registry, settings: { stallAutoKillMs: 60000, autoKillEnabled: true } })
  h.watcher.tick()
  // The host slept for ten minutes: no sampling happened, and every job is
  // still alive. Treating that as silence would kill all of them at once.
  h.advance(10 * 60 * 1000)
  h.watcher.tick()
  assert.equal(kills, 0, 'the gap itself must not stop jobs')
  assert.equal(h.watcher.snapshot().alerts.length, 0)
  // A real silence after the gap is still reported.
  for (let i = 0; i < 65; i += 1) {
    h.advance(1000)
    h.watcher.tick()
  }
  assert.ok(h.watcher.snapshot().alerts.some((alert) => alert.rule === 'stalled'))
})

// ---- watcher: a failed auto-stop is retried -------------------------------

test('a failed auto-stop is retried on the next tick', () => {
  let attempts = 0
  let failing = true
  const registry = {
    list: () => [runningJob()],
    kill: () => {
      attempts += 1
      if (failing) throw new Error('registry busy')
      return 'requested'
    },
  }
  const h = makeWatcher({ registry, settings: { stallAutoKillMs: 60000, autoKillEnabled: true } })
  h.watcher.tick()
  for (let i = 0; i < 61; i += 1) {
    h.advance(1000)
    h.watcher.tick()
  }
  const first = h.watcher.snapshot().alerts.find((alert) => alert.rule === 'stalled')
  assert.ok(first, 'the alert is recorded even when the stop failed')
  assert.equal(first.autoKilled, false)
  assert.match(String(first.killReason), /registry busy/)
  // The failed intent is retried on the following ticks until it succeeds.
  const afterFailure = attempts
  assert.ok(afterFailure >= 1)
  failing = false
  h.advance(1000)
  h.watcher.tick()
  const retried = h.watcher.snapshot().alerts.find((alert) => alert.rule === 'stalled')
  assert.equal(retried.autoKilled, true)
  assert.equal(retried.killOutcome, 'requested')
  assert.equal(attempts, afterFailure + 1)
})

// ---- notify: stale alerts are retired, fresh ones carry their age ---------

test('a stale alert is not injected into a new session, but is retired', async () => {
  const now = 2000000000000
  const stale = {
    id: 'alert_1',
    jobId: 'job_1',
    jobKind: 'shell',
    jobLabel: 'npm install',
    rule: 'stalled',
    at: now - STALE_ALERT_MS - 1000,
    evidence: { idleMs: 600000 },
    autoKilled: false,
    deliveredTo: [],
  }
  const alerts = [stale]
  const watcher = {
    readSettings: () => ({ notifyEnabled: true }),
    pendingAlerts: () => alerts.filter((alert) => alert.deliveredTo.length === 0),
    markAlertsDelivered: (key, ids) => {
      for (const alert of alerts) if (ids.includes(alert.id)) alert.deliveredTo.push(String(key))
    },
  }
  const handler = createPreStepHandler({ getWatcher: () => watcher, now: () => now })
  const base = { kind: 'enter', messages: [] }
  const result = await handler({ agent: { session: { id: 's1' } } }, () => base)
  assert.equal(result.messages.length, 0)
  assert.deepEqual(stale.deliveredTo, ['s1'])
})

test('a fresh but not brand-new alert states its age', () => {
  const now = 2000000000000
  const text = formatAlert(
    {
      id: 'alert_1',
      jobId: 'job_1',
      jobKind: 'shell',
      jobLabel: 'npm install',
      rule: 'stalled',
      at: now - 5 * 60000,
      evidence: { idleMs: 600000 },
      autoKilled: false,
    },
    'en',
    now,
  )
  assert.match(text, /5m/)
  assert.match(text, /old/)
})

test('a fixture-style timestamp never produces a nonsense age', () => {
  const text = formatAlert(
    { id: 'alert_1', jobId: 'job_1', jobKind: 'shell', jobLabel: 'x', rule: 'stalled', at: 600000, evidence: {}, autoKilled: false },
    'en',
  )
  assert.doesNotMatch(text, /old/)
})
