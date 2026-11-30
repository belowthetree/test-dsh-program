# test-dsh-program

A DeepSeek Harness mini program bundle that shows the current weather for a city on the mobile Web client.

The bundle has a Host half and a browser half:

- **Host** — one same-origin route, `GET /test-dsh-program/api/weather?city=<name>`. It resolves the provider key, calls the provider over HTTPS, caches the reading briefly, and answers a small JSON body. The key never reaches the browser, responses, or logs.
- **Client** — one business id: roster metadata on `miniProgramRegistry` (localized name and order), the launcher glyph in `miniProgram.icons`, and the dialog body in `miniProgram.content`.

## Install

Install the packed tarball through **Plugins** in the client sidebar (package name, tarball, or local path). The Host installs it into the profile and the browser half reaches open pages through client HMR.

The package has no runtime dependencies, so installation needs no registry access for this plugin's own tree.

## Configure

Set a provider key either way:

- `config.apiKey` in the plugin row, or
- the environment variable named by `config.apiKeyEnv` (default `WEATHER_API_KEY`) in the Host process.

`apiKey` is declared `role('secret')` in the Config schema, so DSH settings redaction drops it and the Client config projection drops it as well. No field is `volatile`, so the projection has nothing to sync at all: no config value reaches the browser.

Every other field — `endpoint`, `units`, `lang`, `timeoutMs`, `cacheMs`, `allowRemote` — is described in [`docs/DETAIL.md`](docs/DETAIL.md). The default endpoint is OpenWeather's current-weather API.

### Verifying without a real provider key

Point `endpoint` at a local stub server. Plain HTTP is accepted for a loopback address precisely for this case:

```yaml
endpoint: http://127.0.0.1:8787/data/2.5/weather
apiKey: test-key
units: metric
```

The stub must answer OpenWeather's current-weather document (`main.temp`, `main.feels_like`, `main.humidity`, `weather[0].description`, optional `wind.speed` and `sys.country`). This proves the install, route, failure, and render paths; it does **not** prove the live provider integration.

## Layout

```
index.js              Host plugin: apply, inject, Config
src/host/config.js    Schemastery Config and key resolution
src/host/weather.js   Endpoint validation, upstream request, payload parsing, redaction
src/host/handler.js   Route handler: guards, cache, classified failures
src/client/state.js   Pure client state machine
src/client/locales.js en/zh UI dictionaries
src/client/ui.js      Slot registrations and the dialog component
client.js             Generated browser artifact (do not edit)
scripts/              Build, syntax check, static audit
locale/{en,zh}.json   Plugin Manager title, description, and detail document
```

## Develop

```sh
npm run build       # regenerate client.js from src/client/*.js
npm test            # node --test over tests/
npm run typecheck   # parse every shipped file
npm run lint        # static audit: manifest, files coverage, pairing, locale parity, colors, weights, icon
npm run check       # lint + typecheck + test + build
```

`client.js` is generated: edit `src/client/*.js` and run `npm run build`. The audit fails when the shipped artifact and its sources disagree.

One test cross-checks the real `redactSecrets` implementation from a built DSH settings package. It is opt-in so this package assumes no checkout path:

```sh
DSH_SETTINGS_BUNDLE=<path to @deepseek-ai/dsh-settings>/lib/index.js npm test
```

Without the variable that case is skipped with an explicit reason; when it is set, a bundle that cannot be loaded fails the test instead of skipping.

The Host half imports two packages DSH ships with its installation — `@deepseek-ai/schemastery` (the Config schema) and `@deepseek-ai/dsh-error` (`HarnessError`). The manifest therefore declares no `dependencies`, `peerDependencies`, or `optionalDependencies`: nothing is fetched at install time, and no version range can block installation. A local checkout has to make both importable (for example with a `pnpm link` or a junction under `node_modules`) before `npm test` runs; a real DSH installation resolves them for an installed bundle.

## Limitations

- Current conditions only. No forecast, geocoding, or multi-day view.
- The payload parser is OpenWeather-specific.
- The live provider path has not been exercised: tests use a stub, real loopback servers, and a test key.
- The icon and the launcher glyph follow the drawing rules but received no designer review.

## Provenance

The repository `belowthetree/test-dsh-program` was empty — no commits, branches, or tags — when this bundle was authored. Its contents were written here and remain uncommitted; they are not the repository owner's work.
