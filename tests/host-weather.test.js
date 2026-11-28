import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  WeatherQueryError,
  buildRequestUrl,
  isLoopbackHost,
  normalizeCity,
  parseCurrentWeather,
  redactAppId,
  redactSecret,
  requestWeather,
  validateEndpoint,
} from '../src/host/weather.js'

const KEY = 'test-key-not-a-real-secret'

/** A representative OpenWeather current-weather document. */
function payload(overrides = {}) {
  return {
    name: 'Paris',
    sys: { country: 'FR' },
    weather: [{ id: 500, main: 'Rain', description: 'light rain' }],
    main: { temp: 12.34, feels_like: 11.1, humidity: 77 },
    wind: { speed: 3.4 },
    ...overrides,
  }
}

/** Query options with the required fields filled. */
function query(overrides = {}) {
  return {
    endpoint: 'https://example.test/weather',
    city: 'Paris',
    units: 'metric',
    lang: 'en',
    apiKey: KEY,
    timeoutMs: 1000,
    ...overrides,
  }
}

/** A fetch stub answering one body and recording each request. */
function fetchAnswering(body, status = 200) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  }
  return { impl, calls }
}

/** A fetch stub that rejects on every call. */
function fetchFailing(error) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    throw error
  }
  return { impl, calls }
}

/** Bind a server on loopback and resolve once it is listening. */
async function listen(server) {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return server.address().port
}

/** Close a server and resolve once it has. */
async function close(server) {
  await new Promise((resolve) => { server.close(resolve) })
}

test('endpoints must be HTTPS, or plain HTTP on loopback for a local test server', () => {
  assert.equal(validateEndpoint('https://api.openweathermap.org/data/2.5/weather').protocol, 'https:')
  assert.equal(validateEndpoint('http://127.0.0.1:8123/weather').protocol, 'http:')
  assert.equal(validateEndpoint('http://localhost:8123/weather').protocol, 'http:')
  assert.throws(() => validateEndpoint('http://weather.example.com/api'), /HTTPS/)
  assert.throws(() => validateEndpoint('not a url'), /not a valid URL/)
})

test('city values are trimmed and bounded', () => {
  assert.equal(normalizeCity('  Paris  '), 'Paris')
  assert.throws(() => normalizeCity(''), /city is required/)
  assert.throws(() => normalizeCity('   '), /city is required/)
  assert.throws(() => normalizeCity(undefined), /city is required/)
  assert.throws(() => normalizeCity('x'.repeat(81)), /longer than 80/)
})

test('the loopback guard reads the Host header with or without a port', () => {
  assert.equal(isLoopbackHost('127.0.0.1:3080'), true)
  assert.equal(isLoopbackHost('localhost:3080'), true)
  assert.equal(isLoopbackHost('[::1]:3080'), true)
  assert.equal(isLoopbackHost('192.168.1.20:3080'), false)
  assert.equal(isLoopbackHost('weather.example.com'), false)
  assert.equal(isLoopbackHost(undefined), false)
})

test('the request URL carries no key until the caller attaches it', () => {
  const url = buildRequestUrl({ endpoint: 'https://example.test/weather', city: 'Paris', units: 'metric', lang: 'en' })
  assert.equal(url.searchParams.get('q'), 'Paris')
  assert.equal(url.searchParams.get('units'), 'metric')
  assert.equal(url.searchParams.get('lang'), 'en')
  assert.equal(url.searchParams.get('appid'), null)
})

test('redaction removes the key and any appid value from text', () => {
  assert.equal(redactSecret(`failed for ${KEY}`, KEY), 'failed for [redacted]')
  assert.equal(redactAppId('https://x.test/?q=1&appid=abc123&units=metric'), 'https://x.test/?q=1&appid=[redacted]&units=metric')
  assert.equal(redactSecret('nothing here', KEY), 'nothing here')
})

test('failures are HarnessError instances carrying a code and an optional cause', () => {
  const error = new WeatherQueryError('CITY_NOT_FOUND', 'technical text', 404)
  assert.equal(error instanceof HarnessError, true)
  assert.equal(error.name, 'WeatherQueryError')
  assert.equal(error.code, 'CITY_NOT_FOUND')
  assert.equal(error.httpStatus, 404)
  assert.equal(error.cause, undefined)

  const cause = new Error('underlying')
  const chained = new WeatherQueryError('UPSTREAM_ERROR', 'technical text', 502, { cause })
  assert.equal(chained.cause, cause)
})

test('a successful query sends the key upstream and parses the payload', async () => {
  const { impl, calls } = fetchAnswering(payload())
  const result = await requestWeather(query({
    fetchImpl: impl,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    source: 'live',
  }))
  assert.equal(calls.length, 1)
  assert.equal(new URL(calls[0].url).searchParams.get('appid'), KEY)
  // A credentialed request must refuse redirects so the key cannot be forwarded.
  assert.equal(calls[0].init.redirect, 'error')
  assert.deepEqual(result, {
    ok: true,
    city: 'Paris',
    country: 'FR',
    description: 'light rain',
    temperature: 12.34,
    feelsLike: 11.1,
    humidity: 77,
    windSpeed: 3.4,
    units: 'metric',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    source: 'live',
  })
})

test('every credentialed request refuses redirects', async () => {
  const failures = fetchFailing(new Error('down'))
  await assert.rejects(() => requestWeather(query({ fetchImpl: failures.impl })))
  assert.equal(failures.calls.length, 1)
  assert.equal(failures.calls[0].init.redirect, 'error')

  const notFound = fetchAnswering({}, 404)
  await assert.rejects(() => requestWeather(query({ fetchImpl: notFound.impl })))
  assert.equal(notFound.calls[0].init.redirect, 'error')
})

test('a redirect from the endpoint is refused and never reaches the target', async () => {
  // Two real loopback servers: the endpoint answers 302 toward a spy target. With
  // redirect: 'error' the follow must never happen, so the spy stays untouched.
  let targetHits = 0
  const target = createServer((req, res) => {
    targetHits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  const targetPort = await listen(target)
  const redirector = createServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/steal?appid=${KEY}` })
    res.end()
  })
  const redirectorPort = await listen(redirector)

  try {
    await assert.rejects(
      () => requestWeather(query({
        endpoint: `http://127.0.0.1:${redirectorPort}/data/2.5/weather`,
        timeoutMs: 5000,
      })),
      (error) => {
        assert.equal(error instanceof HarnessError, true)
        assert.equal(error.code, 'UPSTREAM_UNAVAILABLE')
        assert.equal(error.httpStatus, 502)
        // Neither the message nor the cause may carry the credential.
        assert.equal(error.message.includes(KEY), false)
        assert.equal(String(error.cause).includes(KEY), false)
        return true
      },
    )
    assert.equal(targetHits, 0, 'the redirect target must never be contacted')
  } finally {
    await close(redirector)
    await close(target)
  }
})

test('upstream statuses map to classified failures', async () => {
  const cases = [
    [401, 'INVALID_API_KEY', 401],
    [403, 'INVALID_API_KEY', 401],
    [404, 'CITY_NOT_FOUND', 404],
    [429, 'RATE_LIMITED', 429],
    [500, 'UPSTREAM_UNAVAILABLE', 502],
    [418, 'UPSTREAM_ERROR', 502],
  ]
  for (const [status, code, httpStatus] of cases) {
    const { impl } = fetchAnswering({}, status)
    await assert.rejects(
      () => requestWeather(query({ fetchImpl: impl })),
      (error) => error instanceof HarnessError && error.code === code && error.httpStatus === httpStatus,
      `HTTP ${status} should map to ${code}`,
    )
  }
})

test('unparseable and unusable payloads are reported as invalid responses', async () => {
  const unparseable = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } })
  await assert.rejects(
    () => requestWeather(query({ fetchImpl: unparseable })),
    (error) => error.code === 'INVALID_RESPONSE',
  )

  const { impl } = fetchAnswering({ name: 'Paris' })
  await assert.rejects(
    () => requestWeather(query({ fetchImpl: impl })),
    (error) => error.code === 'INVALID_RESPONSE' && /main or weather/.test(error.message),
  )
})

test('a timeout and a network failure are distinguished', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  await assert.rejects(
    () => requestWeather(query({ fetchImpl: fetchFailing(timeout).impl })),
    (error) => error.code === 'UPSTREAM_TIMEOUT' && error.httpStatus === 504,
  )

  await assert.rejects(
    () => requestWeather(query({
      fetchImpl: fetchFailing(new Error(`connect ECONNREFUSED https://example.test/?appid=${KEY}`)).impl,
    })),
    (error) => {
      assert.equal(error.code, 'UPSTREAM_UNAVAILABLE')
      assert.equal(error.message.includes(KEY), false)
      assert.equal(String(error.cause).includes(KEY), false, 'the redacted cause must not carry the key')
      return true
    },
  )
})

test('the caller signal aborts the request and is not reported as a timeout', async () => {
  const controller = new AbortController()
  const { impl } = fetchFailing(Object.assign(new Error('aborted'), { name: 'AbortError' }))
  const pending = requestWeather(query({ fetchImpl: impl, signal: controller.signal }))
  controller.abort()
  await assert.rejects(
    () => pending,
    (error) => error.code === 'REQUEST_ABORTED' && error.httpStatus === 503,
  )
})

test('an abort or timeout cause never carries the key', async () => {
  // A transport error can embed the credentialed URL. Every cause is redacted and
  // keeps the underlying error name, so no classification path leaks the key.

  // Pre-aborted caller signal: reported as aborted, not as a timeout.
  const pre = new AbortController()
  pre.abort()
  await assert.rejects(
    () => requestWeather(query({
      fetchImpl: fetchFailing(new Error(`aborted while calling https://example.test/?appid=${KEY}`)).impl,
      signal: pre.signal,
    })),
    (error) => {
      assert.equal(error.code, 'REQUEST_ABORTED')
      assert.equal(error.httpStatus, 503)
      assert.equal(error.message.includes(KEY), false)
      assert.equal(String(error.cause).includes(KEY), false, 'the abort cause must not carry the key')
      assert.equal(error.cause.name, 'Error')
      return true
    },
  )

  // A TimeoutError-shaped transport failure keeps its name and loses the key.
  const timeout = Object.assign(new Error(`timeout for https://example.test/?appid=${KEY}`), { name: 'TimeoutError' })
  await assert.rejects(
    () => requestWeather(query({ timeoutMs: 5, fetchImpl: fetchFailing(timeout).impl })),
    (error) => {
      assert.equal(error.code, 'UPSTREAM_TIMEOUT')
      assert.equal(String(error.cause).includes(KEY), false, 'the timeout cause must not carry the key')
      assert.equal(error.cause.name, 'TimeoutError')
      return true
    },
  )

  // An AbortError-shaped failure that the caller aborts is still reported as aborted.
  const live = new AbortController()
  const pending = requestWeather(query({
    fetchImpl: fetchFailing(Object.assign(new Error(`aborted https://example.test/?appid=${KEY}`), { name: 'AbortError' })).impl,
    signal: live.signal,
    timeoutMs: 60_000,
  }))
  live.abort()
  await assert.rejects(
    () => pending,
    (error) => {
      assert.equal(error.code, 'REQUEST_ABORTED')
      assert.equal(String(error.cause).includes(KEY), false)
      assert.equal(error.cause.name, 'AbortError')
      return true
    },
  )
})

test('the caller signal and the timeout combine without replacing each other', async () => {
  // Caller signal present but not aborted: the timeout still fires.
  const controller = new AbortController()
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  await assert.rejects(
    () => requestWeather(query({ fetchImpl: fetchFailing(timeout).impl, signal: controller.signal, timeoutMs: 5 })),
    (error) => error.code === 'UPSTREAM_TIMEOUT',
  )

  // Timeout far away but the caller aborts: the abort wins.
  const aborted = new AbortController()
  const pending = requestWeather(query({
    fetchImpl: fetchFailing(Object.assign(new Error('aborted'), { name: 'AbortError' })).impl,
    signal: aborted.signal,
    timeoutMs: 60_000,
  }))
  aborted.abort()
  await assert.rejects(() => pending, (error) => error.code === 'REQUEST_ABORTED')
})

test('the payload parser tolerates a missing wind and city but not a missing main', () => {
  const parsed = parseCurrentWeather(
    { weather: [{ description: 'clear sky' }], main: { temp: 1, feels_like: 0, humidity: 10 } },
    { city: 'Lyon', units: 'imperial', fetchedAt: 'now', source: 'cache' },
  )
  assert.equal(parsed.city, 'Lyon')
  assert.equal(parsed.windSpeed, 0)
  assert.equal(parsed.country, undefined)
  assert.equal(parsed.source, 'cache')

  assert.throws(
    () => parseCurrentWeather({ weather: [{ description: 'x' }], main: { feels_like: 0, humidity: 1 } }, { city: 'Lyon', units: 'metric', fetchedAt: 'now', source: 'live' }),
    (error) => error.code === 'INVALID_RESPONSE' && /invalid temp/.test(error.message),
  )
  assert.throws(
    () => parseCurrentWeather(null, { city: 'Lyon', units: 'metric', fetchedAt: 'now', source: 'live' }),
    (error) => error.code === 'INVALID_RESPONSE',
  )
})
