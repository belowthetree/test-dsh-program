/**
 * Host half of the weather mini program.
 *
 * The plugin owns one same-origin route; the browser face calls it and renders the
 * result. The provider key stays here, so no Client code path can read it.
 * @module test-dsh-program
 */

import { Config } from './src/host/config.js'
import { createWeatherHandler } from './src/host/handler.js'
import { ROUTE, validateEndpoint } from './src/host/weather.js'

export { Config }

/** Plugin name reported by the Loader. */
export const name = 'test-dsh-program'

/** The route carrier this plugin registers on. */
export const inject = ['webServer']

/**
 * Register the weather route for this row.
 *
 * One effect owns the route and the handler's lifetime. Its async disposer removes
 * the route first, so no new request can be admitted, and then awaits `close()`,
 * which aborts and drains the upstream work this instance already accepted. Cordis
 * awaits an effect's async disposer during unload, so the fiber stays unloading
 * until that work has finished.
 * @param ctx - Host plugin context.
 * @param config - the row's validated config.
 * @throws {Error} when the configured endpoint is not an acceptable URL.
 */
export function apply(ctx, config) {
  // A misconfigured endpoint fails at activation instead of on the first request.
  validateEndpoint(config.endpoint)
  const weather = createWeatherHandler({ config, logger: ctx.logger })
  ctx.effect(() => {
    const unregister = ctx.webServer.register({ kind: 'exact', path: ROUTE, handler: weather.handler })
    return async () => {
      unregister()
      await weather.close()
    }
  }, `test-dsh-program: ${ROUTE}`)
}
