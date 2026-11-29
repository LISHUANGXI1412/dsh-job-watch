// dsh-job-watch — see whether a background job is moving or hung.
//
// The panel is mounted by package.json `dsh.client`; this Host half only owns the
// sampler and the `jobWatch` RPC namespace. Registration is lazy and failure is
// contained: a profile without the typert protocol still loads this plugin, it
// just has no view.
//
// Note: `lib/remote.mjs` imports `@deepseek-ai/dsh-typert-protocol`, which must be
// installed next to this package (the Host resolves it from the package real
// path, not from the profile). `npm install --no-save` in the package directory
// is enough when installing from a local checkout.
export const name = 'dsh-job-watch'
export const inject = []

export function apply(ctx, config = {}) {
  const settings = {
    pollMs: config.pollMs,
    stallMs: config.stallMs,
    historySeconds: config.historySeconds,
    // Optional override for the alert-thresholds file; the Host half falls back
    // to ~/.dsh/job-watch/settings.json.
    settingsPath: config.settingsPath,
  }

  if (typeof ctx.plugin !== 'function') {
    console.error('[dsh-job-watch] ctx.plugin is unavailable; the view is disabled')
    return
  }

  import('./lib/remote.mjs')
    .then((module) => {
      ctx.plugin(module.JobWatchRemoteService, settings)
    })
    .catch((error) => {
      console.error('[dsh-job-watch] remote service failed to register:', error)
    })
}
