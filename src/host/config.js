/**
 * Config schema and API-key resolution for the weather Host half.
 *
 * `Config` is the Schemastery schema the Cordis Loader validates at activation.
 * `apiKey` carries `role('secret')`, which is the single fact both consumers read:
 * DSH settings redaction drops the field, and the Client config projection drops it
 * as well. No field is `volatile`, so the projection has nothing to sync and no
 * config value reaches the browser face.
 * @module test-dsh-program/host/config
 */

import z from '@deepseek-ai/schemastery'

/** Upstream provider used when the row configures no endpoint. */
export const DEFAULT_ENDPOINT = 'https://api.openweathermap.org/data/2.5/weather'

/** Environment variable consulted when the row configures no `apiKey` value. */
export const DEFAULT_API_KEY_ENV = 'WEATHER_API_KEY'

/** The row's config schema; every field has a default so a bare row activates. */
export const Config = z.object({
  /** Provider key. Host-only: `role('secret')` keeps it out of settings dumps and the browser. */
  apiKey: z.string().role('secret').default(''),
  /** Environment variable read when `apiKey` is empty. */
  apiKeyEnv: z.string().role('credential-ref').min(1).default(DEFAULT_API_KEY_ENV),
  /** Absolute provider endpoint. HTTPS, or plain HTTP for a loopback test server. */
  endpoint: z.string().min(1).default(DEFAULT_ENDPOINT),
  /** Provider unit system; the Client localizes the symbols. */
  units: z.union([z.const('metric'), z.const('imperial')]).default('metric'),
  /** Provider language for the condition description. */
  lang: z.string().min(1).default('en'),
  /** Upstream request timeout in milliseconds. */
  timeoutMs: z.number().step(1).min(1).max(60_000).default(8_000),
  /** How long a successful reading is reused; `0` disables caching. */
  cacheMs: z.number().step(1).min(0).max(600_000).default(60_000),
  /** Allow requests whose `Host` header is not loopback. */
  allowRemote: z.boolean().default(false),
})

/** Every field's default, resolved by the schema itself. */
export const DEFAULTS = Object.freeze(Config({}))

/**
 * Resolve the provider key from the row config, then the environment.
 *
 * The secret stays inside the Host process: it is returned to the caller only so
 * the same process can attach it to the upstream request.
 * @param config - the validated config.
 * @param env - environment mapping read when `config.apiKey` is empty; defaults to `process.env`.
 * @returns the non-empty key, or `undefined` when neither source supplies one.
 */
export function resolveApiKey(config, env = process.env) {
  const inline = config.apiKey.trim()
  if (inline.length > 0) return inline
  const fromEnv = env?.[config.apiKeyEnv]
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return fromEnv.trim()
  return undefined
}
