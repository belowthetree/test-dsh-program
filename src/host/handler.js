/**
 * Same-origin route that answers the mini program's weather reads.
 *
 * The route is the only path from the browser face to the provider: it resolves
 * the key, performs the HTTPS request, and answers with a body that carries no
 * credential. Failures travel as a stable `code`; the Client localizes them.
 *
 * The handler owns the lifetime of its in-flight upstream work. `close()` stops
 * admission, aborts every request this instance already accepted, and settles only
 * after they have finished, so unloading the plugin cannot leave async work running
 * against a torn-down route or publish a late cache entry, log line, or response.
 * @module test-dsh-program/host/handler
 */

import { resolveApiKey } from './config.js'
import {
  WeatherQueryError,
  isLoopbackHost,
  normalizeCity,
  redactSecret,
  requestWeather,
} from './weather.js'

/**
 * Write one JSON response with caching disabled.
 * @param res - the response to complete.
 * @param status - HTTP status code.
 * @param body - the JSON body to serialize.
 */
function sendJson(res, status, body) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/**
 * Create the route handler bound to one row's config.
 *
 * All mutable state — the cache and the set of in-flight requests — belongs to this
 * instance, so a reloaded plugin never shares work with its predecessor.
 * @param options - validated config, key sources, and injectable host facilities.
 * @returns the HTTP handler for `ctx.webServer` and its `close` function.
 */
export function createWeatherHandler(options) {
  const { config } = options
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => Date.now())
  const logger = options.logger
  /** Cached success bodies, keyed by the request's city and formatting choices. */
  const cache = new Map()
  /** Requests admitted by this instance and not yet settled. */
  const inflight = new Set()
  let closed = false
  let closing

  /**
   * Report one classified failure and answer with it.
   * @param res - the response to complete.
   * @param failure - the classified failure.
   */
  const fail = (res, failure) => {
    sendJson(res, failure.httpStatus, { ok: false, code: failure.code, message: failure.message })
  }

  /**
   * Serve one weather read.
   * @param req - the incoming request.
   * @param res - the response to complete.
   */
  async function weatherHandler(req, res) {
    if (closed) {
      sendJson(res, 503, { ok: false, code: 'SHUTTING_DOWN', message: 'the weather route is shutting down' })
      return
    }
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'only GET is supported' })
      return
    }
    if (!config.allowRemote && !isLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, code: 'FORBIDDEN', message: 'weather reads are allowed from loopback only' })
      return
    }

    let city
    try {
      city = normalizeCity(new URL(req.url ?? '/', 'http://localhost').searchParams.get('city'))
    } catch (error) {
      fail(res, error)
      return
    }

    const apiKey = resolveApiKey(config, env)
    if (apiKey === undefined) {
      sendJson(res, 401, {
        ok: false,
        code: 'MISSING_API_KEY',
        message: `no weather provider key configured; set config.apiKey or the ${config.apiKeyEnv} environment variable`,
        details: { apiKeyEnv: config.apiKeyEnv },
      })
      return
    }

    const cacheKey = `${config.units}|${config.lang}|${city.toLowerCase()}`
    const cached = cache.get(cacheKey)
    if (cached !== undefined && cached.expiresAt > now()) {
      sendJson(res, 200, { ...cached.value, source: 'cache' })
      return
    }

    // Admission is recorded synchronously, so a concurrent close() always sees this
    // request and can abort it.
    const controller = new AbortController()
    let settle
    const settled = new Promise((resolve) => { settle = resolve })
    const entry = { controller, settled }
    inflight.add(entry)
    try {
      const result = await requestWeather({
        endpoint: config.endpoint,
        city,
        units: config.units,
        lang: config.lang,
        apiKey,
        timeoutMs: config.timeoutMs,
        fetchImpl,
        signal: controller.signal,
        fetchedAt: new Date(now()).toISOString(),
        source: 'live',
      })
      // A read that finishes after disposal publishes nothing, and its exchange is
      // dropped so a caller cannot be left waiting on a response nobody will end.
      if (controller.signal.aborted) {
        res.destroy?.()
        return
      }
      if (config.cacheMs > 0) cache.set(cacheKey, { expiresAt: now() + config.cacheMs, value: result })
      sendJson(res, 200, result)
    } catch (error) {
      if (controller.signal.aborted) {
        // The plugin is unloading: drop the exchange instead of answering a teardown.
        res.destroy?.()
        return
      }
      const failure = error instanceof WeatherQueryError
        ? error
        : new WeatherQueryError('UPSTREAM_ERROR', 'weather query failed unexpectedly', 502, { cause: error })
      // The key is redacted from anything this row ever logs.
      logger?.warn?.(redactSecret(`${failure.code}: ${failure.message}`, apiKey))
      fail(res, failure)
    } finally {
      inflight.delete(entry)
      settle()
    }
  }

  /**
   * Stop admission, abort accepted upstream work, and settle once it has finished.
   *
   * Idempotent: repeated calls return the same promise, so the effect disposer and a
   * second teardown attempt cannot abort or wait twice.
   * @returns a promise settling after every accepted request has finished.
   */
  function close() {
    if (closing !== undefined) return closing
    closed = true
    const accepted = [...inflight]
    for (const entry of accepted) entry.controller.abort()
    closing = Promise.all(accepted.map(entry => entry.settled)).then(() => undefined)
    return closing
  }

  return { handler: weatherHandler, close }
}
