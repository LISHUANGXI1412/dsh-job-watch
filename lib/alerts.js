// Alert rules for background jobs.
//
// Design constraint: every rule needs *sustained* evidence, not one sample. A
// download that dips for two seconds, or a command that prints nothing for a
// moment, must not be treated as broken. So:
//
//   stalled  idle (last bytes/progress change) is by construction cumulative
//   lowRate  the rate must collapse relative to the job's own peak (or fall
//            below the absolute floor when relativeOnly is off) and stay there
//            for lowRateMs
//   slowEta  the estimate must stay above maxEtaMs for lowRateMs, and needs a
//            parseable progress fraction before it can speak at all
//
// This module is pure and clock-free: callers pass `now`, the derived view and
// the settings. Rule state lives on the tracker, so one tracker = one job.
import { normalizeSettings } from './settings.js'
import { shortLabel } from './labels.js'

export const RULES = Object.freeze(['stalled', 'lowRate', 'slowEta'])

const UNIT_BYTES = {
  b: 1,
  kb: 1024,
  kib: 1024,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
}

function toNumber(text) {
  const n = Number(String(text ?? '').replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

/**
 * Read a completion fraction out of a human progress label. DSH jobs report
 * `progress` as an opaque string, so this recognises the shapes people actually
 * see: "45%", "12/900", "3 of 8", "3/8 pages" and "1.2 GB / 4 GB".
 * Returns `{ fraction, current, total }` or null when there is no ratio.
 */
export function parseProgress(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const fraction = value > 1 ? value / 100 : value
    return fraction > 0 && fraction <= 1 ? { fraction, current: null, total: null } : null
  }
  const text = String(value ?? '').trim()
  if (!text) return null

  // "45 %" — a percentage is unambiguous.
  const percent = text.match(/(\d+(?:[.,]\d+)?)\s*%/)
  if (percent) {
    const n = toNumber(percent[1])
    if (n !== null) {
      const fraction = Math.min(1, Math.max(0, n / 100))
      return fraction > 0 ? { fraction, current: null, total: null } : null
    }
  }

  // "1.2 GB / 4 GB" — a byte ratio, checked before the bare-number ratio so the
  // units cannot be mistaken for the divisor.
  const bytes = text.match(
    /(\d+(?:[.,]\d+)?)\s*(b|kb|kib|mb|mib|gb|gib|tb|tib)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(b|kb|kib|mb|mib|gb|gib|tb|tib)/i,
  )
  if (bytes) {
    const current = toNumber(bytes[1])
    const total = toNumber(bytes[3])
    if (current !== null && total !== null && total > 0) {
      const fraction = Math.min(1, Math.max(0, (current * UNIT_BYTES[bytes[2].toLowerCase()]) / (total * UNIT_BYTES[bytes[4].toLowerCase()])))
      return fraction > 0 ? { fraction, current: current * UNIT_BYTES[bytes[2].toLowerCase()], total: total * UNIT_BYTES[bytes[4].toLowerCase()] } : null
    }
  }

  // "12/900", "3 of 8", "3/8 pages", "step 2 of 5".
  const ratio = text.match(/(\d+(?:[.,]\d+)?)\s*(?:\/|of)\s*(\d+(?:[.,]\d+)?)/i)
  if (ratio) {
    const current = toNumber(ratio[1])
    const total = toNumber(ratio[2])
    if (current !== null && total !== null && total > 0) {
      const fraction = Math.min(1, Math.max(0, current / total))
      return fraction > 0 ? { fraction, current, total } : null
    }
  }

  return null
}

/**
 * Remaining time at the *observed progress rate* (fraction gained per elapsed
 * millisecond). Deliberately based on progress, not on output bytes: a silent
 * download moves no output bytes at all, and an infinite ETA would make the
 * slow-ETA rule useless for exactly the jobs it exists for.
 * Returns null when there is nothing honest to estimate from.
 */
export function estimateEtaMs(elapsedMs, fraction) {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(fraction)) return null
  if (fraction <= 0 || fraction >= 1 || elapsedMs <= 0) return null
  return Math.max(0, Math.round((elapsedMs * (1 - fraction)) / fraction))
}

function alertState(tracker) {
  if (!tracker.alerts || typeof tracker.alerts !== 'object' || !tracker.alerts.fired) {
    tracker.alerts = {
      lowSince: null,
      etaSince: null,
      fired: Object.create(null),
      lastFiredAt: Object.create(null),
      killRequested: false,
    }
  }
  const state = tracker.alerts
  // States built by an older version (or a test fixture) may lack this map.
  if (!state.lastFiredAt || typeof state.lastFiredAt !== 'object') state.lastFiredAt = Object.create(null)
  return state
}

/**
 * How long a rule must stay quiet after firing before it may speak again.
 *
 * A rule re-arms as soon as its condition clears — otherwise a transfer that
 * stalls once, recovers, and hangs again would never be reported a second time,
 * which is exactly when the warning matters most. The cooldown keeps a job that
 * oscillates around the threshold from turning into an alert stream.
 */
function rearmMs(settings) {
  return Math.max(60000, Number(settings.lowRateMs) || 0)
}

function canFire(state, rule, now, settings) {
  if (state.fired[rule]) return false
  const last = Number(state.lastFiredAt[rule])
  if (!Number.isFinite(last)) return true
  return now - last >= rearmMs(settings)
}

/** Drop the per-job rule memory (used when a job id is reused or a job ends). */
export function resetAlerts(tracker) {
  if (tracker) tracker.alerts = undefined
}

/** Compact "rule evidence" string for kill reasons and logs. */
export function describeAlert(alert) {
  const evidence = alert?.evidence ?? {}
  const parts = []
  for (const [key, value] of Object.entries(evidence)) {
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${key}=${Math.round(value)}`)
  }
  return parts.length > 0 ? parts.join(' ') : 'no evidence'
}

function makeAlert(tracker, rule, now, evidence) {
  const full = String(tracker.job?.label ?? tracker.job?.kind ?? 'job')
  return {
    id: null,
    jobId: String(tracker.job?.id ?? ''),
    jobKind: String(tracker.job?.kind ?? ''),
    // The alert text never quotes the whole command: one short tag instead.
    jobLabel: shortLabel(full) || String(tracker.job?.kind ?? 'job'),
    jobLabelFull: full,
    rule,
    at: now,
    evidence,
    autoKilled: false,
    killOutcome: null,
    killReason: null,
    deliveredTo: [],
  }
}

/**
 * Does this sample look "too slow"?
 *
 * Absolute thresholds are meaningless for a job that was only ever slow (a
 * command that prints one short line per second is healthy at 60 B/s). In the
 * default relative mode the rule needs two facts:
 *
 *   1. the job was once fast: its peak rate reached 4 × minRateBps
 *   2. it has since collapsed: now < minRateBps, or now < 20% of that peak
 *
 * `relativeOnly: false` restores the old absolute check for users who really
 * mean "below this rate, no matter what the job used to do".
 */
export function isLowRate(view, settings, peakBps) {
  const rate = Number(view?.rateBps) || 0
  const threshold = settings.minRateBps
  // 0 means "disabled" in both modes; otherwise 0 would suddenly become a peak.
  if (!(threshold > 0)) return false
  if (settings.relativeOnly === false) return rate < threshold
  const peak = Number.isFinite(peakBps) ? peakBps : 0
  if (peak < threshold * 4) return false
  return rate < threshold || rate < peak * 0.2
}

/**
 * How far back the "was this job ever fast?" reference reaches.
 *
 * Two sustain windows, so a genuine slowdown is still judged against the speed
 * the job really had a few minutes ago, while a burst from earlier in a long
 * download is no longer allowed to define "normal" forever.
 */
export function peakWindowMs(settings) {
  const sustain = Number(settings?.lowRateMs) || 0
  return Math.max(120000, sustain * 2)
}

/**
 * Evaluate all three rules for one sampled job.
 *
 * @returns {Array} alerts that fired on this tick; the caller records them and
 *   decides whether to kill. A rule fires once per *sustained episode*: it
 *   re-arms when its condition clears (so a second hang is reported) but not
 *   more often than the cooldown in `rearmMs` (so an oscillating job cannot
 *   flood the feed). A finished job only resets its rule memory.
 */
export function evaluateAlerts(tracker, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : 0
  const settings = normalizeSettings(options.settings)
  const view = options.view ?? {}
  const state = alertState(tracker)
  const fired = []

  // A job that is no longer running cannot be stalled or slow, and its streak
  // must not survive into a later run. A finished job's rule memory is released
  // here as well; the recent-alert feed (owned by the watcher) still shows it.
  if (!view.running) {
    state.lowSince = null
    state.etaSince = null
    state.fired = Object.create(null)
    return fired
  }

  // Re-arm on recovery: the next silence is a new episode and must be able to
  // report. `canFire` is what prevents an oscillating job from spamming.
  const stalledNow = view.idleMs >= settings.stallAutoKillMs
  if (!stalledNow) {
    if (state.fired.stalled) delete state.fired.stalled
  } else if (canFire(state, 'stalled', now, settings)) {
    state.fired.stalled = true
    state.lastFiredAt.stalled = now
    fired.push(makeAlert(tracker, 'stalled', now, { idleMs: view.idleMs, thresholdMs: settings.stallAutoKillMs }))
  }

  const peakBps = Number.isFinite(options.peakBps) ? options.peakBps : 0
  const rateSlow = isLowRate(view, settings, peakBps)
  if (!rateSlow) {
    state.lowSince = null
    if (state.fired.lowRate) delete state.fired.lowRate
  } else {
    if (state.lowSince === null) state.lowSince = now
    if (now - state.lowSince >= settings.lowRateMs && canFire(state, 'lowRate', now, settings)) {
      state.fired.lowRate = true
      state.lastFiredAt.lowRate = now
      fired.push(
        makeAlert(tracker, 'lowRate', now, {
          avgBps: view.rateBps,
          thresholdBps: settings.minRateBps,
          peakBps,
          windowMs: settings.lowRateMs,
          relativeOnly: settings.relativeOnly === true,
        }),
      )
    }
  }

  const parsed = parseProgress(view.progress)
  const etaMs = parsed ? estimateEtaMs(view.elapsedMs, parsed.fraction) : null
  const etaSlow = etaMs !== null && etaMs > settings.maxEtaMs
  if (!etaSlow) {
    state.etaSince = null
    if (state.fired.slowEta) delete state.fired.slowEta
  } else {
    if (state.etaSince === null) state.etaSince = now
    if (now - state.etaSince >= settings.lowRateMs && canFire(state, 'slowEta', now, settings)) {
      state.fired.slowEta = true
      state.lastFiredAt.slowEta = now
      fired.push(
        makeAlert(tracker, 'slowEta', now, {
          etaMs,
          thresholdMs: settings.maxEtaMs,
          fraction: parsed.fraction,
          elapsedMs: view.elapsedMs,
        }),
      )
    }
  }

  return fired
}
