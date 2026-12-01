// Telling the AI about a fired alert, once, through `agent/pre-step`.
//
// `agent/pre-step` is a waterfall: the handler receives the payload and a
// `next()` continuation that resolves to a decision such as
// `{ kind: 'enter', messages }`. To add a message we await `next()` first and
// return a new decision with the extra message appended — mutating the array in
// place would not be used by the loop, which reads `decision.messages`.
//
// Everything this module does after `next()` is wrapped in try/catch and falls
// back to the untouched decision: a notification is a convenience, a broken
// notification must never break the turn.
import { randomUUID } from 'node:crypto'

const TEXT = {
  en: {
    head: 'Background job alert from dsh-job-watch:',
    rules: {
      stalled: 'no output and no progress change for {idle}.',
      lowRate: 'output rate collapsed for {window}: measured {actual}, peak {peak}, floor {rate}. A silent download legitimately prints little; tune the thresholds in Settings → Job watch.',
      slowEta: 'estimated remaining time is {eta}, above the {threshold} threshold (progress {percent}).',
    },
    job: '- job {id} "{label}" ({kind}): {detail}',
    killed: 'It was stopped automatically.',
    notKilled: 'It was NOT stopped (auto-stop is off or the kill failed).',
    age: 'This alert is {ago} old; check the Jobs tab before acting on it.',
    advice: 'Suggested action: verify whether it is really stuck before retrying; check the Jobs tab for the live rate.',
    more: '- plus {count} more alert(s).',
  },
  zh: {
    head: '来自 dsh-job-watch 的后台任务警报：',
    rules: {
      stalled: '已经 {idle} 没有输出、进度也没有变化。',
      lowRate: '输出速率已持续 {window} 大幅下滑：实测 {actual}，峰值 {peak}，门槛 {rate}。静默下载本来就会打印很少，可在「设置 → 任务监视」里调整阈值。',
      slowEta: '预估剩余时间约 {eta}，超过阈值 {threshold}（进度 {percent}）。',
    },
    job: '- 任务 {id}「{label}」（{kind}）：{detail}',
    killed: '已自动终止该任务。',
    notKilled: '未自动终止（自动中止已关闭，或终止失败）。',
    age: '这条警报已经过去 {ago}，动手前请先看「任务」标签页的当前状态。',
    advice: '建议：先确认它是否真的卡住，再决定是否重试；实时速率见「任务」标签页。',
    more: '- 另有 {count} 条警报。',
  },
}

/** Human-readable duration; mirrors the panel so the two never disagree. */
export function formatAlertDuration(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const tail = minutes % 60
  return tail > 0 ? `${hours}h ${tail}m` : `${hours}h`
}

function formatBytesRate(bytes) {
  const n = Math.max(0, Number(bytes) || 0)
  if (n < 1024) return `${Math.round(n)} B/s`
  const units = ['KB/s', 'MB/s', 'GB/s']
  let value = n / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function percent(fraction) {
  const value = Math.max(0, Math.min(1, Number(fraction) || 0)) * 100
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`
}

function detailFor(alert, dict) {
  const evidence = alert.evidence ?? {}
  const values = {
    idle: formatAlertDuration(evidence.idleMs),
    rate: formatBytesRate(evidence.thresholdBps),
    actual: formatBytesRate(evidence.avgBps),
    peak: formatBytesRate(evidence.peakBps),
    window: formatAlertDuration(evidence.windowMs),
    eta: formatAlertDuration(evidence.etaMs),
    threshold: formatAlertDuration(evidence.thresholdMs),
    percent: percent(evidence.fraction),
  }
  let line = dict.rules[alert.rule] ?? dict.rules.stalled
  for (const [key, value] of Object.entries(values)) line = line.split(`{${key}}`).join(value)
  return line
}

/** One alert as one or two plain-text lines, in the requested language. */
export function formatAlert(alert, lang = 'en', now = Date.now()) {
  const dict = TEXT[String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en']
  const job = dict.job
    .replace('{id}', alert.jobId || '?')
    .replace('{label}', alert.jobLabel || alert.jobKind || 'job')
    .replace('{kind}', alert.jobKind || 'job')
    .replace('{detail}', detailFor(alert, dict))
  const lines = [job, `  ${alert.autoKilled ? dict.killed : dict.notKilled}`]
  // An alert can sit in the feed for a while before a session picks it up; the
  // model must know it is not necessarily describing "right now".
  const age = alertAgeMs(alert, now)
  if (age !== null && age >= 60000) lines.push(`  ${dict.age.replace('{ago}', formatAlertDuration(age))}`)
  return lines.join('\n')
}

/** Alerts older than this are left in the panel instead of injected in-band. */
export const STALE_ALERT_MS = 30 * 60 * 1000

// Guards against fixture-style timestamps (small numbers): an age is only
// meaningful for a real epoch value.
const MIN_EPOCH_MS = 1000000000000

/** Age of an alert in ms, or null when the timestamp cannot be trusted. */
export function alertAgeMs(alert, now = Date.now()) {
  const at = Number(alert?.at)
  if (!Number.isFinite(at) || at < MIN_EPOCH_MS) return null
  return Math.max(0, Number(now) - at)
}

/** The full message body for the next step, or null when there is nothing to say. */
export function buildAlertNotice(alerts, lang = 'en', now = Date.now()) {
  if (!Array.isArray(alerts) || alerts.length === 0) return null
  const dict = TEXT[String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en']
  const lines = [dict.head]
  const shown = alerts.slice(0, 5)
  for (const alert of shown) lines.push(formatAlert(alert, lang, now))
  if (alerts.length > shown.length) lines.push(dict.more.replace('{count}', String(alerts.length - shown.length)))
  lines.push(dict.advice)
  return lines.join('\n')
}

/** Message shape the agent loop accepts on `user/message`. */
export function createNoticeMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  }
}

/** Key one delivery ledger per session; the agent id is the fallback. */
export function sessionKeyOf(agent) {
  const id = agent?.session?.id ?? agent?.sessionId ?? agent?.id
  return id === undefined || id === null ? 'default' : String(id)
}

/**
 * Build the `agent/pre-step` handler.
 *
 * Contract with the tests and the runtime:
 * - no pending alerts => the decision is returned untouched, same array identity
 * - pending alerts    => exactly one appended user message, marked delivered
 * - any failure of ours => the untouched decision (never breaks the turn)
 */
export function createPreStepHandler(options = {}) {
  const getWatcher = options.getWatcher ?? (() => undefined)
  const getLang = options.getLang ?? (() => 'en')
  const now = options.now ?? (() => Date.now())

  return async function preStep(payload, next) {
    // Pipeline errors belong to the pipeline; do not mask them.
    const decision = await next()
    try {
      if (!decision || decision.kind !== 'enter') return decision
      const watcher = getWatcher()
      if (!watcher || typeof watcher.pendingAlerts !== 'function') return decision
      if (watcher.readSettings().notifyEnabled !== true) return decision
      const sessionKey = sessionKeyOf(payload?.agent)
      const pending = watcher.pendingAlerts(sessionKey)
      if (pending.length === 0) return decision
      const at = now()
      // A stale alert is a panel artifact, not current state: injecting it would
      // send the model to investigate a job that ended long ago.
      const fresh = pending.filter((alert) => {
        const age = alertAgeMs(alert, at)
        return age === null || age <= STALE_ALERT_MS
      })
      if (fresh.length === 0) {
        watcher.markAlertsDelivered(sessionKey, pending.map((alert) => alert.id))
        return decision
      }
      const text = buildAlertNotice(fresh, getLang(), at)
      if (!text) return decision
      const message = createNoticeMessage(text)
      const messages = Array.isArray(decision.messages) ? [...decision.messages, message] : [message]
      // Mark only after the decision is complete: a throw above costs one
      // notification, never a lost turn or a duplicated alert.
      watcher.markAlertsDelivered(sessionKey, pending.map((alert) => alert.id))
      return { ...decision, messages }
    } catch {
      return decision
    }
  }
}
