// The watcher holds no Cordis, timer or I/O knowledge: it is handed a registry
// accessor and a clock, so the whole sampling policy is testable in CI without
// the Harness runtime installed.
import { DEFAULTS, clamp, createTracker, derive, peakRate, recordPeakRate, recordSample } from './metrics.js'
import { describeAlert, evaluateAlerts, parseProgress, peakWindowMs } from './alerts.js'
import { DEFAULT_SETTINGS, normalizeSettings } from './settings.js'
import { shortLabel } from './labels.js'

// A finished job stays listed for this long so the panel can show the outcome
// instead of dropping the row the instant it completes.
const FINISHED_RETENTION_MS = 120000

// Alerts are a recent-history feed for the panel, not a log file: keep the list
// bounded so a long session cannot grow the snapshot without limit.
const MAX_ALERTS = 25

// How many ticks one alert may keep retrying a failed auto-stop before giving up.
const MAX_KILL_ATTEMPTS = 30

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
    // DSH 0.3.0-rc.1: a job's owner is the live Agent and `list(caller)` compares
    // against `owner.id` (the agent id, i.e. the session id). The live agent
    // registry is therefore the most direct caller directory; the session store
    // stays as a second source so a profile without the agent service still works.
    this.getAgents = options.getAgents ?? (() => undefined)
    // Alert thresholds come from the persisted settings store when present; the
    // built-in defaults keep the watcher usable on its own in tests.
    this.getSettings = options.getSettings ?? (() => DEFAULT_SETTINGS)
    // By default only jobs whose progress label yields a real fraction (e.g.
    // "12/900", "45%", "3/8 pages") are tracked and shown. Jobs that cannot
    // report a quantifiable progress bar (plain shell loops, silent downloads)
    // produced rows that were almost always "no output" and drowned the useful
    // ones; the panel reports how many were hidden instead of pretending they
    // do not exist. Set `onlyQuantifiable: false` to restore the old behaviour.
    this.onlyQuantifiable = options.onlyQuantifiable !== false
    this.hiddenCount = 0
    this.now = options.now ?? Date.now
    this.trackers = new Map()
    this.alerts = []
    this.alertSerial = 0
    this.available = false
    // `lastError` describes a failed listing/sampling pass; `lastRuleError` a
    // rule that threw. Kept apart so a recovered listing cannot hide a rule bug.
    this.lastError = null
    this.lastRuleError = null
    // `null` (not 0) marks "never ticked": a clock that legitimately starts at
    // zero must not be mistaken for a stale sentinel.
    this.lastTickAt = null
  }

  /**
   * A tick interval longer than this means the host was not scheduling at all
   * (sleep/resume, suspended VM), not that the jobs were silent for that long.
   */
  gapMs() {
    // A minute, not a few polls: a briefly blocked event loop is a hiccup, not
    // a suspension, and must still count as silence. Sleep/resume gap by hours.
    return Math.max(60000, this.pollMs * 30)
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
    const previousTickAt = this.lastTickAt
    this.lastTickAt = now
    if (!registry || typeof registry.list !== 'function') {
      this.available = false
      return
    }
    this.available = true

    // The host was not scheduling between ticks (sleep/resume, a suspended VM,
    // an NTP correction). Nothing was observable during that gap, so the gap
    // must not be read as silence: otherwise every running job looks stalled in
    // the same tick, and an enabled auto-stop would kill all of them at once.
    const resumedFromGap = previousTickAt !== null && now - previousTickAt > this.gapMs()

    let listOk = true
    let jobs = []
    try {
      jobs = registry.list() ?? []
    } catch (error) {
      // Remember it, but keep sampling what we can and never prune on it.
      listOk = false
      this.lastError = String(error?.message ?? error)
      jobs = []
    }
    if (listOk) this.lastError = null
    this.hiddenCount = 0

    const seen = new Set()
    const hidden = new Set()
    const admit = (job) => {
      if (!this.onlyQuantifiable) return true
      // A job already being watched keeps its row even if its label later
      // becomes unparseable; only new jobs are filtered.
      if (this.trackers.has(job.id)) return true
      if (parseProgress(job.progress)) return true
      hidden.add(job.id)
      return false
    }
    for (const job of jobs) {
      if (!job || !job.id) continue
      if (!admit(job)) continue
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
        listOk = false
        continue
      }
      for (const job of owned) {
        if (!job || !job.id || seen.has(job.id)) continue
        if (!admit(job)) continue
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

    this.hiddenCount = hidden.size

    // Rebase "last activity" only for jobs that are still present after the
    // gap: they were alive when the host stopped scheduling, so the gap is not
    // evidence of silence. A job that vanished during the gap keeps its old
    // timestamp and still ages out of the list normally.
    if (resumedFromGap) {
      for (const id of seen) {
        const tracker = this.trackers.get(id)
        if (tracker) tracker.lastActivityAt = now
      }
    }

    // Rates still span the gap, so no rule has honest evidence this tick; the
    // retention bookkeeping below still runs.
    if (!resumedFromGap) this.evaluateAlerts(now)

    // Never age a job out on the strength of a listing that failed: an empty
    // `seen` would look like "everything disappeared" and delete the rows the
    // panel exists to show.
    if (!listOk) return

    for (const [id, tracker] of this.trackers) {
      if (seen.has(id)) continue
      const reference = tracker.job?.finishedAt ?? tracker.lastActivityAt
      if (now - reference > FINISHED_RETENTION_MS) this.trackers.delete(id)
    }
  }

  /**
   * One pass of the alert rules over every tracked job. A rule fires once per
   * sustained episode (`evaluateAlerts` keeps that promise and re-arms after
   * recovery); this method records the alert and, when auto-stop is enabled,
   * asks the registry to stop the job.
   */
  evaluateAlerts(now) {
    const settings = this.readSettings()
    const peakWindow = peakWindowMs(settings)
    for (const tracker of this.trackers.values()) {
      if (!tracker.job) continue
      let fired = []
      try {
        const view = derive(tracker, { now, stallMs: this.stallMs })
        // The "was this job fast?" reference is a rolling peak, not a lifetime
        // maximum: a single early burst must not make every later slowdown look
        // like a collapse. See `recordPeakRate` in metrics.js.
        recordPeakRate(tracker, now, view.rateBps, peakWindow)
        const peakBps = peakRate(tracker, now, peakWindow)
        fired = evaluateAlerts(tracker, { now, settings, view, peakBps })
      } catch (error) {
        // A rule must never take the sampler down with it.
        this.lastRuleError = String(error?.message ?? error)
        continue
      }
      for (const alert of fired) {
        alert.id = `alert_${++this.alertSerial}`
        // Recorded before the stop attempt so the feed shows it even if the
        // registry then throws.
        this.alerts.unshift(alert)
        // A new episode gets a fresh retry budget.
        tracker.killAttempts = 0
        if (settings.autoKillEnabled) this.killForAlert(tracker, alert)
      }
      if (settings.autoKillEnabled) {
        // A stop request that failed earlier is retried while the job lives: a
        // transient registry error must not silently cancel the intent.
        const status = tracker.job?.status
        if (status !== 'running' && status !== 'stopping') tracker.pendingKill = null
        else if (tracker.pendingKill) this.killForAlert(tracker, tracker.pendingKill)
      } else {
        tracker.pendingKill = null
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
      tracker.pendingKill = alert
      return
    }
    const caller = tracker.caller ?? tracker.job?.owner
    const reason = `auto-stopped by dsh-job-watch: rule=${alert.rule} ${describeAlert(alert)}`
    const attempts = (tracker.killAttempts ?? 0) + 1
    tracker.killAttempts = attempts
    try {
      const outcome = registry.kill(alert.jobId, caller, reason)
      alert.autoKilled = true
      alert.killOutcome = outcome ?? 'requested'
      alert.killReason = null
      tracker.pendingKill = null
      if (state) state.killRequested = true
    } catch (error) {
      alert.killReason = String(error?.message ?? error)
      // Retried by later ticks while the job is still alive, but a permanently
      // failing call must not hammer the registry forever.
      const giveUp = attempts >= MAX_KILL_ATTEMPTS
      tracker.pendingKill = giveUp ? null : alert
      if (giveUp) alert.killReason += ` (gave up after ${attempts} attempts)`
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

  /**
   * Caller ids to ask the registry about. Prefers the live agent registry (a
   * job's owner is the Agent and `owner.id` is its session id), and merges the
   * session store so a profile without the agent service still discovers jobs.
   * Empty when neither source is available.
   */
  sessionCallers() {
    const ids = []
    const seen = new Set()
    const add = (value) => {
      if (value === undefined || value === null) return
      const id = String(value)
      if (!id || seen.has(id)) return
      seen.add(id)
      ids.push(id)
    }

    const collect = (getSource, pick) => {
      let source
      try {
        source = getSource()
      } catch {
        return
      }
      if (!source || typeof source.list !== 'function') return
      let entries
      try {
        entries = source.list() ?? []
      } catch {
        return
      }
      if (!Array.isArray(entries) && typeof entries[Symbol.iterator] !== 'function') return
      for (const entry of entries) {
        add(pick(entry))
        // A huge persisted backlog must not turn one poll into hundreds of queries.
        if (ids.length >= 200) return
      }
    }

    collect(this.getAgents, (agent) => agent && (agent.id ?? agent.session?.id))
    if (ids.length < 200) collect(this.getSessions, (session) => session && (session.id ?? session.sessionId))
    return ids
  }

  snapshot() {
    const now = this.now()
    if (this.lastTickAt === null || now - this.lastTickAt > this.pollMs * 3) this.tick()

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
      // The last listing/sampling failure, so the panel can say "the job service
      // is failing" instead of showing an empty list as if nothing were running.
      lastError: this.lastError,
      lastRuleError: this.lastRuleError,
      // How many jobs are deliberately not listed because their progress label
      // cannot be parsed into a fraction (only when onlyQuantifiable is on).
      hiddenCount: this.hiddenCount,
      onlyQuantifiable: this.onlyQuantifiable,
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
