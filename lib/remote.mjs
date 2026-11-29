// Host side: the thin Cordis/Typert shell around JobWatcher.
//
// Client call shape (same as every DSH view):
//   ctx.connection.rpc.call('/api', 'jobWatch/snapshot', { args: {} })
//
// `snapshot` takes no arguments on purpose: filtering and windows stay in the
// client, so the typert gateway never has to validate a structured argument.
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { JobWatcher } from './watcher.js'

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

export class JobWatchRemoteService extends TypertRemoteService {
  static inject = []

  constructor(ctx, config = {}) {
    super(ctx, 'jobWatch')
    this.ctx = ctx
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
      now: Date.now,
    })
    this.watcher.tick()

    ctx.effect(() => {
      const timer = setInterval(() => this.watcher.tick(), this.watcher.pollMs)
      // Never hold the host process open just to sample.
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    })
  }

  /** Everything the panel needs for one render. */
  snapshot() {
    return this.watcher.snapshot()
  }

  /** Kill one job on the user's behalf; the panel is the only caller. */
  kill(jobId) {
    return this.watcher.kill(jobId)
  }
}

for (const method of ['snapshot', 'kill']) markRemoteMethod(JobWatchRemoteService, method)
