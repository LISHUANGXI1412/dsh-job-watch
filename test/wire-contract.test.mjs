// Wire-contract guard for the jobWatch RPC namespace.
//
// These plain-JavaScript methods carry no generated Typert metadata, so the
// gateway builds their descriptor from the function source and uses each
// parameter NAME as the wire field; `assertExactArguments` then rejects any
// args object whose keys differ, with `gateway/arguments-invalid`. A mismatch
// therefore fails at call time and looks like a broken panel, not a typo — one
// shipped that way once (`setSettings(payload)` vs `{ patch }`). These tests pin
// the client's argument fields to the host signature so the halves cannot drift.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const remoteSource = readFileSync(join(root, 'lib', 'remote.mjs'), 'utf8')
const panelSource = readFileSync(join(root, 'client', 'panel.js'), 'utf8')

/** Parameter names of a Host method, i.e. the wire fields the gateway expects. */
function hostParams(method) {
  const pattern = new RegExp(`^  ${method}\\(([^)]*)\\) \\{$`, 'm')
  const match = remoteSource.match(pattern)
  assert.ok(match, `${method}() must be declared at method indentation in lib/remote.mjs`)
  const body = match[1].trim()
  return body === '' ? [] : body.split(',').map((part) => part.trim())
}

/** Argument field names the panel sends for one method. */
function clientFields(method) {
  const pattern = new RegExp(`call\\('${method}', \\{([^}]*)\\}`)
  const match = panelSource.match(pattern)
  assert.ok(match, `client/panel.js must call '${method}' with an explicit args object`)
  const body = match[1].trim()
  if (body === '') return []
  return body
    .split(',')
    .map((part) => part.trim().split(':')[0].trim())
    .filter(Boolean)
}

const METHODS = ['snapshot', 'kill', 'getSettings', 'setSettings']

for (const method of METHODS) {
  test(`${method}: panel argument fields equal the host wire fields`, () => {
    assert.deepEqual(clientFields(method).sort(), hostParams(method).sort())
  })
}

test('setSettings still takes the patch under the name the panel sends', () => {
  assert.deepEqual(hostParams('setSettings'), ['patch'])
})

test('every remote method is registered with markRemoteMethod', () => {
  const registered = remoteSource.match(/for \(const method of \[([^\]]*)\]\)/)
  assert.ok(registered, 'the registration loop must stay in lib/remote.mjs')
  const names = registered[1]
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
  assert.deepEqual(names.sort(), [...METHODS].sort())
})
