import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  INITIAL_STATE,
  acceptError,
  acceptResult,
  beginSubmit,
  canSubmit,
  queryUrl,
  readResponse,
  retry,
  setCity,
} from '../src/client/state.js'

const RESULT = {
  city: 'Paris',
  description: 'light rain',
  temperature: 12.3,
  feelsLike: 11,
  humidity: 70,
  windSpeed: 3,
  units: 'metric',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  source: 'live',
}

test('an empty or whitespace-only city cannot submit', () => {
  assert.equal(canSubmit(INITIAL_STATE), false)
  assert.equal(canSubmit(setCity(INITIAL_STATE, '   ')), false)
  assert.equal(canSubmit(setCity(INITIAL_STATE, 'Paris')), true)
  assert.equal(beginSubmit(INITIAL_STATE), INITIAL_STATE)
})

test('starting a request records the query and clears the previous failure', () => {
  const dirty = acceptError(setCity(INITIAL_STATE, ' Lyon '), { code: 'CITY_NOT_FOUND' })
  const next = beginSubmit(dirty)
  assert.equal(next.phase, 'loading')
  assert.equal(next.lastQuery, 'Lyon')
  assert.equal(next.error, null)
  assert.equal(next.city, ' Lyon ')
})

test('a repeated submit while loading changes nothing', () => {
  const loading = beginSubmit(setCity(INITIAL_STATE, 'Paris'))
  assert.equal(loading.phase, 'loading')
  assert.equal(canSubmit(loading), false)
  assert.equal(beginSubmit(loading), loading, 'a second submit must not start another request')
})

test('a failure keeps the entered city so retry needs no retyping', () => {
  const loading = beginSubmit(setCity(INITIAL_STATE, 'Paris'))
  const failed = acceptError(loading, { code: 'UPSTREAM_TIMEOUT' })
  assert.equal(failed.phase, 'error')
  assert.equal(failed.city, 'Paris')
  assert.equal(failed.lastQuery, 'Paris')
  assert.equal(canSubmit(failed), true)

  const again = retry(failed)
  assert.equal(again.phase, 'loading')
  assert.equal(again.lastQuery, 'Paris')
})

test('a result replaces the failure and carries the reading', () => {
  const failed = acceptError(beginSubmit(setCity(INITIAL_STATE, 'Paris')), { code: 'UPSTREAM_ERROR' })
  const done = acceptResult(failed, RESULT)
  assert.equal(done.phase, 'success')
  assert.equal(done.error, null)
  assert.deepEqual(done.result, RESULT)
  assert.equal(done.city, 'Paris')
})

test('a retry with nothing to repeat stays put', () => {
  assert.equal(retry(INITIAL_STATE), INITIAL_STATE)
})

test('the query URL encodes the city', () => {
  assert.equal(queryUrl('New York'), '/test-dsh-program/api/weather?city=New%20York')
})

test('a Host success body is validated into a result', () => {
  const outcome = readResponse({ ok: true, ...RESULT, country: 'FR' })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.result.city, 'Paris')
  assert.equal(outcome.result.country, 'FR')
  assert.equal(outcome.result.source, 'live')

  const cached = readResponse({ ok: true, ...RESULT, source: 'cache' })
  assert.equal(cached.result.source, 'cache')
})

test('a partially missing success body becomes an invalid response', () => {
  for (const broken of [
    { ok: true, city: 'Paris' },
    { ok: true, ...RESULT, temperature: 'warm' },
    { ok: true, ...RESULT, city: '' },
    { ok: true, ...RESULT, description: undefined },
  ]) {
    const outcome = readResponse(broken)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.code, 'INVALID_RESPONSE')
  }
})

test('a Host failure body keeps a known code and falls back for an unknown one', () => {
  const known = readResponse({ ok: false, code: 'MISSING_API_KEY', details: { apiKeyEnv: 'WEATHER_API_KEY' } })
  assert.deepEqual(known, { ok: false, error: { code: 'MISSING_API_KEY', details: { apiKeyEnv: 'WEATHER_API_KEY' } } })

  const unknown = readResponse({ ok: false, code: 'SOMETHING_NEW' })
  assert.equal(unknown.error.code, 'UPSTREAM_ERROR')

  const notAnObject = readResponse('nope')
  assert.equal(notAnObject.error.code, 'INVALID_RESPONSE')
})
