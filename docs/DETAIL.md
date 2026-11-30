# Weather mini program

A mini program for the mobile Web client: type a city, read its current weather inside the mini program dialog.

## What it registers

The bundle contributes both halves of one mini program under the business id `test-dsh-program`:

- roster metadata registered on `miniProgramRegistry` with the localized name and `order: 10`;
- a keyed entry in `miniProgram.icons` with `key: 'test-dsh-program'`, the launcher tile glyph;
- a keyed entry in `miniProgram.content` with `key: 'test-dsh-program'`, which the overlay renders.

Because every part shares that id, the tile always opens its own content and never an empty card. The bundle registers nothing else: no tool, no prompt, no session event, and no other plugin's service.

## How a request flows

1. The Client sends `GET /test-dsh-program/api/weather?city=<name>` to the Host it was served from. The browser half never sees a provider key.
2. The Host resolves the key from `config.apiKey`, then from the environment variable named by `config.apiKeyEnv`, and calls the configured provider endpoint over HTTPS with redirects refused.
3. The Host answers a small JSON body with the current conditions, or `{ ok: false, code }` on failure.
4. The Client renders the result, or localized copy for that code, and keeps the entered city so a retry costs one tap.

## Configuration

| Field | Default | Purpose |
| --- | --- | --- |
| `apiKey` | empty | Provider key. Read only in the Host process. |
| `apiKeyEnv` | `WEATHER_API_KEY` | Environment variable read when `apiKey` is empty. |
| `endpoint` | OpenWeather current-weather endpoint | Absolute URL. HTTPS is required; plain HTTP is accepted only for a loopback address, which is how a local test server is used. |
| `units` | `metric` | `metric` or `imperial`; the Client localizes the unit symbols. |
| `lang` | `en` | Provider language for the condition description. |
| `timeoutMs` | `8000` | Upstream request timeout. |
| `cacheMs` | `60000` | Reuse a successful reading for this long; `0` disables caching. |
| `allowRemote` | `false` | Allow requests whose `Host` header is not loopback. |

With no key configured the route answers `MISSING_API_KEY` and the dialog says so, naming the environment variable to set.

The key never reaches the browser. `apiKey` is a `role('secret')` Config field, so settings redaction removes it from a described or dumped configuration, and no field is `volatile`, so the Client config projection has nothing to sync. The only place the key is used is the upstream request URL. It is never returned in a response body, written to a log, or included in an error message — including the chained cause, which is redacted before it is attached.

A credentialed request is sent with `redirect: 'error'`: a 3xx from the provider is a failure, not a hop, so the key-bearing URL is never forwarded to another origin.

## Lifecycle

One effect owns both the route and the handler. Disposal unregisters the route first, so the server admits no new request, and then closes the handler, which aborts every upstream request this instance already accepted and resolves only after they have settled. A read that finishes after that point publishes no response, no cache entry, and no log line.

## Limitations

- Only current conditions; there is no forecast, geocoding, or multi-day view.
- The provider payload is OpenWeather's current-weather document. A different provider needs a different `endpoint` **and** a parser change.
- No real provider was contacted while this bundle was authored: the tests use a stub server, real loopback servers for the redirect case, and a test key. The provider request path is therefore not yet verified against the live service.
- The icon and the glyph follow the drawing rules but received no designer review.

## Provenance

The repository `belowthetree/test-dsh-program` was empty (no commits, no branches, no tags) when this bundle was authored. Its contents were written here, not by the repository owner, and remain uncommitted.
