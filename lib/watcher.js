// The watcher holds no Cordis, timer or I/O knowledge: it is handed a registry
// accessor and a clock, so the whole sampling policy is testable in CI without
// the Harness runtime installed.
import { DEFAULTS, clamp, createTracker, derive, recordSample } from './metrics.js'

// A finished job stays listed for this long so the panel can show the outcome
// instead of dropping the row the instant it completes.
const FINISHED_RETENTION_MS = 120000

export class JobWatcher {
  constructor(options = {}) {
    this.pollMs = clamp(options.pollMs ?? DEFAULTS.pollMs, 250, 10000)
    this.stallMs = clamp(options.stallMs ?? DEFAULTS.stallMs, 3000, 600000)
    this.historySeconds = clamp(options.historySeconds ?? DEFAULTS.historySeconds, 30, 600)
    this.getRegistry = options.getRegistry ?? (() => undefined)
    this.now = options.now ?? Date.now
    this.trackers = new Map()
    this.available = false
    this.lastError = null
    this.lastTickAt = 0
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
      recordSample(tracker, {
        now,
        bytes: job.output?.total ?? 0,
        status: job.status,
        progress: job.progress,
      })
    }

    for (const [id, tracker] of this.trackers) {
      if (seen.has(id)) continue
      const reference = tracker.job?.finishedAt ?? tracker.lastActivityAt
      if (now - reference > FINISHED_RETENTION_MS) this.trackers.delete(id)
    }
  }

  snapshot() {
    const now = this.now()
    if (this.lastTickAt === 0 || now - this.lastTickAt > this.pollMs * 3) this.tick()

    const jobs = []
    for (const tracker of this.trackers.values()) {
      const view = tracker.job ?? {}
      const derived = derive(tracker, { now, stallMs: this.stallMs })
      jobs.push({
        id: String(view.id ?? ''),
        kind: String(view.kind ?? ''),
        label: String(view.label ?? view.kind ?? 'job'),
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
    try {
      const outcome = registry.kill(id, undefined, 'stopped from the Job watch panel')
      return { ok: true, outcome: outcome ?? 'requested', reason: null }
    } catch (error) {
      return { ok: false, outcome: 'failed', reason: String(error?.message ?? error) }
    }
  }
}
