// The watcher holds no Cordis, timer or I/O knowledge: it is handed a registry
// accessor and a clock, so the whole sampling policy is testable in CI without
// the Harness runtime installed.
import { DEFAULTS, clamp, createTracker, derive, recordSample } from './metrics.js'
import { describeAlert, evaluateAlerts } from './alerts.js'
import { DEFAULT_SETTINGS, normalizeSettings } from './settings.js'
import { shortLabel } from './labels.js'

// A finished job stays listed for this long so the panel can show the outcome
// instead of dropping the row the instant it completes.
const FINISHED_RETENTION_MS = 120000

// Alerts are a recent-history feed for the panel, not a log file: keep the list
// bounded so a long session cannot grow the snapshot without limit.
const MAX_ALERTS = 25

export class JobWatcher {
  constructor(options = {}) {
    this.pollMs = clamp(options.pollMs ?? DEFAULTS.pollMs, 250, 10000)
    this.stallMs = clamp(options.stallMs ?? DEFAULTS.stallMs, 3000, 600000)
    this.historySeconds = clamp(options.historySeconds ?? DEFAULTS.historySeconds, 30, 600)
    this.getRegistry = options.getRegistry ?? (() => undefined)
    // The job registry only reveals *owned* jobs to a matching caller
    // (`list(caller?)` — "omission sees only unowned jobs"), so a panel that
    // wants to show real work has to know which sessions to ask about.
    this.getSessions = options.getSessions ?? (() => undefined)
    // Alert thresholds come from the persisted settings store when present; the
    // built-in defaults keep the watcher usable on its own in tests.
    this.getSettings = options.getSettings ?? (() => DEFAULT_SETTINGS)
    this.now = options.now ?? Date.now
    this.trackers = new Map()
    this.alerts = []
    this.alertSerial = 0
    this.available = false
    this.lastError = null
    this.lastTickAt = 0
  }

  /** Thresholds in effect right now, always normalized. */
  readSettings() {
    let raw
    try {
      raw = this.getSettings()
    } catch {
      raw = DEFAULT_SETTINGS
    }
    return normalizeSettings(raw)
  }

  tick() {
    const registry = this.getRegistry()
    const now = this.now()
    this.lastTickAt = now
    if (!registry || typeof registry.list !== 'function') {
      this.available = false
      return
    }
    this.available = true

    let jobs = []
    try {
      jobs = registry.list() ?? []
    } catch (error) {
      this.lastError = String(error?.message ?? error)
      jobs = []
    }

    const seen = new Set()
    for (const job of jobs) {
      if (!job || !job.id) continue
      seen.add(job.id)
      let tracker = this.trackers.get(job.id)
      if (!tracker) {
        tracker = createTracker(job, { now, pollMs: this.pollMs, historySeconds: this.historySeconds })
        this.trackers.set(job.id, tracker)
      }
      tracker.job = job
      tracker.caller = tracker.caller ?? job.owner
      recordSample(tracker, {
        now,
        bytes: job.output?.total ?? 0,
        status: job.status,
        progress: job.progress,
      })
    }

    // Owned jobs are invisible to a caller-less list(), so ask once per session.
    for (const caller of this.sessionCallers()) {
      let owned = []
      try {
        owned = registry.list(caller) ?? []
      } catch {
        continue
      }
      for (const job of owned) {
        if (!job || !job.id || seen.has(job.id)) continue
        seen.add(job.id)
        let tracker = this.trackers.get(job.id)
        if (!tracker) {
          tracker = createTracker(job, { now, pollMs: this.pollMs, historySeconds: this.historySeconds })
          this.trackers.set(job.id, tracker)
        }
        tracker.job = job
        tracker.caller = caller
        recordSample(tracker, {
          now,
          bytes: job.output?.total ?? 0,
          status: job.status,
          progress: job.progress,
        })
      }
    }

    // Rules are evaluated against the freshly sampled trackers, then dead jobs
    // are dropped: retention must not delete evidence before it is read.
    this.evaluateAlerts(now)

    for (const [id, tracker] of this.trackers) {
      if (seen.has(id)) continue
      const reference = tracker.job?.finishedAt ?? tracker.lastActivityAt
      if (now - reference > FINISHED_RETENTION_MS) this.trackers.delete(id)
    }
  }

  /**
   * One pass of the alert rules over every tracked job. A rule fires at most
   * once per job (`evaluateAlerts` keeps that promise); this method records the
   * alert and, when auto-stop is enabled, asks the registry to stop the job.
   */
  evaluateAlerts(now) {
    const settings = this.readSettings()
    for (const tracker of this.trackers.values()) {
      if (!tracker.job) continue
      let fired = []
      try {
        const view = derive(tracker, { now, stallMs: this.stallMs })
        // The low-rate rule compares against this job's own best observed rate,
        // so the peak must outlive the sparkline's short sample window.
        const peakBps = Math.max(Number(tracker.peakRateBps) || 0, view.rateBps)
        tracker.peakRateBps = peakBps
        fired = evaluateAlerts(tracker, { now, settings, view, peakBps })
      } catch (error) {
        // A rule must never take the sampler down with it.
        this.lastError = String(error?.message ?? error)
        continue
      }
      for (const alert of fired) {
        alert.id = `alert_${++this.alertSerial}`
        if (settings.autoKillEnabled) this.killForAlert(tracker, alert)
        this.alerts.unshift(alert)
      }
    }
    // Keep the feed bounded, but prefer dropping alerts that already reached a
    // session: an undelivered alert is still useful to the AI on its next step.
    while (this.alerts.length > MAX_ALERTS) {
      let index = -1
      for (let i = this.alerts.length - 1; i >= 0; i -= 1) {
        if (this.alerts[i].deliveredTo.length > 0) {
          index = i
          break
        }
      }
      this.alerts.splice(index === -1 ? this.alerts.length - 1 : index, 1)
    }
  }

  /**
   * Stop the job on the rule's behalf. The registry only accepts a kill from the
   * caller that owns the job, so replay the caller that revealed it — the same
   * identity `kill()` uses. Success is latched so two rules firing on one tick
   * cannot send two kill requests.
   */
  killForAlert(tracker, alert) {
    const state = tracker.alerts
    if (state && state.killRequested) {
      alert.killReason = 'another rule already requested a stop'
      return
    }
    const registry = this.getRegistry()
    if (!registry || typeof registry.kill !== 'function') {
      alert.killReason = 'the jobs service is not available'
      return
    }
    const caller = tracker.caller ?? tracker.job?.owner
    const reason = `auto-stopped by dsh-job-watch: rule=${alert.rule} ${describeAlert(alert)}`
    try {
      const outcome = registry.kill(alert.jobId, caller, reason)
      alert.autoKilled = true
      alert.killOutcome = outcome ?? 'requested'
      if (state) state.killRequested = true
    } catch (error) {
      alert.killReason = String(error?.message ?? error)
    }
  }

  /** Alerts not yet delivered to `sessionKey`, oldest first. */
  pendingAlerts(sessionKey) {
    const key = String(sessionKey)
    return this.alerts
      .filter((alert) => !alert.deliveredTo.includes(key))
      .slice()
      .reverse()
  }

  /** Record delivery so one alert reaches one session exactly once. */
  markAlertsDelivered(sessionKey, ids) {
    const key = String(sessionKey)
    const wanted = new Set(Array.isArray(ids) ? ids : [])
    for (const alert of this.alerts) {
      if (!wanted.has(alert.id)) continue
      if (!alert.deliveredTo.includes(key)) alert.deliveredTo.push(key)
    }
  }

  /** Session ids to ask the registry about; empty when the session store is absent. */
  sessionCallers() {
    let store
    try {
      store = this.getSessions()
    } catch {
      return []
    }
    if (!store || typeof store.list !== 'function') return []
    let sessions
    try {
      sessions = store.list() ?? []
    } catch {
      return []
    }
    const ids = []
    for (const session of sessions) {
      const id = session && (session.id ?? session.sessionId)
      if (id) ids.push(String(id))
      // A huge persisted backlog must not turn one poll into hundreds of queries.
      if (ids.length >= 200) break
    }
    return ids
  }

  snapshot() {
    const now = this.now()
    if (this.lastTickAt === 0 || now - this.lastTickAt > this.pollMs * 3) this.tick()

    const jobs = []
    for (const tracker of this.trackers.values()) {
      const view = tracker.job ?? {}
      const derived = derive(tracker, { now, stallMs: this.stallMs })
      const fullLabel = String(view.label ?? view.kind ?? 'job')
      jobs.push({
        id: String(view.id ?? ''),
        kind: String(view.kind ?? ''),
        // `label` stays the raw command (the panel shows it in the tooltip and
        // the expandable area); `shortLabel` is what fits in one row.
        label: fullLabel,
        shortLabel: shortLabel(fullLabel) || String(view.kind ?? 'job'),
        status: derived.status,
        progress: derived.progress ?? null,
        detail: view.detail ?? null,
        outputLimitBytes: view.outputLimitBytes ?? null,
        startedAt: tracker.startedAt,
        finishedAt: view.finishedAt ?? null,
        bytes: derived.bytes,
        rateBps: derived.rateBps,
        peakBps: derived.peakBps,
        series: derived.series,
        idleMs: derived.idleMs,
        elapsedMs: derived.elapsedMs,
        stalled: derived.stalled,
        running: derived.running,
        spillPaths: view.output?.spillPaths ?? [],
      })
    }
    // Running first, oldest first: a hung job must not slide down the list.
    jobs.sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1
      return a.startedAt - b.startedAt
    })

    return {
      now,
      available: this.available,
      reason: this.available ? null : 'the jobs service is not available in this profile',
      pollMs: this.pollMs,
      stallMs: this.stallMs,
      settings: this.readSettings(),
      alerts: this.alerts.map((alert) => ({
        id: alert.id,
        jobId: alert.jobId,
        jobKind: alert.jobKind,
        jobLabel: alert.jobLabel,
        jobLabelFull: alert.jobLabelFull,
        rule: alert.rule,
        at: alert.at,
        evidence: { ...alert.evidence },
        autoKilled: alert.autoKilled,
        killOutcome: alert.killOutcome,
        killReason: alert.killReason,
      })),
      jobs,
    }
  }

  kill(jobId) {
    const registry = this.getRegistry()
    if (!registry || typeof registry.kill !== 'function') {
      return { ok: false, outcome: 'unavailable', reason: 'the jobs service is not available' }
    }
    // Accept both a bare id and the `{ jobId }` wrapper: without generated Typert
    // metadata the gateway's single-parameter binding is not guaranteed to unwrap.
    const raw = jobId && typeof jobId === 'object' ? (jobId.jobId ?? jobId.id) : jobId
    const id = String(raw ?? '')
    if (!id) return { ok: false, outcome: 'invalid', reason: 'missing job id' }
    // A foreign or unknown job throws, so replay the caller that revealed it.
    const tracker = this.trackers.get(id)
    const caller = tracker?.caller ?? tracker?.job?.owner
    try {
      const outcome = registry.kill(id, caller, 'stopped from the Job watch panel')
      return { ok: true, outcome: outcome ?? 'requested', reason: null }
    } catch (error) {
      return { ok: false, outcome: 'failed', reason: String(error?.message ?? error) }
    }
  }
}
