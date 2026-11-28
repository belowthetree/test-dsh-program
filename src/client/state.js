/**
 * Client state machine for the weather mini program.
 *
 * Every transition is pure and returns the previous state object when it rejects,
 * which is how a repeated submit stays a no-op while a request is in flight and
 * how the entered city survives a failure.
 * @module test-dsh-program/client/state
 */

/** Business id shared by the launcher row and the content entry. */
export const BUSINESS_ID = 'test-dsh-program'

/** Same-origin route the Host half answers. */
export const ROUTE = '/test-dsh-program/api/weather'

/** State before the first request. */
export const INITIAL_STATE = { city: '', phase: 'idle', result: null, error: null, lastQuery: '' }

/**
 * Report whether the form can start a request now.
 * @param state - the current state.
 * @returns whether the input holds a city and no request is in flight.
 */
export function canSubmit(state) {
  return state.phase !== 'loading' && state.city.trim().length > 0
}

/**
 * Record the typed city without starting a request.
 * @param state - the current state.
 * @param city - the raw input value.
 * @returns the next state.
 */
export function setCity(state, city) {
  return { ...state, city }
}

/**
 * Start a request, keeping the entered city.
 * @param state - the current state.
 * @returns the loading state, or the same state when the input is empty or a request is running.
 */
export function beginSubmit(state) {
  if (!canSubmit(state)) return state
  return { ...state, phase: 'loading', error: null, lastQuery: state.city.trim() }
}

/**
 * Publish a successful result.
 * @param state - the current state.
 * @param result - the validated Host result.
 * @returns the success state.
 */
export function acceptResult(state, result) {
  return { ...state, phase: 'success', result, error: null }
}

/**
 * Publish a failure, keeping the entered city and any previous result.
 * @param state - the current state.
 * @param error - the classified failure `{ code, details? }`.
 * @returns the error state.
 */
export function acceptError(state, error) {
  return { ...state, phase: 'error', error }
}

/**
 * Start a request for the city that last ran.
 * @param state - the current state, which may hold an error.
 * @returns the loading state, or the same state when there is no city to repeat.
 */
export function retry(state) {
  const last = state.lastQuery.length > 0 ? state.lastQuery : state.city
  if (last.trim().length === 0) return state
  return beginSubmit({ ...state, city: last })
}

const ERROR_CODES = new Set([
  'CITY_NOT_FOUND',
  'FORBIDDEN',
  'INVALID_API_KEY',
  'INVALID_CITY',
  'INVALID_RESPONSE',
  'METHOD_NOT_ALLOWED',
  'MISSING_API_KEY',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_UNAVAILABLE',
])

/**
 * Read one finite number from a Host result.
 * @param row - the Host result object.
 * @param key - the field name.
 * @returns the finite value, or `undefined` when the field is unusable.
 */
function finiteNumber(row, key) {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Validate a Host body into a normalized outcome.
 *
 * A body this plugin cannot interpret becomes an `INVALID_RESPONSE` failure rather
 * than a thrown error, so the component always has a state to render.
 * @param payload - the parsed JSON body.
 * @returns `{ ok: true, result }` or `{ ok: false, error }`.
 */
export function readResponse(payload) {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, error: { code: 'INVALID_RESPONSE' } }
  }
  if (payload.ok === false) {
    const code = typeof payload.code === 'string' && ERROR_CODES.has(payload.code) ? payload.code : 'UPSTREAM_ERROR'
    const details = typeof payload.details === 'object' && payload.details !== null ? payload.details : undefined
    return { ok: false, error: { code, ...(details === undefined ? {} : { details }) } }
  }
  const temperature = finiteNumber(payload, 'temperature')
  const feelsLike = finiteNumber(payload, 'feelsLike')
  const humidity = finiteNumber(payload, 'humidity')
  const windSpeed = finiteNumber(payload, 'windSpeed')
  if (
    payload.ok !== true
    || typeof payload.city !== 'string'
    || payload.city.length === 0
    || typeof payload.description !== 'string'
    || payload.description.length === 0
    || typeof payload.units !== 'string'
    || temperature === undefined
    || feelsLike === undefined
    || humidity === undefined
    || windSpeed === undefined
  ) {
    return { ok: false, error: { code: 'INVALID_RESPONSE' } }
  }
  return {
    ok: true,
    result: {
      city: payload.city,
      country: typeof payload.country === 'string' ? payload.country : undefined,
      description: payload.description,
      temperature,
      feelsLike,
      humidity,
      windSpeed,
      units: payload.units,
      fetchedAt: typeof payload.fetchedAt === 'string' ? payload.fetchedAt : '',
      source: payload.source === 'cache' ? 'cache' : 'live',
    },
  }
}

/**
 * Build the query URL for one city.
 * @param city - the city name to search for.
 * @returns the same-origin URL, with the city percent-encoded.
 */
export function queryUrl(city) {
  return `${ROUTE}?city=${encodeURIComponent(city)}`
}
