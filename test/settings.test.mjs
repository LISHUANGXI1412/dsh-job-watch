// Settings: defaults, clamping, and atomic persistence.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DEFAULT_SETTINGS,
  SETTING_RANGES,
  SettingsStore,
  normalizeSettings,
  defaultSettingsPath,
} from '../lib/settings.js'

const dirs = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'job-watch-settings-'))
  dirs.push(dir)
  return dir
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

test('a missing or corrupt settings file falls back to the defaults', () => {
  const dir = tempDir()
  const store = new SettingsStore({ filePath: join(dir, 'missing.json') })
  assert.deepEqual(store.read(), { ...DEFAULT_SETTINGS })

  const corrupt = join(dir, 'broken.json')
  writeFileSync(corrupt, '{ this is not json', 'utf8')
  const broken = new SettingsStore({ filePath: corrupt })
  assert.deepEqual(broken.read(), { ...DEFAULT_SETTINGS })
  assert.ok(broken.lastError, 'the parse failure is reported, not swallowed silently')
})

test('a missing settings file is a normal first run, not a read error', () => {
  const dir = tempDir()
  const filePath = join(dir, 'nested', 'settings.json')
  const store = new SettingsStore({ filePath })
  assert.deepEqual(store.read(), { ...DEFAULT_SETTINGS })
  assert.equal(store.lastError, null, 'ENOENT must not surface as an error banner')
  // The first Save creates the directory and the file.
  const result = store.write({ stallAutoKillMs: 900000 })
  assert.equal(result.saved, true)
  assert.equal(store.lastError, null)
  assert.ok(existsSync(filePath))
  assert.equal(JSON.parse(readFileSync(filePath, 'utf8')).stallAutoKillMs, 900000)
})

test('out-of-range and malformed values are clamped', () => {
  const settings = normalizeSettings({
    stallAutoKillMs: 1,
    minRateBps: -5,
    lowRateMs: 99_999_999,
    maxEtaMs: 'nonsense',
    autoKillEnabled: 'yes',
    notifyEnabled: 'off',
  })
  assert.equal(settings.stallAutoKillMs, SETTING_RANGES.stallAutoKillMs[0])
  assert.equal(settings.minRateBps, SETTING_RANGES.minRateBps[0])
  assert.equal(settings.lowRateMs, SETTING_RANGES.lowRateMs[1])
  assert.equal(settings.maxEtaMs, DEFAULT_SETTINGS.maxEtaMs)
  assert.equal(settings.autoKillEnabled, true)
  assert.equal(settings.notifyEnabled, false)
})

test('garbage input never throws and always yields a complete object', () => {
  for (const raw of [null, undefined, 'x', 42, [], { autoKillEnabled: {} }]) {
    const settings = normalizeSettings(raw)
    assert.deepEqual(Object.keys(settings).sort(), Object.keys(DEFAULT_SETTINGS).sort())
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      assert.equal(typeof settings[key], typeof DEFAULT_SETTINGS[key], key)
    }
  }
})

test('settings persist and reload from disk', () => {
  const dir = tempDir()
  const filePath = join(dir, 'nested', 'settings.json')
  const store = new SettingsStore({ filePath })
  const written = store.write({ stallAutoKillMs: 900000, autoKillEnabled: true })
  assert.equal(written.saved, true)
  assert.equal(written.settings.stallAutoKillMs, 900000)
  assert.equal(written.settings.autoKillEnabled, true)
  assert.ok(existsSync(filePath))

  // A fresh store (a process restart) reads the same numbers.
  const reloaded = new SettingsStore({ filePath }).read()
  assert.equal(reloaded.stallAutoKillMs, 900000)
  assert.equal(reloaded.autoKillEnabled, true)
  assert.equal(reloaded.notifyEnabled, true, 'untouched keys keep their value')
  const onDisk = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(onDisk.stallAutoKillMs, 900000)
})

test('a partial patch preserves the other thresholds', () => {
  const dir = tempDir()
  const store = new SettingsStore({ filePath: join(dir, 'settings.json') })
  store.write({ minRateBps: 2048 })
  const result = store.write({ lowRateMs: 60000 })
  assert.equal(result.settings.minRateBps, 2048)
  assert.equal(result.settings.lowRateMs, 60000)
  assert.equal(result.settings.stallAutoKillMs, DEFAULT_SETTINGS.stallAutoKillMs)
})

test('writing clamps and returns the normalized values', () => {
  const dir = tempDir()
  const store = new SettingsStore({ filePath: join(dir, 'settings.json') })
  const result = store.write({ stallAutoKillMs: 10, maxEtaMs: 1 })
  assert.equal(result.settings.stallAutoKillMs, SETTING_RANGES.stallAutoKillMs[0])
  assert.equal(result.settings.maxEtaMs, SETTING_RANGES.maxEtaMs[0])
  assert.equal(result.saved, true)
})

test('writes are atomic: no temporary file is left behind', () => {
  const dir = tempDir()
  const store = new SettingsStore({ filePath: join(dir, 'settings.json') })
  store.write({ minRateBps: 4096 })
  store.write({ minRateBps: 8192 })
  assert.deepEqual(readdirSync(dir), ['settings.json'])
})

test('an unwritable path reports the failure but keeps the value in memory', () => {
  const dir = tempDir()
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'not a directory', 'utf8')
  const store = new SettingsStore({ filePath: join(blocker, 'settings.json') })
  const result = store.write({ minRateBps: 1234 })
  assert.equal(result.saved, false)
  assert.ok(result.error)
  assert.equal(result.settings.minRateBps, 1234)
  assert.equal(store.read().minRateBps, 1234)
})

test('the default path is the documented one', () => {
  assert.match(defaultSettingsPath(), /\.dsh[\\/]job-watch[\\/]settings\.json$/)
})
