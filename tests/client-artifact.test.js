import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { en, zh } from '../src/client/locales.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const artifact = await readFile(join(root, 'client.js'), 'utf8')
const BUSINESS_ID = 'test-dsh-program'

/**
 * Read one dictionary entry the way the Client locale service does: a literal key
 * read. There is no dotted-path walking, so a nested dictionary would render its
 * raw key and the assertions below would catch it.
 * @param dictionary - the flat locale dictionary.
 * @param key - the literal message key.
 * @returns the message, or the key itself when the dictionary has no such entry.
 */
function lookup(dictionary, key) {
  const value = dictionary[key]
  return typeof value === 'string' ? value : key
}

/**
 * A React double with the hooks this plugin uses, rendering synchronously.
 * @returns the React double plus a `mount` helper.
 */
function createReactDouble() {
  const cells = []
  const pending = []
  let index = 0
  let notify = () => {}

  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, at) => Object.is(value, b[at]))

  const React = {
    createElement(type, props, ...children) {
      const merged = props === null || props === undefined ? {} : { ...props }
      if (children.length === 1) merged.children = children[0]
      else if (children.length > 1) merged.children = children
      return { type, props: merged }
    },
    useState(initial) {
      const at = index++
      if (cells[at] === undefined) cells[at] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial }
      const cell = cells[at]
      return [cell.value, (next) => {
        const value = typeof next === 'function' ? next(cell.value) : next
        if (Object.is(value, cell.value)) return
        cell.value = value
        notify()
      }]
    },
    useRef(initial) {
      const at = index++
      if (cells[at] === undefined) cells[at] = { kind: 'ref', value: { current: initial } }
      return cells[at].value
    },
    useEffect(fn, deps) {
      const at = index++
      if (cells[at] === undefined) {
        cells[at] = { kind: 'effect', deps, fn }
        pending.push(at)
      } else if (!sameDeps(cells[at].deps, deps)) {
        cells[at].deps = deps
        cells[at].fn = fn
        pending.push(at)
      }
    },
  }

  const runEffects = () => {
    while (pending.length > 0) {
      const at = pending.shift()
      const cell = cells[at]
      if (typeof cell.cleanup === 'function') cell.cleanup()
      cell.cleanup = cell.fn()
    }
  }

  /**
   * Render a component and keep it live.
   * @param Component - the component under test.
   * @param props - the props it receives.
   * @returns the live render handle.
   */
  function mount(Component, props) {
    let tree
    let unmounted = false
    const render = () => { index = 0; tree = Component(props) }
    notify = () => { if (!unmounted) { render(); runEffects() } }
    render()
    runEffects()
    return {
      get tree() { return tree },
      unmount() {
        unmounted = true
        for (const cell of cells) {
          if (cell?.kind === 'effect' && typeof cell.cleanup === 'function') cell.cleanup()
        }
      },
    }
  }

  return { React, mount }
}

/**
 * Collect element nodes matching a predicate.
 * @param node - element, string, array, or null.
 * @param predicate - node test.
 * @param found - accumulator.
 * @returns matching nodes.
 */
function findAll(node, predicate, found = []) {
  if (node === null || node === undefined) return found
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found)
    return found
  }
  if (typeof node !== 'object') return found
  // A nested function component renders on demand, as React would render it.
  if (typeof node.type === 'function') return findAll(node.type(node.props), predicate, found)
  if (predicate(node)) found.push(node)
  findAll(node.props?.children, predicate, found)
  return found
}

/**
 * Collect the visible text of a subtree.
 * @param node - element, string, array, or null.
 * @returns concatenated text.
 */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node.type === 'function') return textOf(node.type(node.props))
  return textOf(node.props?.children)
}

/** Find the first node carrying a data attribute. */
const byData = (name) => (node) => node.props?.[name] !== undefined

/**
 * Execute the shipped artifact and return its loader definition.
 * @param fetchImpl - the fetch the factory closes over.
 * @param document - the document double the artifact inserts its stylesheet into.
 * @returns the definition passed to `__ModuleLoader__.load`.
 */
function loadArtifact(fetchImpl, document) {
  const loaded = []
  const window = { __ModuleLoader__: { load(definition) { loaded.push(definition) } } }
  vm.runInContext(
    artifact,
    vm.createContext({ window, fetch: fetchImpl, AbortController, console, document }),
    { filename: 'client.js' },
  )
  assert.equal(loaded.length, 1, 'the artifact must register exactly one factory')
  return loaded[0]
}

/**
 * Build the plugin from the artifact with stub primitives.
 * @param fetchImpl - the fetch the factory closes over.
 * @param stub - document double; a fresh one is used when omitted.
 * @returns the plugin, the React double, and the document double.
 */
function buildPlugin(fetchImpl, stub = createDocumentStub()) {
  const definition = loadArtifact(fetchImpl, stub.document)
  const { React, mount } = createReactDouble()
  const primitives = { Button: 'Button', Input: 'Input', MenuItemButton: 'MenuItemButton', StateDot: 'StateDot' }
  const require = (specifier) => {
    if (specifier === 'react') return React
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module request: ${specifier}`)
  }
  assert.equal(definition.id, BUSINESS_ID)
  return { plugin: definition.factory(require), mount, definition, stub }
}

/**
 * Apply the plugin to a recording context.
 * @param plugin - the browser plugin object.
 * @returns the recorded registrations and effects.
 */
function applyPlugin(plugin) {
  const registrations = []
  const locales = []
  const injected = []
  const effects = []
  const roster = []
  const ctx = {
    effect(run) { effects.push(run()); return effects.at(-1) },
    locale: {
      register(namespace, dictionaries) { locales.push({ namespace, dictionaries }); return () => {} },
      bind: (namespace) => (key) => lookup(locales.find(entry => entry.namespace === namespace)?.dictionaries.en ?? en, key),
    },
    miniProgramRegistry: {
      register(registration) { roster.push(registration); return () => {} },
    },
    slots: {
      inject(name, contribute) { injected.push(name); return contribute() },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
  }
  plugin.apply(ctx)
  return { registrations, locales, injected, effects, roster }
}

/** Build a document double and report what the plugin appended to it. */
function createDocumentStub() {
  const appended = []
  const document = {
    createElement: () => {
      const element = { dataset: {}, textContent: '', removed: false, remove() { this.removed = true } }
      return element
    },
    head: { append(element) { appended.push(element) } },
  }
  return { document, appended }
}

/** A fetch double whose responses the test resolves by hand. */
function createFetchRecorder() {
  const calls = []
  const pending = []
  const fetchImpl = (input, init) => {
    calls.push({ url: String(input), signal: init?.signal })
    let settle
    const promise = new Promise((resolve) => { settle = resolve })
    pending.push({ settle })
    return promise
  }
  return { fetchImpl, calls, pending }
}

/** Let pending promise chains settle. */
const settle = async () => { for (let turn = 0; turn < 6; turn += 1) await Promise.resolve() }

const READING = {
  ok: true,
  city: 'Paris',
  country: 'FR',
  description: 'light rain',
  temperature: 12.3,
  feelsLike: 11.1,
  humidity: 70,
  windSpeed: 3.4,
  units: 'metric',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  source: 'live',
}

test('the artifact registers one mini program across the roster, glyph, and content seats', () => {
  const stub = createDocumentStub()
  const { plugin } = buildPlugin(async () => ({ ok: true, json: async () => READING }), stub)
  const { registrations, injected, locales, roster } = applyPlugin(plugin)

  // The in-flight abort signal crosses a vm realm boundary, so compare a copy.
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'miniProgramRegistry'])
  assert.deepEqual(injected.sort(), ['miniProgram.content', 'miniProgram.icons'])
  assert.equal(registrations.length, 2)

  // The roster entry the launcher reads: localized name and explicit order.
  assert.equal(roster.length, 1)
  assert.equal(roster[0].id, BUSINESS_ID)
  assert.equal(roster[0].name.en, en.app)
  assert.equal(roster[0].name.zh, zh.app)
  assert.equal(roster[0].order, 10)

  const icons = registrations.find(entry => entry.options.name === 'miniProgram.icons')
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  assert.equal(icons.options.key, BUSINESS_ID, 'the glyph key must equal the roster id')
  assert.equal(content.options.key, BUSINESS_ID, 'the content key must equal the roster id')
  assert.equal(icons.options.locale, 'testDshProgramWeather')
  assert.equal(content.options.locale, 'testDshProgramWeather')
  assert.equal(typeof icons.component, 'function')
  assert.equal(typeof content.component, 'function')

  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, 'testDshProgramWeather')
  assert.deepEqual(Object.keys(locales[0].dictionaries).sort(), ['en', 'zh'])
  // The locale service resolves `t(key)` as a literal key read, so every entry must
  // be a flat string. A nested dictionary would render its raw key in the dialog.
  for (const [localeName, dictionary] of Object.entries(locales[0].dictionaries)) {
    for (const [key, value] of Object.entries(dictionary)) {
      assert.equal(typeof value, 'string', `${localeName} key ${key} must be a flat string, not a nested object`)
    }
  }

  assert.equal(stub.appended.length, 1)
  const style = stub.appended[0]
  assert.equal(style.dataset.plugin, BUSINESS_ID)
  assert.match(style.textContent, /var\(--dsw-alias-/)
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(style.textContent), false, 'the stylesheet must not hardcode colors')
  assert.equal(style.removed, false)

  // Disposing the plugin removes its stylesheet again.
  const removalStub = createDocumentStub()
  const disposers = []
  buildPlugin(async () => ({ ok: true, json: async () => READING }), removalStub).plugin.apply({
    effect(run) { const dispose = run(); disposers.push(dispose); return dispose },
    locale: { register: () => () => {}, bind: () => (key) => key },
    miniProgramRegistry: { register: () => () => {} },
    slots: { inject: (name, contribute) => contribute(), register: () => () => {} },
  })
  assert.equal(removalStub.appended[0].removed, false)
  for (const dispose of disposers) dispose()
  assert.equal(removalStub.appended[0].removed, true, 'disposal must remove the stylesheet')
})

test('the launcher glyph renders at the size the launcher requests', () => {
  const { plugin, mount } = buildPlugin(async () => ({ ok: true, json: async () => READING }))
  const { registrations } = applyPlugin(plugin)
  const icons = registrations.find(entry => entry.options.name === 'miniProgram.icons')
  const view = mount(icons.component, { size: 28 })
  const svg = findAll(view.tree, node => node.type === 'svg')[0]
  assert.notEqual(svg, undefined)
  assert.equal(svg.props.width, 28)
  assert.equal(svg.props.height, 28)
  assert.equal(svg.props['aria-hidden'], 'true')
})

test('the content renders the idle hint, then a loading status, then the reading', async () => {
  const fetchRecorder = createFetchRecorder()
  const { plugin, mount } = buildPlugin(fetchRecorder.fetchImpl)
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const injected = content.options.inject()
  assert.deepEqual(Object.keys(injected), ['query'])
  const view = mount(content.component, { t: (key) => lookup(en, key), ...injected })

  const submit = () => findAll(view.tree, byData('data-weather-submit'))[0]
  const input = () => findAll(view.tree, byData('data-weather-input'))[0]

  // Idle: nothing typed, so the action is disabled and the hint explains what to do.
  assert.equal(submit().props.disabled, true)
  assert.equal(textOf(findAll(view.tree, byData('data-weather-hint'))[0]), en.empty)
  assert.equal(findAll(view.tree, byData('data-weather-result')).length, 0)

  input().props.onChange({ target: { value: 'Paris' } })
  assert.equal(submit().props.disabled, false)
  assert.equal(input().props.value, 'Paris')
  assert.equal(input().props['aria-label'], 'City')

  submit().props.onClick()
  assert.equal(textOf(findAll(view.tree, byData('data-weather-status'))[0]), `${en.loading}…`)
  assert.equal(submit().props.disabled, true, 'the action is disabled while the request runs')
  assert.equal(fetchRecorder.calls.length, 1)
  assert.equal(fetchRecorder.calls[0].url, '/test-dsh-program/api/weather?city=Paris')

  // A second submit while loading must not start another request.
  submit().props.onClick()
  assert.equal(fetchRecorder.calls.length, 1)

  fetchRecorder.pending[0].settle({ ok: true, json: async () => READING })
  await settle()

  const reading = findAll(view.tree, byData('data-weather-result'))[0]
  assert.notEqual(reading, undefined)
  assert.equal(textOf(findAll(view.tree, byData('data-weather-temperature'))[0]), '12°C')
  assert.equal(textOf(findAll(view.tree, byData('data-weather-description'))[0]), 'light rain')
  assert.equal(textOf(findAll(view.tree, byData('data-weather-source'))[0]), en.live)
  assert.match(textOf(reading), /Feels like/)
  assert.match(textOf(reading), /Humidity/)
  assert.match(textOf(reading), /Wind/)
  assert.equal(findAll(view.tree, byData('data-weather-status')).length, 0)
})

test('long unbroken city and description keep their complete text', async () => {
  // 390px wrapping is asserted by the stylesheet audit; here the text must survive
  // whole, with no truncation or ellipsis substituted for it.
  const longCity = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch'
  const longDescription = 'thunderstorm.with.rain.and.hail.and.unbroken.provider.wording'
  const fetchRecorder = createFetchRecorder()
  const { plugin, mount } = buildPlugin(fetchRecorder.fetchImpl)
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const view = mount(content.component, { t: (key) => lookup(en, key), ...content.options.inject() })

  findAll(view.tree, byData('data-weather-input'))[0].props.onChange({ target: { value: longCity } })
  findAll(view.tree, byData('data-weather-submit'))[0].props.onClick()
  fetchRecorder.pending[0].settle({
    ok: true,
    json: async () => ({ ...READING, city: longCity, country: 'GB', description: longDescription }),
  })
  await settle()

  const place = textOf(findAll(view.tree, byData('data-weather-city'))[0])
  assert.equal(place, `${longCity}, GB`, 'the whole city must reach the DOM')
  assert.equal(place.includes('…'), false, 'the city must not be truncated')
  assert.equal(textOf(findAll(view.tree, byData('data-weather-description'))[0]), longDescription)
  assert.equal(textOf(findAll(view.tree, byData('data-weather-temperature'))[0]), '12°C')
})

test('a failure renders localized copy, keeps the city, and retries it', async () => {
  const fetchRecorder = createFetchRecorder()
  const { plugin, mount } = buildPlugin(fetchRecorder.fetchImpl)
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const view = mount(content.component, { t: (key) => lookup(en, key), ...content.options.inject() })

  findAll(view.tree, byData('data-weather-input'))[0].props.onChange({ target: { value: 'Atlantis' } })
  findAll(view.tree, byData('data-weather-submit'))[0].props.onClick()
  fetchRecorder.pending[0].settle({ ok: false, status: 404, json: async () => ({ ok: false, code: 'CITY_NOT_FOUND', message: 'technical text' }) })
  await settle()

  const error = findAll(view.tree, byData('data-weather-error'))[0]
  assert.notEqual(error, undefined)
  assert.equal(textOf(error).includes(en['error.cityNotFound']), true)
  assert.equal(textOf(error).includes('technical text'), false, 'Host diagnostics must not become product copy')
  assert.equal(findAll(view.tree, byData('data-weather-input'))[0].props.value, 'Atlantis')

  const retryButton = findAll(view.tree, byData('data-weather-retry'))[0]
  assert.notEqual(retryButton, undefined)
  retryButton.props.onClick()
  assert.equal(fetchRecorder.calls.length, 2)
  assert.equal(fetchRecorder.calls[1].url, '/test-dsh-program/api/weather?city=Atlantis')
  assert.equal(textOf(findAll(view.tree, byData('data-weather-status'))[0]), `${en.loading}…`)
})

test('a missing-key failure surfaces the environment variable to set', async () => {
  const { plugin, mount } = buildPlugin(async () => ({
    ok: false,
    status: 401,
    json: async () => ({ ok: false, code: 'MISSING_API_KEY', message: 'technical text', details: { apiKeyEnv: 'WEATHER_API_KEY' } }),
  }))
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const view = mount(content.component, { t: (key) => lookup(en, key), ...content.options.inject() })

  findAll(view.tree, byData('data-weather-input'))[0].props.onChange({ target: { value: 'Paris' } })
  findAll(view.tree, byData('data-weather-submit'))[0].props.onClick()
  await settle()

  assert.equal(textOf(findAll(view.tree, byData('data-weather-error'))[0]).includes(en['error.missingApiKey']), true)
  assert.equal(textOf(findAll(view.tree, byData('data-weather-error-detail'))[0]), 'WEATHER_API_KEY')
})

test('an unreachable Host reports the network failure instead of throwing', async () => {
  const { plugin, mount } = buildPlugin(async () => { throw new TypeError('fetch failed') })
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const view = mount(content.component, { t: (key) => lookup(en, key), ...content.options.inject() })

  findAll(view.tree, byData('data-weather-input'))[0].props.onChange({ target: { value: 'Paris' } })
  findAll(view.tree, byData('data-weather-submit'))[0].props.onClick()
  await settle()

  assert.equal(textOf(findAll(view.tree, byData('data-weather-error'))[0]).includes(en['error.network']), true)
})

test('closing the dialog aborts the in-flight read', async () => {
  const fetchRecorder = createFetchRecorder()
  const { plugin, mount } = buildPlugin(fetchRecorder.fetchImpl)
  const { registrations } = applyPlugin(plugin)
  const content = registrations.find(entry => entry.options.name === 'miniProgram.content')
  const view = mount(content.component, { t: (key) => lookup(en, key), ...content.options.inject() })

  findAll(view.tree, byData('data-weather-input'))[0].props.onChange({ target: { value: 'Paris' } })
  findAll(view.tree, byData('data-weather-submit'))[0].props.onClick()
  assert.equal(fetchRecorder.calls[0].signal.aborted, false)

  view.unmount()
  assert.equal(fetchRecorder.calls[0].signal.aborted, true, 'unmounting must abort the pending host read')

  // A late answer after unmount must not touch the discarded component.
  fetchRecorder.pending[0].settle({ ok: true, json: async () => READING })
  await settle()
  assert.equal(fetchRecorder.calls.length, 1)
})
