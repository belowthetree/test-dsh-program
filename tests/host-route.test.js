import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS } from '../src/host/config.js'
import { ROUTE } from '../src/host/weather.js'
import * as plugin from '../index.js'

const KEY = 'test-key-not-a-real-secret'

/** A provider payload. */
const PROVIDER_BODY = {
  name: 'Paris',
  sys: { country: 'FR' },
  weather: [{ description: 'light rain' }],
  main: { temp: 12, feels_like: 11, humidity: 70 },
  wind: { speed: 3 },
}

/** Build a request stub. */
function request({ method = 'GET', url = '/weather?city=Paris', host = '127.0.0.1:3080' } = {}) {
  return { method, url, headers: { host } }
}

/** Build a response stub recording what the handler wrote. */
function response() {
  const headers = {}
  return {
    statusCode: 0,
    headers,
    body: undefined,
    destroyed: false,
    writeHead(status, written) {
      this.statusCode = status
      Object.assign(headers, written)
    },
    setHeader(name, value) { headers[name] = value },
    end(body) { this.body = body === undefined ? undefined : JSON.parse(body) },
    destroy() { this.destroyed = true },
  }
}

/**
 * Apply the real plugin to a recording context.
 *
 * The handler captures `globalThis.fetch` when `apply` builds it, so a test swaps
 * that global to control upstream timing without a production seam.
 * @param options - fetch double, config overrides, and whether to keep warnings.
 * @returns the registered routes, the effect disposers, and captured warnings.
 */
function startHost({ fetchImpl, config = {}, timeline } = {}) {
  const routes = []
  const disposers = []
  const removed = []
  const warnings = []
  const originalFetch = globalThis.fetch
  if (fetchImpl !== undefined) globalThis.fetch = fetchImpl
  try {
    plugin.apply({
      logger: { warn: (message) => warnings.push(String(message)) },
      webServer: {
        register: (route) => {
          routes.push(route)
          return () => {
            // Mirrors WebServer.register's disposer: deleting an absent route is a no-op.
            const at = routes.indexOf(route)
            if (at === -1) return
            routes.splice(at, 1)
            removed.push(route.path)
            timeline?.push('unregister')
          }
        },
      },
      effect: (run) => {
        const dispose = run()
        disposers.push(dispose)
        return dispose
      },
    }, { ...DEFAULTS, apiKey: KEY, ...config })
  } finally {
    globalThis.fetch = originalFetch
  }
  return { routes, disposers, removed, warnings, handler: routes[0].handler }
}

/** A fetch double whose request rejects as soon as its signal aborts. */
function abortableFetch(timeline) {
  const calls = []
  const impl = (url, init) => {
    calls.push({ url: String(url), init })
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        timeline?.push('abort')
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      })
    })
  }
  return { impl, calls }
}

/** A fetch double that settles only when the test says so, ignoring its signal. */
function deferredFetch(timeline) {
  const calls = []
  let settle
  const impl = (url, init) => {
    calls.push({ url: String(url), init })
    init.signal.addEventListener('abort', () => { timeline?.push('abort') })
    return new Promise((resolve) => { settle = resolve })
  }
  return { impl, calls, respond: (payload) => settle({ ok: true, status: 200, json: async () => payload }) }
}

/** A fetch double answering one body. */
function answeringFetch(body, status = 200) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  }
  return { impl, calls }
}

/** Let pending microtasks settle. */
const settleMicrotasks = async () => { for (let turn = 0; turn < 8; turn += 1) await Promise.resolve() }

test('only GET is accepted', async () => {
  const { handler } = startHost({ fetchImpl: answeringFetch(PROVIDER_BODY).impl })
  const res = response()
  await handler(request({ method: 'POST' }), res)
  assert.equal(res.statusCode, 405)
  assert.equal(res.body.code, 'METHOD_NOT_ALLOWED')
  assert.equal(res.headers.allow, 'GET')
})

test('non-loopback callers are refused unless the row allows them', async () => {
  const blocked = startHost({ fetchImpl: answeringFetch(PROVIDER_BODY).impl })
  const refused = response()
  await blocked.handler(request({ host: '192.168.0.9:3080' }), refused)
  assert.equal(refused.statusCode, 403)
  assert.equal(refused.body.code, 'FORBIDDEN')

  const allowed = startHost({ fetchImpl: answeringFetch(PROVIDER_BODY).impl, config: { allowRemote: true } })
  const answered = response()
  await allowed.handler(request({ host: '192.168.0.9:3080' }), answered)
  assert.equal(answered.statusCode, 200)
})

test('a missing city is rejected before any upstream call', async () => {
  const upstream = answeringFetch(PROVIDER_BODY)
  const { handler } = startHost({ fetchImpl: upstream.impl })
  const res = response()
  await handler(request({ url: '/weather?city=%20%20' }), res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'INVALID_CITY')
  assert.equal(upstream.calls.length, 0)
})

test('a missing key answers an actionable failure and never calls upstream', async () => {
  const upstream = answeringFetch(PROVIDER_BODY)
  const { handler } = startHost({ fetchImpl: upstream.impl, config: { apiKey: '' } })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 401)
  assert.equal(res.body.code, 'MISSING_API_KEY')
  assert.equal(res.body.details.apiKeyEnv, 'WEATHER_API_KEY')
  assert.match(res.body.message, /WEATHER_API_KEY/)
  assert.equal(upstream.calls.length, 0)
  assert.equal(JSON.stringify(res.body).includes(KEY), false)
})

test('a successful read returns the payload without the key and caches it', async () => {
  const upstream = answeringFetch(PROVIDER_BODY)
  const { handler } = startHost({ fetchImpl: upstream.impl })
  const first = response()
  await handler(request(), first)
  assert.equal(first.statusCode, 200)
  assert.equal(first.body.ok, true)
  assert.equal(first.body.city, 'Paris')
  assert.equal(first.body.source, 'live')
  assert.equal(first.headers['cache-control'], 'no-store')
  assert.equal(first.body.temperature, 12)
  assert.equal(JSON.stringify(first.body).includes(KEY), false)
  assert.equal(new URL(upstream.calls[0].url).searchParams.get('appid'), KEY)
  // A credentialed request refuses redirects so the key cannot be forwarded.
  assert.equal(upstream.calls[0].init.redirect, 'error')

  const second = response()
  await handler(request(), second)
  assert.equal(second.body.source, 'cache')
  assert.equal(upstream.calls.length, 1, 'a cached reading must not repeat the upstream call')
})

test('cacheMs 0 disables reuse and the cache key separates cities', async () => {
  const uncached = answeringFetch(PROVIDER_BODY)
  const noCache = startHost({ fetchImpl: uncached.impl, config: { cacheMs: 0 } })
  await noCache.handler(request(), response())
  await noCache.handler(request(), response())
  assert.equal(uncached.calls.length, 2)

  const cached = answeringFetch(PROVIDER_BODY)
  const withCache = startHost({ fetchImpl: cached.impl })
  await withCache.handler(request({ url: '/weather?city=Paris' }), response())
  await withCache.handler(request({ url: '/weather?city=lyon' }), response())
  assert.equal(cached.calls.length, 2, 'a different city must not read another city\'s cache entry')
})

test('an upstream failure is classified and logged without the key', async () => {
  const { handler, warnings } = startHost({ fetchImpl: answeringFetch({}, 404).impl })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 404)
  assert.equal(res.body.code, 'CITY_NOT_FOUND')
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].includes(KEY), false)
})

test('a transport error whose message embeds the key is logged redacted', async () => {
  const { handler, warnings } = startHost({
    fetchImpl: async () => { throw new Error(`socket closed while calling https://example.test/?appid=${KEY}`) },
  })
  const res = response()
  await handler(request(), res)
  assert.equal(res.statusCode, 502)
  assert.equal(res.body.code, 'UPSTREAM_UNAVAILABLE')
  assert.equal(res.body.message.includes(KEY), false)
  assert.equal(JSON.stringify(res.body).includes(KEY), false)
  assert.equal(warnings.join('\n').includes(KEY), false)
})

test('a failed request releases its resources so the next read is served', async () => {
  let attempt = 0
  const { handler } = startHost({
    fetchImpl: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('first attempt fails')
      return { ok: true, status: 200, json: async () => PROVIDER_BODY }
    },
  })

  const failed = response()
  await handler(request(), failed)
  assert.equal(failed.statusCode, 502)

  const recovered = response()
  await handler(request(), recovered)
  assert.equal(recovered.statusCode, 200, 'the instance still serves after a failure')
})

test('dispose unregisters the route first, aborts the accepted read, and drains it', async () => {
  const timeline = []
  const upstream = abortableFetch(timeline)
  const host = startHost({ fetchImpl: upstream.impl, config: { cacheMs: 60_000 }, timeline })

  const res = response()
  const pendingRead = host.handler(request(), res)
  await settleMicrotasks()
  assert.equal(upstream.calls.length, 1)

  const disposing = host.disposers[0]()
  // Both steps run synchronously inside the disposer, in this order: the route
  // leaves so nothing new is admitted, then the accepted read is aborted.
  assert.deepEqual(timeline, ['unregister', 'abort'])
  assert.deepEqual(host.removed, [ROUTE])
  assert.equal(upstream.calls[0].init.signal.aborted, true)

  await pendingRead
  await disposing

  assert.deepEqual(timeline, ['unregister', 'abort'], 'one abort only')
  assert.equal(res.body, undefined, 'an aborted read publishes no response')
  assert.equal(res.destroyed, true, 'the aborted exchange is dropped')
})

test('disposal waits for a late upstream completion and publishes nothing', async () => {
  const timeline = []
  const deferred = deferredFetch(timeline)
  const host = startHost({ fetchImpl: deferred.impl, config: { cacheMs: 60_000 }, timeline })

  const res = response()
  const pendingRead = host.handler(request(), res)
  await settleMicrotasks()
  assert.equal(deferred.calls.length, 1)

  let disposed = false
  const disposing = host.disposers[0]().then(() => { disposed = true })
  await settleMicrotasks()
  assert.equal(disposed, false, 'close stays pending until the upstream settles')
  assert.deepEqual(timeline, ['unregister', 'abort'])

  // The provider answers after the abort: the read publishes no body, cache, or log.
  deferred.respond(PROVIDER_BODY)
  await pendingRead
  await disposing

  assert.equal(disposed, true)
  assert.equal(res.body, undefined, 'a late answer must not reach the client')
  assert.equal(res.destroyed, true, 'a late answer must still end the exchange instead of leaving it open')
  assert.equal(host.warnings.length, 0, 'an aborted read must not log a failure')

  // Nothing is cached behind the client's back: the handler is closed, so a later
  // request is refused rather than answered from a reading it never delivered.
  const afterClose = response()
  await host.handler(request(), afterClose)
  assert.equal(afterClose.statusCode, 503)
  assert.equal(afterClose.body.code, 'SHUTTING_DOWN')
  assert.equal(deferred.calls.length, 1, 'a closed handler performs no new upstream work')
})

test('the plugin registers one exact route and rejects a non-HTTPS endpoint at activation', async () => {
  const host = startHost({ fetchImpl: answeringFetch(PROVIDER_BODY).impl })

  assert.equal(host.routes.length, 1)
  assert.equal(host.routes[0].path, ROUTE)
  assert.equal(host.routes[0].kind, 'exact')
  assert.equal(typeof host.routes[0].handler, 'function')
  assert.equal(plugin.name, 'test-dsh-program')
  assert.deepEqual([...plugin.inject], ['webServer'])

  // The single effect disposer unregisters the route and drains the handler.
  assert.equal(host.disposers.length, 1)
  await host.disposers[0]()
  assert.deepEqual(host.removed, [ROUTE])

  // A second disposal attempt is safe and removes nothing twice.
  await host.disposers[0]()
  assert.deepEqual(host.removed, [ROUTE])

  assert.throws(
    () => startHost({ fetchImpl: answeringFetch(PROVIDER_BODY).impl, config: { endpoint: 'http://weather.example.com/api' } }),
    /HTTPS/,
  )
})
