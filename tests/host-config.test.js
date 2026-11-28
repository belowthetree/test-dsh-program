import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Config, DEFAULT_ENDPOINT, DEFAULTS, resolveApiKey } from '../src/host/config.js'

/**
 * Built DSH settings module exposing the real `redactSecrets` implementation.
 *
 * The cross-check runs only when `DSH_SETTINGS_BUNDLE` names one, so this package
 * carries no assumption about a checkout path. A named bundle that fails to load is
 * an error, never a silent skip: the caller asked for the real verification.
 */
const SETTINGS_BUNDLE = process.env.DSH_SETTINGS_BUNDLE
let redactSecrets
let settingsLoadError
if (SETTINGS_BUNDLE !== undefined && SETTINGS_BUNDLE.trim().length > 0) {
  try {
    ({ redactSecrets } = await import(pathToFileURL(SETTINGS_BUNDLE.trim()).href))
  } catch (error) {
    settingsLoadError = error
  }
}

const REDACTION_SKIP = SETTINGS_BUNDLE === undefined || SETTINGS_BUNDLE.trim().length === 0
  ? 'set DSH_SETTINGS_BUNDLE to a built DSH settings package to run the real redaction cross-check'
  : false

test('a bare row activates with the documented defaults', () => {
  const result = Config['~standard'].validate(undefined)
  assert.equal(result.issues, undefined)
  assert.deepEqual({ ...result.value }, { ...DEFAULTS })
  assert.equal(result.value.endpoint, DEFAULT_ENDPOINT)
  assert.equal(result.value.apiKey, '')
  assert.equal(result.value.units, 'metric')
  assert.equal(result.value.allowRemote, false)
})

test('supplied fields override the defaults', () => {
  const accepted = Config['~standard'].validate({ units: 'imperial', timeoutMs: 1500 })
  assert.equal(accepted.issues, undefined)
  assert.equal(accepted.value.units, 'imperial')
  assert.equal(accepted.value.timeoutMs, 1500)
  assert.equal(accepted.value.cacheMs, DEFAULTS.cacheMs)
})

test('invalid field values are rejected with their field path', () => {
  const cases = [
    [{ units: 'kelvin' }, 'units'],
    [{ allowRemote: 'yes' }, 'allowRemote'],
    [{ timeoutMs: 0 }, 'timeoutMs'],
    [{ timeoutMs: 1.5 }, 'timeoutMs'],
    [{ cacheMs: -1 }, 'cacheMs'],
    [{ cacheMs: 600_001 }, 'cacheMs'],
    [{ apiKeyEnv: '' }, 'apiKeyEnv'],
    [{ endpoint: '' }, 'endpoint'],
    [{ lang: '' }, 'lang'],
  ]
  for (const [config, field] of cases) {
    const result = Config['~standard'].validate(config)
    assert.notEqual(result.issues, undefined, `${field} should be rejected`)
    assert.equal(result.issues[0].path[0], field)
    assert.equal(result.value, undefined)
  }
})

test('the key is a secret field and no field is synced to the browser', () => {
  // These two facts are the whole contract the settings redaction and the Client
  // config projection read: `meta.role === 'secret'` on the field, and no
  // `meta.volatile` anywhere (the projection syncs volatile fields only).
  assert.equal(Config.dict.apiKey.meta.role, 'secret')
  assert.equal(Config.dict.apiKey.meta.volatile, undefined)
  for (const [name, node] of Object.entries(Config.dict)) {
    assert.equal(node.meta.volatile, undefined, `${name} must not be volatile`)
  }
  // The projected JSON Schema carries the same marker.
  assert.equal(JSON.stringify(Config.toJSON()).includes('"role":"secret"'), true)
})

test('settings redaction removes the configured key', { skip: REDACTION_SKIP }, () => {
  // A named bundle that cannot be loaded fails here instead of skipping.
  if (settingsLoadError !== undefined) {
    throw new Error(`DSH_SETTINGS_BUNDLE could not be loaded: ${settingsLoadError.message}`)
  }
  assert.equal(typeof redactSecrets, 'function', 'the settings bundle must export redactSecrets')
  const secret = 'sk-live-do-not-echo'
  const outcome = redactSecrets(Config, { ...DEFAULTS, apiKey: secret, units: 'imperial' })
  assert.equal('apiKey' in outcome.value, false, 'the redacted value must not carry the key')
  assert.deepEqual(outcome.secrets, [{ path: ['apiKey'], set: true }])
  assert.equal(outcome.value.units, 'imperial', 'redaction keeps ordinary fields')
  assert.equal(JSON.stringify(outcome).includes(secret), false)
})

test('the key comes from the row config first and the environment second', () => {
  const env = { WEATHER_API_KEY: 'from-env' }
  assert.equal(resolveApiKey({ ...DEFAULTS, apiKey: ' inline ' }, env), 'inline')
  assert.equal(resolveApiKey({ ...DEFAULTS }, env), 'from-env')
  assert.equal(resolveApiKey({ ...DEFAULTS }, {}), undefined)
  assert.equal(resolveApiKey({ ...DEFAULTS, apiKey: '   ' }, { WEATHER_API_KEY: '  ' }), undefined)
  assert.equal(resolveApiKey({ ...DEFAULTS, apiKeyEnv: 'OTHER_KEY' }, { OTHER_KEY: 'other' }), 'other')
})
