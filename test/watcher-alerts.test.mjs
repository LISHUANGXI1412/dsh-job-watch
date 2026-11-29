// The watcher's alerting contract: rules fire from sustained samples, auto-stop
// replays the owning caller, and the snapshot carries what the panel renders.
import test from 'node:test'
import assert from 'node:assert/strict'
import { JobWatcher } from '../lib/watcher.js'
import { DEFAULT_SETTINGS } from '../lib/settings.js'
import { createPreStepHandler } from '../lib/notify.js'

function makeJob(overrides = {}) {
  return {
    id: 'job_1',
    kind: 'shell',
    label: 'npm install',
    status: 'running',
    startedAt: 0,
    output: { total: 0 },
    ...overrides,
  }
}

function harness(options = {}) {
  let now = 0
  const jobs = options.jobs ?? [makeJob()]
  const calls = []
  const registry = {
    list: () => jobs,
    kill: (id, caller, reason) => {
      calls.push({ id, caller, reason })
      return 'requested'
    },
  }
  const watcher = new JobWatcher({
    getRegistry: () => registry,
    getSettings: options.getSettings ?? (() => DEFAULT_SETTINGS),
    now: () => now,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
  })
  return {
    watcher,
    jobs,
    calls,
    tick() {
      watcher.tick()
      return watcher.snapshot()
    },
    advance(ms) {
      now += ms
      return now
    },
    get now() {
      return now
    },
  }
}

test('a stalled job raises one alert and, when enabled, is auto-stopped', () => {
  const h = harness({
    getSettings: () => ({ ...DEFAULT_SETTINGS, stallAutoKillMs: 600000, minRateBps: 0, autoKillEnabled: true }),
  })
  h.tick()
  h.advance(600000)
  const view = h.tick()
  assert.equal(view.alerts.length, 1)
  const alert = view.alerts[0]
  assert.equal(alert.rule, 'stalled')
  assert.equal(alert.autoKilled, true)
  assert.equal(alert.killOutcome, 'requested')
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].id, 'job_1')
  assert.match(h.calls[0].reason, /rule=stalled/)
  assert.match(h.calls[0].reason, /idleMs=600000/)

  // More ticks cannot send a second stop for the same job and rule.
  h.advance(60000)
  const again = h.tick()
  assert.equal(h.calls.length, 1)
  assert.equal(again.alerts.length, 1)
})

test('auto-stop is off by default: the alert is recorded, the job is untouched', () => {
  const h = harness()
  h.tick()
  h.advance(600000)
  const view = h.tick()
  assert.equal(view.settings.autoKillEnabled, false)
  // Both the stalled and the low-rate rule are satisfied after ten silent minutes.
  assert.ok(view.alerts.some((alert) => alert.rule === 'stalled'))
  assert.ok(view.alerts.some((alert) => alert.rule === 'lowRate'))
  for (const alert of view.alerts) {
    assert.equal(alert.autoKilled, false)
    assert.equal(alert.killOutcome, null)
  }
  assert.equal(h.calls.length, 0)
})

test('auto-stop replays the session caller that revealed the job', () => {
  let now = 0
  const calls = []
  const job = makeJob({ id: 'job_owned' })
  const registry = {
    list(caller) {
      return caller === 'session-9' ? [job] : []
    },
    kill(id, caller, reason) {
      calls.push({ id, caller, reason })
      return 'requested'
    },
  }
  const watcher = new JobWatcher({
    getRegistry: () => registry,
    getSessions: () => ({ list: () => [{ id: 'session-9' }] }),
    getSettings: () => ({ ...DEFAULT_SETTINGS, stallAutoKillMs: 600000, minRateBps: 0, autoKillEnabled: true }),
    now: () => now,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
  })
  watcher.tick()
  now += 600000
  watcher.tick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].caller, 'session-9')
})

test('a failing kill is recorded instead of thrown', () => {
  const h = harness({
    getSettings: () => ({ ...DEFAULT_SETTINGS, stallAutoKillMs: 600000, minRateBps: 0, autoKillEnabled: true }),
  })
  h.watcher.getRegistry = () => ({
    list: () => h.jobs,
    kill() {
      throw new Error('unknown or foreign job')
    },
  })
  h.tick()
  h.advance(600000)
  const alert = h.tick().alerts[0]
  assert.equal(alert.autoKilled, false)
  assert.match(alert.killReason, /unknown or foreign job/)
})

test('the snapshot carries the normalized thresholds', () => {
  const h = harness({ getSettings: () => ({ minRateBps: 1e18, lowRateMs: 'bad' }) })
  const view = h.tick()
  assert.equal(view.settings.minRateBps, 1073741824)
  assert.equal(view.settings.lowRateMs, DEFAULT_SETTINGS.lowRateMs)
  assert.equal(view.settings.notifyEnabled, true)
})

test('an alert reaches the pre-step hook exactly once', async () => {
  const h = harness({
    getSettings: () => ({ ...DEFAULT_SETTINGS, stallAutoKillMs: 600000, minRateBps: 0 }),
  })
  h.tick()
  h.advance(600000)
  h.tick()
  assert.equal(h.watcher.pendingAlerts('session-1').length, 1)

  const handler = createPreStepHandler({ getWatcher: () => h.watcher, getLang: () => 'en' })
  const base = { kind: 'enter', messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }
  const first = await handler({ agent: { id: 'session-1' } }, () => base)
  assert.equal(first.messages.length, 2)
  assert.match(first.messages[1].content[0].text, /job_1/)

  const second = await handler({ agent: { id: 'session-1' } }, () => ({ kind: 'enter', messages: [] }))
  assert.equal(second.messages.length, 0)
  assert.equal(h.watcher.pendingAlerts('session-1').length, 0)
})

test('alerts are pruned to a recent feed instead of growing forever', () => {
  const jobs = []
  for (let i = 0; i < 40; i += 1) jobs.push(makeJob({ id: `job_${i}`, startedAt: 0 }))
  const h = harness({
    jobs,
    getSettings: () => ({ ...DEFAULT_SETTINGS, stallAutoKillMs: 600000, minRateBps: 0 }),
  })
  h.tick()
  h.advance(600000)
  const view = h.tick()
  assert.equal(view.alerts.length, 25)
  assert.equal(h.watcher.alerts[0].jobId, 'job_39', 'the feed is newest first and bounded')
})
