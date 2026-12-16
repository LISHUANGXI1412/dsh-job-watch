// The job registry only reveals owned jobs to a matching caller, so the watcher
// must ask once per session. These tests pin that contract with a fake registry
// that behaves like `jobs.list(caller?)`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { JobWatcher } from '../lib/watcher.js'

function job(id, overrides = {}) {
  return {
    id,
    kind: 'shell',
    label: id,
    status: 'running',
    startedAt: 0,
    output: { total: 0 },
    ...overrides,
  }
}

function watcher(registry, sessions) {
  return new JobWatcher({
    getRegistry: () => registry,
    getSessions: () => sessions,
    now: () => 0,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
    onlyQuantifiable: false,
  })
}

test('a job owned by a session is discovered by asking that session', () => {
  const asked = []
  const registry = {
    list(caller) {
      asked.push(caller)
      return caller === 'session-1' ? [job('bash-owned')] : []
    },
  }
  const sessions = { list: () => [{ id: 'session-1' }] }
  const w = watcher(registry, sessions)
  w.tick()

  const view = w.snapshot()
  assert.equal(view.available, true)
  assert.deepEqual(view.jobs.map((entry) => entry.id), ['bash-owned'])
  assert.ok(asked.includes('session-1'), 'the session id must be used as the caller')
})

test('unowned and owned jobs merge without duplicates', () => {
  const shared = job('bash-shared')
  const registry = {
    list(caller) {
      if (caller === undefined) return [shared, job('bash-unowned')]
      return [shared]
    },
  }
  const sessions = { list: () => [{ id: 'session-1' }] }
  const w = watcher(registry, sessions)
  w.tick()

  const ids = w.snapshot().jobs.map((entry) => entry.id).sort()
  assert.deepEqual(ids, ['bash-shared', 'bash-unowned'])
})

test('every session in the store is asked, not just the first', () => {
  const registry = {
    list(caller) {
      if (caller === 'session-b') return [job('bash-b')]
      if (caller === 'session-a') return [job('bash-a')]
      return []
    },
  }
  const sessions = { list: () => [{ id: 'session-a' }, { id: 'session-b' }] }
  const w = watcher(registry, sessions)
  w.tick()

  assert.deepEqual(w.snapshot().jobs.map((entry) => entry.id).sort(), ['bash-a', 'bash-b'])
})

test('kill replays the caller that revealed the job', () => {
  const calls = []
  const registry = {
    list(caller) {
      return caller === 'session-9' ? [job('bash-x')] : []
    },
    kill(...args) {
      calls.push(args)
      return 'requested'
    },
  }
  const sessions = { list: () => [{ id: 'session-9' }] }
  const w = watcher(registry, sessions)
  w.tick()

  const result = w.kill('bash-x')
  assert.equal(result.ok, true)
  assert.equal(result.outcome, 'requested')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'bash-x')
  assert.equal(calls[0][1], 'session-9', 'a foreign-job throw is avoided by replaying the caller')
})

test('kill falls back to the job owner when no session was enumerated', () => {
  const calls = []
  const registry = {
    list: () => [job('bash-owned', { owner: 'session-7' })],
    kill(...args) {
      calls.push(args)
      return 'requested'
    },
  }
  const w = watcher(registry, undefined)
  w.tick()

  assert.equal(w.kill('bash-owned').ok, true)
  assert.equal(calls[0][1], 'session-7')
})

test('a missing session store degrades to unowned jobs instead of failing', () => {
  const registry = { list: () => [job('bash-unowned')] }
  const w = watcher(registry, undefined)
  w.tick()

  const view = w.snapshot()
  assert.equal(view.available, true)
  assert.deepEqual(view.jobs.map((entry) => entry.id), ['bash-unowned'])
})

test('a throwing session store does not break sampling', () => {
  const registry = { list: () => [job('bash-unowned')] }
  const w = watcher(registry, {
    list() {
      throw new Error('store offline')
    },
  })
  w.tick()

  assert.deepEqual(w.snapshot().jobs.map((entry) => entry.id), ['bash-unowned'])
})

test('live agents are asked as callers even when the session store knows none', () => {
  // DSH 0.3.0-rc.1: job ownership is the live Agent, and `list(caller)` compares
  // against `owner.id` (the agent id). The agent registry is the direct source.
  const asked = []
  const registry = {
    list(caller) {
      asked.push(caller)
      return caller === 'session-agent' ? [job('bash-agent-owned')] : []
    },
  }
  const w = new JobWatcher({
    getRegistry: () => registry,
    getSessions: () => ({ list: () => [] }),
    getAgents: () => ({ list: () => [{ id: 'session-agent', ctx: {} }] }),
    now: () => 0,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
    onlyQuantifiable: false,
  })
  w.tick()

  assert.deepEqual(w.snapshot().jobs.map((entry) => entry.id), ['bash-agent-owned'])
  assert.ok(asked.includes('session-agent'))
})

test('agent and session callers merge without asking twice', () => {
  const asked = []
  const registry = {
    list(caller) {
      if (caller !== undefined) asked.push(caller)
      return caller === 'session-1' ? [job('bash-owned')] : []
    },
  }
  const w = new JobWatcher({
    getRegistry: () => registry,
    getSessions: () => ({ list: () => [{ id: 'session-1' }, { id: 'session-2' }] }),
    getAgents: () => ({ list: () => [{ id: 'session-1' }, { id: 'session-3' }] }),
    now: () => 0,
    pollMs: 1000,
    stallMs: 30000,
    historySeconds: 10,
    onlyQuantifiable: false,
  })
  w.tick()

  const calls = asked.filter((id) => id !== undefined)
  assert.deepEqual([...new Set(calls)].sort(), ['session-1', 'session-2', 'session-3'])
  assert.equal(calls.length, 3)
})
