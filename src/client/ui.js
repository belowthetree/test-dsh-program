/**
 * Browser half of the weather mini program.
 *
 * The half registers the two mini program slots under one business id: a launcher
 * row and the content it opens. Build output wraps this factory into the
 * `__ModuleLoader__` module table, so React and the primitives arrive as
 * arguments instead of imports.
 * @module test-dsh-program/client/ui
 */

/** Stylesheet for this mini program. Only theme tokens carry color. */
export const STYLES = `
.tdp-weather { box-sizing: border-box; display: flex; flex: 1; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; width: 100%; overflow-y: auto; padding: 16px; padding-block-start: calc(16px + var(--dsh-mini-program-close-clearance, 52px)); padding-block-end: 24px; }
.tdp-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.tdp-label { color: var(--dsw-alias-label-secondary); min-width: 0; overflow-wrap: anywhere; }
.tdp-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.tdp-hint { color: var(--dsw-alias-label-secondary); min-width: 0; overflow-wrap: anywhere; }
.tdp-status { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--dsw-alias-label-secondary); }
.tdp-error { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.tdp-error-text { color: var(--dsw-alias-state-error-primary); min-width: 0; overflow-wrap: anywhere; }
.tdp-error-detail { color: var(--dsw-alias-label-secondary); min-width: 0; overflow-wrap: anywhere; }
.tdp-result { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.tdp-headline { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; min-width: 0; }
.tdp-temperature { flex: none; font-size: 32px; font-weight: 500; line-height: 1; color: var(--dsw-alias-label-primary); }
.tdp-description { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
.tdp-place { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); font-weight: 500; }
.tdp-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; min-width: 0; }
.tdp-meta-row { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tdp-meta-label { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
.tdp-meta-value { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); }
.tdp-source { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
`

/** Failure code to dictionary entry, so an unknown code still renders localized copy. */
const ERROR_KEY = {
  CITY_NOT_FOUND: 'cityNotFound',
  FORBIDDEN: 'forbidden',
  INVALID_API_KEY: 'invalidApiKey',
  INVALID_CITY: 'invalidCity',
  INVALID_RESPONSE: 'invalidResponse',
  METHOD_NOT_ALLOWED: 'methodNotAllowed',
  MISSING_API_KEY: 'missingApiKey',
  NETWORK: 'network',
  RATE_LIMITED: 'rateLimited',
  UPSTREAM_ERROR: 'upstreamError',
  UPSTREAM_TIMEOUT: 'upstreamTimeout',
  UPSTREAM_UNAVAILABLE: 'upstreamUnavailable',
}

/**
 * Create the browser plugin bound to its runtime surface.
 * @param deps - React, the UI primitives, and the fetch implementation to use.
 * @returns the plugin object with its `inject` declaration and `apply`.
 */
export function createMiniProgram(deps) {
  const React = deps.React
  const Button = deps.primitives.Button
  const Input = deps.primitives.Input
  const StateDot = deps.primitives.StateDot
  const fetchImpl = deps.fetchImpl

  /**
   * Render a 16px sun-and-cloud glyph in the inherited color.
   * @param props - optional `size` override in CSS pixels.
   * @returns the SVG element.
   */
  function WeatherGlyph(props) {
    const size = props?.size ?? 16
    return React.createElement('svg', {
      width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
    React.createElement('circle', { cx: 5.2, cy: 5.4, r: 2.1 }),
    React.createElement('path', { d: 'M5.2 1.4v-.9M1.9 5.4H1M2.9 3.1 2.3 2.5M7.5 3.1l.6-.6' }),
    React.createElement('path', { d: 'M6.4 12.6h5.8a2.1 2.1 0 0 0 .2-4.2 3.1 3.1 0 0 0-5.9-.6 2.4 2.4 0 0 0-.1 4.8Z' }))
  }

  /**
   * Ask the Host for one city's weather.
   * @param city - the city to query.
   * @param signal - aborts the read when the dialog closes.
   * @returns the normalized outcome; it never rejects, so an aborted read stays silent.
   */
  async function query(city, signal) {
    let response
    try {
      response = await fetchImpl(queryUrl(city), {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
        signal,
      })
    } catch (error) {
      return { ok: false, error: { code: 'NETWORK' } }
    }
    let payload
    try {
      payload = await response.json()
    } catch (error) {
      return { ok: false, error: { code: 'INVALID_RESPONSE' } }
    }
    return readResponse(payload)
  }

  /**
   * Render the unit suffix the Host reported, localized rather than echoed.
   * @param t - the namespace translator.
   * @param units - `metric` or `imperial`.
   * @returns the temperature symbol.
   */
  function temperatureUnit(t, units) {
    return units === 'imperial' ? t('units.fahrenheit') : t('units.celsius')
  }

  /**
   * Render the wind unit the Host reported, localized rather than echoed.
   * @param t - the namespace translator.
   * @param units - `metric` or `imperial`.
   * @returns the wind speed symbol.
   */
  function windUnit(t, units) {
    return units === 'imperial' ? t('windUnits.imperial') : t('windUnits.metric')
  }

  /**
   * Render one metadata row.
   * @param props - the localized label and the already-formatted value.
   * @returns the row element.
   */
  function MetaRow(props) {
    return React.createElement('div', { className: 'tdp-meta-row' },
      React.createElement('span', { className: 'tdp-meta-label' }, props.label),
      React.createElement('span', { className: 'tdp-meta-value' }, props.value))
  }

  /**
   * The mini program body: city entry, loading, result, and failure states.
   * @param props - framework shares plus this entry's `t` and `query` callback.
   * @returns the content element.
   */
  function WeatherContent({ t, query: ask }) {
    const [state, setState] = React.useState(INITIAL_STATE)
    const controller = React.useRef(null)

    React.useEffect(() => () => {
      // Leaving the dialog drops the in-flight read instead of letting it land later.
      if (controller.current !== null) controller.current.abort()
    }, [])

    const start = (next) => {
      // A rejected transition returns the same state object, so a second submit
      // while loading and an empty input both change nothing.
      if (next === state) return
      setState(next)
      const active = new AbortController()
      controller.current = active
      ask(next.lastQuery, active.signal).then(outcome => {
        if (active.signal.aborted) return
        setState(current => {
          if (current.phase !== 'loading') return current
          return outcome.ok ? acceptResult(current, outcome.result) : acceptError(current, outcome.error)
        })
      })
    }

    const submit = () => start(beginSubmit(state))
    const onRetry = () => start(retry(state))

    const loading = state.phase === 'loading'
    const result = state.result

    return React.createElement('div', { className: 'tdp-weather', 'data-weather-root': '' },
      React.createElement('div', { className: 'tdp-field' },
        React.createElement('label', { className: 'tdp-label', htmlFor: 'tdp-city' }, t('cityLabel')),
        React.createElement(Input, {
          id: 'tdp-city',
          value: state.city,
          placeholder: t('cityPlaceholder'),
          'aria-label': t('cityLabel'),
          'data-modal-autofocus': '',
          'data-weather-input': '',
          autoComplete: 'off',
          onChange: event => { setState(current => setCity(current, event.target.value)) },
          onKeyDown: event => { if (event.key === 'Enter') submit() },
        })),
      React.createElement('div', { className: 'tdp-controls' },
        React.createElement(Button, {
          variant: 'primary', size: 'sm', disabled: !canSubmit(state), onClick: submit, 'data-weather-submit': '',
        }, t('submit'))),
      loading
        ? React.createElement('div', { className: 'tdp-status', 'data-weather-status': '', 'aria-live': 'polite' },
          React.createElement(StateDot, { state: 'ongoing' }),
          React.createElement('span', null, `${t('loading')}…`))
        : null,
      state.error !== null
        ? React.createElement('div', { className: 'tdp-error', 'data-weather-error': '', role: 'alert' },
          React.createElement('span', { className: 'tdp-error-text' },
            t(`error.${ERROR_KEY[state.error.code] ?? 'unknown'}`)),
          state.error.details?.apiKeyEnv !== undefined
            ? React.createElement('code', { className: 'tdp-error-detail', 'data-weather-error-detail': '' }, state.error.details.apiKeyEnv)
            : null,
          React.createElement(Button, {
            variant: 'outline', size: 'sm', onClick: onRetry, disabled: loading, 'data-weather-retry': '',
          }, t('retry')))
        : null,
      result !== null
        ? React.createElement('section', { className: 'tdp-result', 'data-weather-result': '', 'aria-label': t('title') },
          React.createElement('div', { className: 'tdp-place', 'data-weather-city': '' },
            result.country === undefined ? result.city : `${result.city}, ${result.country}`),
          React.createElement('div', { className: 'tdp-headline' },
            React.createElement('span', { className: 'tdp-temperature', 'data-weather-temperature': '' },
              `${Math.round(result.temperature)}${temperatureUnit(t, result.units)}`),
            React.createElement('span', { className: 'tdp-description', 'data-weather-description': '' },
              result.description)),
          React.createElement('div', { className: 'tdp-meta' },
            React.createElement(MetaRow, {
              label: t('feelsLike'),
              value: `${Math.round(result.feelsLike)}${temperatureUnit(t, result.units)}`,
            }),
            React.createElement(MetaRow, {
              label: t('humidity'),
              value: `${Math.round(result.humidity)}%`,
            }),
            React.createElement(MetaRow, {
              label: t('wind'),
              value: `${Math.round(result.windSpeed)} ${windUnit(t, result.units)}`,
            }),
            React.createElement(MetaRow, { label: t('updated'), value: result.fetchedAt })),
          React.createElement('span', { className: 'tdp-source', 'data-weather-source': '' },
            result.source === 'cache' ? t('cached') : t('live')))
        : null,
      state.phase === 'idle' && state.error === null
        ? React.createElement('p', { className: 'tdp-hint', 'data-weather-hint': '' }, t('empty'))
        : null)
  }

  return {
    inject: ['slots', 'locale', 'miniProgramRegistry'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(LOCALE_NS, { en, zh }), 'test-dsh-program: dictionaries')
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'test-dsh-program'
        style.textContent = STYLES
        document.head.append(style)
        return () => { style.remove() }
      }, 'test-dsh-program: styles')
      // Metadata, glyph, and content share one business id: the launcher builds
      // its tile from the registry roster and opens this content entry by id.
      ctx.effect(() => ctx.miniProgramRegistry.register({
        id: BUSINESS_ID,
        name: { en: en.app, zh: zh.app },
        order: 10,
      }), 'test-dsh-program: roster')
      ctx.slots.inject('miniProgram.icons', () => ctx.slots.register({
        name: 'miniProgram.icons', key: BUSINESS_ID, locale: LOCALE_NS,
      }, WeatherGlyph))
      ctx.slots.inject('miniProgram.content', () => ctx.slots.register({
        name: 'miniProgram.content', key: BUSINESS_ID, locale: LOCALE_NS,
        inject: () => ({ query }),
      }, WeatherContent))
    },
  }
}
