// Host side: the thin Cordis/Typert shell around JobWatcher.
//
// Client call shape (same as every DSH view):
//   ctx.connection.rpc.call('/api', 'jobWatch/snapshot', { args: {} })
//
// `snapshot` takes no arguments on purpose: filtering and windows stay in the
// client, so the typert gateway never has to validate a structured argument.
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { JobWatcher } from './watcher.js'
import { createPreStepHandler } from './notify.js'
import { DEFAULT_SETTINGS, SETTING_RANGES, SettingsStore } from './settings.js'

/**
 * `Remote(name)` is normally applied by TypeScript decoration; plain JavaScript
 * has no decorators, so it is applied by hand to a prototype instance.
 */
export function markRemoteMethod(serviceClass, method, exportName = method) {
  const instance = Object.create(serviceClass.prototype)
  const decorate = Remote(exportName)
  decorate(undefined, {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(fn) {
      fn.call(instance)
    },
  })
}

/** Best-effort Host locale read; the client and Host agree on `active`. */
export function detectLanguage(ctx) {
  try {
    const locale = typeof ctx?.get === 'function' ? ctx.get('locale') : undefined
    const snapshot =
      (typeof locale?.getSnapshot === 'function' && locale.getSnapshot()) ||
      (typeof locale?.getLocale === 'function' && locale.getLocale()) ||
      locale
    const active = snapshot?.active ?? snapshot?.id ?? snapshot?.locale
    return String(active ?? 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch {
    return 'en'
  }
}

export class JobWatchRemoteService extends TypertRemoteService {
  static inject = []

  constructor(ctx, config = {}) {
    super(ctx, 'jobWatch')
    this.ctx = ctx
    // Thresholds live in ~/.dsh/job-watch/settings.json; the watcher reads them
    // through this store so a panel edit takes effect on the next tick.
    this.settingsStore = new SettingsStore({ filePath: config.settingsPath })
    this.watcher = new JobWatcher({
      pollMs: config.pollMs,
      stallMs: config.stallMs,
      historySeconds: config.historySeconds,
      // The job registry is a host service; absence is normal in minimal profiles.
      getRegistry: () => {
        try {
          return ctx.get('jobs')
        } catch {
          return undefined
        }
      },
      // `jobs.list()` without a caller only returns unowned jobs, so the watcher
      // needs the session store to discover the jobs a session actually owns.
      getSessions: () => {
        try {
          return ctx.get('sessions')
        } catch {
          return undefined
        }
      },
      getSettings: () => this.settingsStore.read(),
      now: Date.now,
    })
    this.watcher.tick()

    ctx.effect(() => {
      const timer = setInterval(() => this.watcher.tick(), this.watcher.pollMs)
      // Never hold the host process open just to sample.
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    })

    // The alert delivery hook. It is registered defensively: a profile without
    // `agent/pre-step` simply never learns about alerts in-band, and the panel
    // stays the source of truth (documented in the README).
    if (typeof ctx.on === 'function') {
      ctx.effect(() => {
        const handler = createPreStepHandler({
          getWatcher: () => this.watcher,
          getLang: () => detectLanguage(this.ctx),
        })
        const dispose = ctx.on('agent/pre-step', handler)
        return () => {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {}
        }
      })
    }
  }

  /** Everything the panel needs for one render. */
  snapshot() {
    return this.watcher.snapshot()
  }

  /** Kill one job on the user's behalf; the panel is the only caller. */
  kill(jobId) {
    return this.watcher.kill(jobId)
  }

  /** Current thresholds + the defaults/ranges the settings page renders. */
  getSettings() {
    return {
      settings: this.watcher.readSettings(),
      defaults: { ...DEFAULT_SETTINGS },
      ranges: { ...SETTING_RANGES },
      path: this.settingsStore.filePath,
      error: this.settingsStore.lastError,
    }
  }

  /**
   * Persist a partial settings update. The gateway's single-parameter binding may
   * wrap the argument as `{ patch }`, so both shapes are accepted; the reply
   * always carries the *normalized* values (clamped out-of-range input included).
   */
  setSettings(payload) {
    const raw =
      payload && typeof payload === 'object' && payload.patch && typeof payload.patch === 'object'
        ? payload.patch
        : payload && typeof payload === 'object' && payload.settings && typeof payload.settings === 'object'
          ? payload.settings
          : payload
    // Only the keys present in the patch are touched; the store merges them over
    // the current settings and returns the normalized result.
    return this.settingsStore.write(raw ?? {})
  }
}

for (const method of ['snapshot', 'kill', 'getSettings', 'setSettings']) {
  markRemoteMethod(JobWatchRemoteService, method)
}
