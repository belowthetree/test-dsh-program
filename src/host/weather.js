/**
 * Upstream weather query for the Host half.
 *
 * Everything here runs in the Host process: the provider key is attached to the
 * request URL at the last moment and never enters a response body, a logged
 * value, or a thrown message. Redirects are refused, so a 3xx can never forward
 * the credentialed URL to another host. Error text names what failed, never the key.
 * @module test-dsh-program/host/weather
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Same-origin endpoint the browser face reads. */
export const ROUTE = '/test-dsh-program/api/weather'

/** Loopback hostnames accepted for a plain-HTTP endpoint such as a local test server. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1', '[::1]']

/**
 * A classified weather failure safe to report over the Host boundary.
 *
 * `code` is the stable machine-routable failure class, `message` is technical Host
 * text. The Client renders its own localized copy from `code`, so this text never
 * becomes product copy.
 */
export class WeatherQueryError extends HarnessError {
  /**
   * @param code - stable failure code the Client localizes.
   * @param message - technical detail for Host diagnostics.
   * @param httpStatus - status the route answers with.
   * @param options - optional underlying cause.
   */
  constructor(code, message, httpStatus, options) {
    super(message, code, options)
    this.httpStatus = httpStatus
  }
}

/**
 * Read the `Appid` present in a URL query string so it can be redacted from text.
 * @param text - any text that may embed a URL.
 * @returns the text with every `appid` value replaced by `[redacted]`.
 */
export function redactAppId(text) {
  return String(text).replace(/(appid=)[^&\s"']+/gi, '$1[redacted]')
}

/**
 * Replace the exact secret wherever it appears in text.
 * @param text - any text; may be a stringified error or URL.
 * @param secret - the provider key to remove.
 * @returns the text with every occurrence of the key replaced by `[redacted]`.
 */
export function redactSecret(text, secret) {
  const withoutAppId = redactAppId(text)
  if (typeof secret !== 'string' || secret.length === 0) return withoutAppId
  return withoutAppId.split(secret).join('[redacted]')
}

/**
 * Reject an endpoint the plugin must not call.
 *
 * HTTPS is required so the key never crosses an unencrypted link; plain HTTP stays
 * available for a loopback test server, which is how a device can be verified
 * without a real provider key.
 * @param endpoint - the configured endpoint.
 * @returns the parsed endpoint URL.
 * @throws {Error} when the value is not an absolute HTTPS URL or a loopback HTTP URL.
 */
export function validateEndpoint(endpoint) {
  let url
  try {
    url = new URL(endpoint)
  } catch (error) {
    throw new Error(`test-dsh-program: endpoint is not a valid URL: ${redactAppId(endpoint)}`, { cause: error })
  }
  const loopback = LOOPBACK_HOSTS.includes(url.hostname)
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:' && loopback) return url
  throw new Error('test-dsh-program: endpoint must use HTTPS (plain HTTP is accepted only for a loopback test server)')
}

/**
 * Reject an unusable city value before a request is made.
 * @param city - the raw query value.
 * @returns the trimmed city name.
 * @throws {WeatherQueryError} with `INVALID_CITY` when the value is missing or too long.
 */
export function normalizeCity(city) {
  const trimmed = typeof city === 'string' ? city.trim() : ''
  if (trimmed.length === 0) throw new WeatherQueryError('INVALID_CITY', 'city is required', 400)
  if (trimmed.length > 80) throw new WeatherQueryError('INVALID_CITY', 'city is longer than 80 characters', 400)
  return trimmed
}

/**
 * Build the upstream request URL without the provider key.
 * @param options - endpoint plus the query parameters the provider accepts.
 * @returns the URL; the caller attaches `appid` immediately before sending.
 */
export function buildRequestUrl(options) {
  const url = new URL(options.endpoint)
  url.searchParams.set('q', options.city)
  url.searchParams.set('units', options.units)
  url.searchParams.set('lang', options.lang)
  return url
}

/**
 * Report whether a request's `Host` header addresses the loopback interface.
 * @param hostHeader - the raw `Host` header.
 * @returns whether it names a loopback host, ignoring the port.
 */
export function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) return false
  const name = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0]
  return LOOPBACK_HOSTS.includes(name)
}

/**
 * Map an upstream HTTP status to a classified failure.
 * @param status - the status the provider answered with.
 * @returns the failure to throw.
 */
export function upstreamFailure(status) {
  if (status === 401 || status === 403) {
    return new WeatherQueryError('INVALID_API_KEY', `weather provider rejected the key (HTTP ${status})`, 401)
  }
  if (status === 404) {
    return new WeatherQueryError('CITY_NOT_FOUND', `weather provider found no such city (HTTP ${status})`, 404)
  }
  if (status === 429) {
    return new WeatherQueryError('RATE_LIMITED', `weather provider rate limited the key (HTTP ${status})`, 429)
  }
  if (status >= 500) {
    return new WeatherQueryError('UPSTREAM_UNAVAILABLE', `weather provider is unavailable (HTTP ${status})`, 502)
  }
  return new WeatherQueryError('UPSTREAM_ERROR', `weather provider answered HTTP ${status}`, 502)
}

/**
 * Read one finite number from a provider record.
 * @param row - the provider object.
 * @param key - the field name.
 * @returns the finite number value.
 * @throws {WeatherQueryError} with `INVALID_RESPONSE` when the field is absent or not finite.
 */
function requiredNumber(row, key) {
  const value = row[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new WeatherQueryError('INVALID_RESPONSE', `weather response has an invalid ${key}`, 502)
  }
  return value
}

/**
 * Convert the provider's current-weather payload into the browser-safe result.
 * @param value - the parsed JSON response.
 * @param context - the request's units and fetch time, echoed to the Client.
 * @returns the result the route answers with.
 * @throws {WeatherQueryError} with `INVALID_RESPONSE` when the payload is unusable.
 */
export function parseCurrentWeather(value, context) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WeatherQueryError('INVALID_RESPONSE', 'weather response is not an object', 502)
  }
  const main = value.main
  const weather = value.weather
  if (typeof main !== 'object' || main === null || !Array.isArray(weather) || weather.length === 0) {
    throw new WeatherQueryError('INVALID_RESPONSE', 'weather response is missing main or weather', 502)
  }
  const first = weather[0]
  if (typeof first !== 'object' || first === null || typeof first.description !== 'string') {
    throw new WeatherQueryError('INVALID_RESPONSE', 'weather response has an invalid weather[0].description', 502)
  }
  const city = typeof value.name === 'string' && value.name.trim().length > 0 ? value.name.trim() : context.city
  const country = typeof value.sys?.country === 'string' ? value.sys.country : undefined
  const wind = value.wind
  const windSpeed = typeof wind === 'object' && wind !== null && typeof wind.speed === 'number' && Number.isFinite(wind.speed)
    ? wind.speed
    : 0
  return {
    ok: true,
    city,
    ...(country === undefined ? {} : { country }),
    description: first.description,
    temperature: requiredNumber(main, 'temp'),
    feelsLike: requiredNumber(main, 'feels_like'),
    humidity: requiredNumber(main, 'humidity'),
    windSpeed,
    units: context.units,
    fetchedAt: context.fetchedAt,
    source: context.source,
  }
}

/**
 * Wrap an underlying failure so its message cannot carry the credentialed URL.
 * @param error - the thrown transport failure.
 * @param secret - the provider key to strip.
 * @returns an error of the same name whose message is redacted.
 */
function redactCause(error, secret) {
  if (!(error instanceof Error)) return new Error(redactSecret(String(error), secret))
  const safe = new Error(redactSecret(error.message, secret))
  safe.name = error.name
  return safe
}

/**
 * Query the provider and return the browser-safe result.
 *
 * The caller's `signal` is combined with the request timeout so a disposing plugin
 * aborts its upstream work at once; neither source can silently replace the other,
 * and an abort from the caller is reported as `REQUEST_ABORTED` rather than as a
 * timeout. `redirect: 'error'` refuses every 3xx, so the credentialed URL is never
 * forwarded to another origin.
 * @param options - resolved endpoint, city, units, language, key, timeout, and caller signal.
 * @returns the parsed weather result.
 * @throws {WeatherQueryError} classified for the route to answer with.
 */
export async function requestWeather(options) {
  const url = buildRequestUrl(options)
  url.searchParams.set('appid', options.apiKey)
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  let response
  try {
    response = await options.fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal,
      redirect: 'error',
    })
  } catch (error) {
    // Every transport failure is wrapped so its message cannot carry the
    // credentialed URL, whichever cause produced it.
    if (options.signal?.aborted === true) {
      throw new WeatherQueryError('REQUEST_ABORTED', 'weather request was aborted by the caller', 503, {
        cause: redactCause(error, options.apiKey),
      })
    }
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new WeatherQueryError('UPSTREAM_TIMEOUT', 'weather request timed out', 504, {
        cause: redactCause(error, options.apiKey),
      })
    }
    throw new WeatherQueryError('UPSTREAM_UNAVAILABLE', 'cannot reach the weather provider', 502, {
      cause: redactCause(error, options.apiKey),
    })
  }
  if (!response.ok) throw upstreamFailure(response.status)
  let payload
  try {
    payload = await response.json()
  } catch (error) {
    throw new WeatherQueryError('INVALID_RESPONSE', 'weather provider returned unparseable JSON', 502, {
      cause: redactCause(error, options.apiKey),
    })
  }
  return parseCurrentWeather(payload, {
    city: options.city,
    units: options.units,
    fetchedAt: options.fetchedAt,
    source: options.source,
  })
}
