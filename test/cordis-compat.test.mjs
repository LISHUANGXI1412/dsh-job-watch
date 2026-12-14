// Regression: the Remote service must activate on the cordis runtime DSH ships.
//
// DSH 0.3.0-rc.1 (DSH NEXT 2.0.27-next) bundles cordis 4.2.0, which dropped the
// old `ctx.root` property in favour of `ctx[Context.root]`. A typert-protocol
// release pinned to 0.2.1-rc.2 calls `ctx.root` from `provideInvocationAccessor`
// while constructing a TypertRemoteService, so the whole `jobWatch` RPC service
// silently failed to register ("cannot get property \"root\" without inject").
//
// This test activates the service through the real cordis 4.2.0 package (a peer
// dependency of the upgraded protocol) so a downgrade of
// `@deepseek-ai/dsh-typert-protocol` fails here instead of in the running app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { JobWatchRemoteService } from '../lib/remote.mjs'

test('JobWatchRemoteService activates on cordis 4.2.0', async () => {
  const ctx = new Context()
  // `await` matters: a failure while the fiber activates rejects here instead of
  // being lost after the plugin call returned.
  await ctx.plugin(JobWatchRemoteService, {})
  const service = ctx.get('jobWatch')
  assert.ok(service, 'ctx.get("jobWatch") should resolve the activated service')
  assert.equal(service.typertRemote.namespace, 'jobWatch')
  assert.deepEqual(
    remoteMethods(service).map((method) => method.exportName ?? method.method),
    ['snapshot', 'kill', 'getSettings', 'setSettings'],
  )
})

test('a constructed service can answer a snapshot without a jobs service', async () => {
  const ctx = new Context()
  await ctx.plugin(JobWatchRemoteService, {})
  const service = ctx.get('jobWatch')
  const snapshot = service.snapshot()
  assert.equal(snapshot.available, false)
  assert.deepEqual(snapshot.jobs, [])
  assert.ok(Array.isArray(snapshot.alerts))
})
