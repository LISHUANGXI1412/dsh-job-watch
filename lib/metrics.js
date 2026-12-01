// Pure sampling/derivation helpers. No Cordis, no I/O, no clock reads by default:
// every entry point takes `now` so the maths stays testable.
//
// Why this exists: a background job is a black box while it runs. DSH already
// exposes each job's cumulative output byte count (`JobView.output.total`), so a
// single difference per tick yields a real rate for ANY command, without parsing
// its output or instrumenting the tool that started it.

export const DEFAULTS = Object.freeze({
  pollMs: 1000,
  stallMs: 30000,
  historySeconds: 120,
  // Rate is averaged over this many ticks; 1 would be too jittery to read.
  rateWindow: 5,
  // Per-second rate points sent to the sparkline.
  seriesLimit: 60,
})

export function clamp(value, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** One tracker per job id. `startedAt` comes from the registry, not from us. */
export function createTracker(job, options = {}) {
  const now = options.now ?? Date.now()
  const pollMs = options.pollMs ?? DEFAULTS.pollMs
  const historySeconds = options.historySeconds ?? DEFAULTS.historySeconds
  return {
    startedAt: Number.isFinite(job?.startedAt) ? job.startedAt : now,
    maxSamples: Math.ceil((historySeconds * 1000) / pollMs) + 2,
    samples: [],
    lastActivityAt: now,
    lastBytes: 0,
    lastStatus: job?.status ?? 'running',
    lastProgress: job?.progress,
    job: job ?? null,
  }
}

/**
 * Append one observation. Activity = bytes grew, status changed, or the progress
 * label changed. Anything else means the job is silent, which is what `idleMs`
 * measures.
 */
export function recordSample(tracker, sample) {
  const now = Number.isFinite(sample?.now) ? sample.now : Date.now()
  const bytes = Math.max(0, Number(sample?.bytes) || 0)
  const status = sample?.status ?? tracker.lastStatus
  const progress = sample?.progress
  const grew = bytes > tracker.lastBytes
  const statusChanged = status !== tracker.lastStatus
  const progressChanged = progress != null && progress !== tracker.lastProgress
  if (grew || statusChanged || progressChanged) tracker.lastActivityAt = now

  tracker.samples.push({ t: now, bytes, status, progress })
  const overflow = tracker.samples.length - tracker.maxSamples
  if (overflow > 0) tracker.samples.splice(0, overflow)

  tracker.lastBytes = bytes
  tracker.lastStatus = status
  tracker.lastProgress = progress
  return tracker
}

/** Bytes/second over the last `window` sampling intervals (both ends inclusive). */
export function windowRate(samples, window = DEFAULTS.rateWindow) {
  if (!Array.isArray(samples) || samples.length < 2) return 0
  const span = Math.max(1, window)
  const last = samples[samples.length - 1]
  const first = samples[Math.max(0, samples.length - 1 - span)]
  const dtSec = (last.t - first.t) / 1000
  if (dtSec <= 0) return 0
  return Math.max(0, (last.bytes - first.bytes) / dtSec)
}

/** Per-second rates between consecutive samples, oldest first. */
export function rateSeries(samples, limit = DEFAULTS.seriesLimit) {
  const out = []
  for (let i = 1; i < samples.length; i += 1) {
    const dtSec = (samples[i].t - samples[i - 1].t) / 1000
    out.push(dtSec > 0 ? Math.max(0, (samples[i].bytes - samples[i - 1].bytes) / dtSec) : 0)
  }
  return out.slice(-limit)
}

/**
 * Rolling peak rate for the low-rate rule.
 *
 * This used to be a lifetime maximum, which turned one early burst into an
 * unreachable reference: a job that settles from 10 MB/s to a healthy 200 KB/s
 * looked like a 98% collapse forever and could never recover its "fast" state.
 * The reference is therefore kept over a bounded window of recent samples, so
 * only a *recent* fast period can make a later slowdown look like a collapse.
 */
export function recordPeakRate(tracker, now, rateBps, windowMs) {
  if (!Array.isArray(tracker.peaks)) tracker.peaks = []
  tracker.peaks.push({ t: now, rate: Math.max(0, Number(rateBps) || 0) })
  const span = Math.max(1000, Number(windowMs) || 0)
  const cutoff = now - span
  while (tracker.peaks.length > 0 && tracker.peaks[0].t < cutoff) tracker.peaks.shift()
  // A long window at a fast poll would still be bounded here.
  if (tracker.peaks.length > 4096) tracker.peaks.splice(0, tracker.peaks.length - 4096)
  return tracker.peaks
}

/** Highest rate observed inside the trailing window; 0 when nothing is left. */
export function peakRate(tracker, now, windowMs) {
  if (!Array.isArray(tracker.peaks) || tracker.peaks.length === 0) return 0
  const cutoff = now - Math.max(1000, Number(windowMs) || 0)
  let peak = 0
  for (const point of tracker.peaks) {
    if (point.t >= cutoff && point.rate > peak) peak = point.rate
  }
  return peak
}

/** Everything the panel draws, derived from one tracker. */
export function derive(tracker, options = {}) {
  const now = options.now ?? Date.now()
  const stallMs = options.stallMs ?? DEFAULTS.stallMs
  const samples = tracker.samples
  const last = samples[samples.length - 1]
  const status = last ? last.status : tracker.lastStatus
  const progress = last ? last.progress : tracker.lastProgress
  const bytes = last ? last.bytes : 0
  const running = status === 'running' || status === 'stopping'
  const endedAt = Number.isFinite(tracker.job?.finishedAt) ? tracker.job.finishedAt : now
  const idleMs = Math.max(0, now - tracker.lastActivityAt)
  const elapsedMs = Math.max(0, (running ? now : endedAt) - tracker.startedAt)
  const series = rateSeries(samples, options.seriesLimit ?? DEFAULTS.seriesLimit)
  const peakBps = series.reduce((peak, value) => (value > peak ? value : peak), 0)

  return {
    bytes,
    status,
    progress,
    rateBps: windowRate(samples, options.rateWindow ?? DEFAULTS.rateWindow),
    peakBps,
    series,
    idleMs,
    running,
    // "Suspected" on purpose: a job that legitimately prints nothing looks the
    // same as a hung one from the outside, and the panel must not pretend to know.
    stalled: running && idleMs >= stallMs,
    elapsedMs,
  }
}

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0)
  if (n < 1024) return `${Math.round(n)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function formatRate(bytesPerSecond) {
  return `${formatBytes(bytesPerSecond)}/s`
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

export function formatIdle(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}
