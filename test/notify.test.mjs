// Telling the AI: one message per alert per session, and never at the cost of
// the turn itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAlertNotice, createPreStepHandler, formatAlert } from '../lib/notify.js'

function alert(overrides = {}) {
  return {
    id: 'alert_1',
    jobId: 'job_1',
    jobKind: 'shell',
    jobLabel: 'npm install',
    rule: 'stalled',
    at: 600000,
    evidence: { idleMs: 600000, thresholdMs: 600000 },
    autoKilled: false,
    killOutcome: null,
    killReason: null,
    deliveredTo: [],
    ...overrides,
  }
}

function fakeWatcher(alerts, options = {}) {
  return {
    readSettings: () => ({ notifyEnabled: options.notifyEnabled !== false }),
    pendingAlerts(key) {
      if (options.throwPending) throw new Error('ledger exploded')
      return alerts.filter((entry) => !entry.deliveredTo.includes(String(key)))
    },
    markAlertsDelivered(key, ids) {
      for (const entry of alerts) {
        if (ids.includes(entry.id) && !entry.deliveredTo.includes(String(key))) entry.deliveredTo.push(String(key))
      }
    },
  }
}

function decision(text = 'hello') {
  return { kind: 'enter', messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }] }
}

function payload(sessionId) {
  return { agent: { id: sessionId, session: { id: sessionId } }, messages: [], turn: 1, step: 1 }
}

test('no pending alert returns the decision untouched', async () => {
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher([]) })
  const base = decision()
  const result = await handler(payload('s1'), () => base)
  assert.equal(result, base)
  assert.equal(result.messages.length, 1)
})

test('an alert is appended once and only once', async () => {
  const alerts = [alert()]
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher(alerts) })
  const base = decision()
  const first = await handler(payload('s1'), () => base)
  assert.equal(first.messages.length, 2)
  const injected = first.messages[1]
  assert.equal(injected.role, 'user')
  assert.ok(injected.id)
  assert.match(injected.content[0].text, /job_1/)
  assert.match(injected.content[0].text, /npm install/)
  assert.equal(base.messages.length, 1, 'the original decision is not mutated')

  const second = await handler(payload('s1'), () => decision())
  assert.equal(second.messages.length, 1, 'the same alert is not delivered twice')
})

test('each session receives an alert once', async () => {
  const alerts = [alert()]
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher(alerts) })
  assert.equal((await handler(payload('s1'), () => decision())).messages.length, 2)
  assert.equal((await handler(payload('s2'), () => decision())).messages.length, 2)
  assert.equal((await handler(payload('s1'), () => decision())).messages.length, 1)
  assert.equal((await handler(payload('s2'), () => decision())).messages.length, 1)
  assert.deepEqual(alerts[0].deliveredTo, ['s1', 's2'])
})

test('notifyEnabled=false injects nothing and marks nothing', async () => {
  const alerts = [alert()]
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher(alerts, { notifyEnabled: false }) })
  const result = await handler(payload('s1'), () => decision())
  assert.equal(result.messages.length, 1)
  assert.deepEqual(alerts[0].deliveredTo, [])
})

test('a broken notifier cannot break the turn', async () => {
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher([alert()], { throwPending: true }) })
  const base = decision()
  const result = await handler(payload('s1'), () => base)
  assert.equal(result, base)
})

test('a rejected step is left alone', async () => {
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher([alert()]) })
  const base = { kind: 'reject' }
  assert.equal(await handler(payload('s1'), () => base), base)
})

test('errors from the pipeline itself are not masked', async () => {
  const handler = createPreStepHandler({ getWatcher: () => fakeWatcher([alert()]) })
  await assert.rejects(
    handler(payload('s1'), () => {
      throw new Error('pipeline down')
    }),
    /pipeline down/,
  )
})

test('the notice is bilingual and says whether the job was stopped', () => {
  const stopped = alert({ autoKilled: true })
  const english = buildAlertNotice([stopped], 'en')
  assert.match(english, /Background job alert/)
  assert.match(english, /stopped automatically/)
  const chinese = buildAlertNotice([stopped], 'zh')
  assert.match(chinese, /后台任务警报/)
  assert.match(chinese, /已自动终止/)
  const kept = formatAlert(alert({ autoKilled: false }), 'zh')
  assert.match(kept, /未自动终止/)
})

test('every rule renders its own numbers', () => {
  const lowRate = formatAlert(alert({ rule: 'lowRate', evidence: { avgBps: 100, thresholdBps: 8192, peakBps: 1024 * 1024, windowMs: 180000 } }), 'en')
  assert.match(lowRate, /8\.0 KB\/s/)
  assert.match(lowRate, /1\.0 MB\/s/)
  assert.match(lowRate, /peak/)
  const slowEta = formatAlert(alert({ rule: 'slowEta', evidence: { etaMs: 3600000, thresholdMs: 1800000, fraction: 0.25, elapsedMs: 60000 } }), 'en')
  assert.match(slowEta, /25%/)
  assert.match(slowEta, /1h/)
  assert.match(slowEta, /30m/)
})
