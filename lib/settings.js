// Alert thresholds and their persistence.
//
// The thresholds are user-facing (Settings → Job watch) so they must survive a
// restart, tolerate a hand-edited file, and never hand the panel a value the
// engine cannot honour. Every read therefore goes through `normalizeSettings`,
// which clamps out-of-range numbers and coerces booleans; the *normalized* value
// is what the panel shows back, so a user immediately sees what was accepted.
//
// Writes are atomic (temp file in the same directory + rename) because a crash
// halfway through a truncating write would leave an unparseable settings file.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

/**
 * Default thresholds. Rationale lives in the README ("Alerts and thresholds"):
 * auto-kill is OFF because output bytes are not download bytes, so a silent but
 * healthy transfer looks exactly like a dead one; telling the AI is ON because
 * that costs nothing and the agent can decide for itself.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  // A running job that printed nothing for 10 minutes is "stalled".
  stallAutoKillMs: 600000,
  // Average output below 8 KiB/s for 3 minutes is "low rate".
  minRateBps: 8192,
  // Sustain window shared by the low-rate and slow-ETA rules.
  lowRateMs: 180000,
  // Estimate of "more than 30 minutes left" is "slow ETA".
  maxEtaMs: 1800000,
  // Judge low rate against the job's own history, not an absolute floor: a job
  // that only ever produced 60 B/s is not a network problem.
  relativeOnly: true,
  // Stop the job automatically when a rule fires. Off by default.
  autoKillEnabled: false,
  // Tell the AI on its next step. On by default.
  notifyEnabled: true,
})

/** Inclusive [min, max] bounds per numeric setting; the panel shows the same. */
export const SETTING_RANGES = Object.freeze({
  stallAutoKillMs: [30000, 86400000],
  minRateBps: [0, 1073741824],
  lowRateMs: [10000, 3600000],
  maxEtaMs: [60000, 604800000],
})

/** Every setting, in panel order. */
export const SETTING_KEYS = Object.freeze([
  'stallAutoKillMs',
  'minRateBps',
  'lowRateMs',
  'maxEtaMs',
  'relativeOnly',
  'autoKillEnabled',
  'notifyEnabled',
])

/** Path of the settings file: ~/.dsh/job-watch/settings.json. */
export function defaultSettingsPath() {
  return join(homedir(), '.dsh', 'job-watch', 'settings.json')
}

/**
 * A numeric setting from a hand-edited file or a cleared input box.
 *
 * `Number(null)`, `Number('')`, `Number(false)` and `Number([])` are all `0`,
 * which would be silently clamped to the range minimum — a cleared ETA field
 * would become a 1-minute ceiling and a cleared stall field a 30-second one.
 * Anything that is not a real number (or a non-empty numeric string) therefore
 * falls back to the default instead of pretending to be zero.
 */
function clampNumber(value, min, max, fallback) {
  let n
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value)
  else return fallback
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (value === 1) return true
    if (value === 0) return false
    return fallback
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true' || text === 'on' || text === 'yes' || text === '1') return true
    if (text === 'false' || text === 'off' || text === 'no' || text === '0') return false
  }
  return fallback
}

/**
 * Coerce a raw settings object into the shape the engine and the panel agree on.
 * Never throws: a missing, malformed or hostile value degrades to the default
 * (numbers) or the default boolean, then numeric bounds are applied.
 */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  for (const key of SETTING_KEYS) {
    const fallback = DEFAULT_SETTINGS[key]
    if (typeof fallback === 'boolean') out[key] = normalizeBoolean(source[key], fallback)
    else out[key] = clampNumber(source[key], SETTING_RANGES[key][0], SETTING_RANGES[key][1], fallback)
  }
  return out
}

/** How long a failed read is remembered before the file is tried again. */
const READ_RETRY_MS = 5000

/** The settings file, cached in memory after the first successful read. */
export class SettingsStore {
  constructor(options = {}) {
    this.filePath = options.filePath ?? defaultSettingsPath()
    this.cached = null
    // When the cached value came from a FAILED read, it is retried after a
    // short delay: a user who repairs a broken settings.json must see it take
    // effect without restarting the host, while a poller must not stat the disk
    // on every tick.
    this.cachedErrorAt = 0
    this.readRetryMs = options.readRetryMs ?? READ_RETRY_MS
    this.lastError = null
  }

  /** Current settings; a missing/unreadable/corrupt file yields the defaults. */
  read() {
    if (this.cached && (this.cachedErrorAt === 0 || Date.now() - this.cachedErrorAt < this.readRetryMs)) {
      return { ...this.cached }
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
      this.cached = normalizeSettings(parsed)
      this.cachedErrorAt = 0
      this.lastError = null
      return { ...this.cached }
    } catch (error) {
      // A missing file is the normal first-run state, not a read failure: the
      // defaults are what is in effect, the panel must not show an error banner
      // for it, and the first Save creates the file. Cached briefly so a poller
      // does not stat the disk every tick, and retried so a file that appears
      // later (or via another host) is picked up without a restart.
      if (error?.code === 'ENOENT') {
        this.cached = { ...DEFAULT_SETTINGS }
        this.cachedErrorAt = Date.now()
        this.lastError = null
        return { ...this.cached }
      }
      this.lastError = String(error?.message ?? error)
      this.cached = { ...DEFAULT_SETTINGS }
      this.cachedErrorAt = Date.now()
      return { ...this.cached }
    }
  }

  /**
   * Merge `patch` over the current settings, write atomically, and return the
   * normalized result. A write failure keeps the in-memory value (so the panel
   * still reflects what will be used until the next restart) and reports it.
   */
  write(patch) {
    const base = this.read()
    const incoming = patch && typeof patch === 'object' ? patch : {}
    const merged = { ...base }
    for (const key of SETTING_KEYS) {
      if (Object.prototype.hasOwnProperty.call(incoming, key)) merged[key] = incoming[key]
    }
    const settings = normalizeSettings(merged)
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      // The pid and clock alone collide when two hosts write inside one
      // millisecond; a random suffix keeps the temp names distinct.
      const temp = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
      try {
        writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
        renameSync(temp, this.filePath)
      } catch (error) {
        try {
          rmSync(temp, { force: true })
        } catch {}
        throw error
      }
      this.cached = settings
      this.cachedErrorAt = 0
      this.lastError = null
      return { settings: { ...settings }, saved: true, error: null }
    } catch (error) {
      this.cached = settings
      this.cachedErrorAt = Date.now()
      this.lastError = String(error?.message ?? error)
      return { settings: { ...settings }, saved: false, error: this.lastError }
    }
  }
}
