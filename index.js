// dsh-job-watch — see whether a background job is moving or hung.
//
// The panel is mounted by package.json `dsh.client`; this Host half only owns the
// sampler and the `jobWatch` RPC namespace. Registration is lazy and failure is
// contained: a profile without the typert protocol still loads this plugin, it
// just has no view.
//
// Note: `lib/remote.mjs` imports `@deepseek-ai/dsh-typert-protocol`, which must be
// installed next to this package (the Host resolves it from the package real
// path, not from the profile). `npm install --ignore-scripts` in the package
// directory is enough when installing from a local checkout; it also installs
// the protocol's peer dependencies (cordis 4.2.0, dsh-error 0.3.0-rc.1).
export const name = 'dsh-job-watch'
export const inject = []

export async function apply(ctx, config = {}) {
  const settings = {
    pollMs: config.pollMs,
    stallMs: config.stallMs,
    historySeconds: config.historySeconds,
    // default true: only list jobs whose progress label can be parsed into a
    // fraction ("12/900", "45%", "3/8 pages"); jobs without one are counted as
    // hidden instead of flooding the panel with "no output" rows.
    onlyQuantifiable: config.onlyQuantifiable,
    // Optional override for the alert-thresholds file; the Host half falls back
    // to ~/.dsh/job-watch/settings.json.
    settingsPath: config.settingsPath,
  }

  if (typeof ctx.plugin !== 'function') {
    console.error('[dsh-job-watch] ctx.plugin is unavailable; the view is disabled')
    return
  }

  try {
    const module = await import('./lib/remote.mjs')
    // `await` matters: a service that fails while its fiber activates (e.g. an
    // old typert-protocol on the new cordis) rejects here and is reported,
    // instead of being logged as a successful registration.
    await ctx.plugin(module.JobWatchRemoteService, settings)
    console.log('[dsh-job-watch] RPC service registered (jobWatch)')
  } catch (error) {
    console.error('[dsh-job-watch] remote service failed to register:', error)
  }
}
