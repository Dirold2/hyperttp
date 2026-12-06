# Changelog

## [0.8.1] - 2026-12-06

### Changed

- Update `@hyperttp/core` to `^3.1.5`, incorporating corrected server-role transport capability checks and consistent validation of fixed listener transports.
- Align minimum supported Bun, Deno, and Node.js versions with the project's CI runtime matrix.

### Testing

- Add HyperServer integration tests covering server-only and client-only fixed transports.
- Add regression coverage ensuring fixed REST + gRPC listeners require HTTP/2 support in the server role.

## [0.8.0] - 2026-12-06

### Performance

- Avoid a redundant body-options copy in `RequestBuilder.send()` and allocate normalized query records only when non-nullish values remain. Preserve fresh per-send options, query-array snapshots, and body-property semantics; isolated preparation improves, without a consistent end-to-end throughput gain.
- Normalize shortcut overloads directly in the shared executor, removing intermediate argument wrappers while preserving body overrides and cancellation-signal precedence.
- Index server routes by literal and parameter segments instead of scanning and sorting the full route table per request. Preserve path precedence, parameter decoding, and method-specific 405 responses; route registration now builds the index and caches the Allow header.

### Changed

- Use `hformen` for query-string and form-body serialization in the high-level request builder.
- Update Core to `^3.1.4`, REST to `^0.1.5`, `@hyperttp/types` to `^0.5.8`, and the built-in plugin dependencies; refresh development tooling and the dependency lockfile.
- Expand bilingual HyperClient JSDoc and update English/Russian documentation for transport selection, SHA-384 Content-Digest, cancellation, benchmarks, and release checks.

### Tooling

- Create a version tag only after all CI jobs pass on pushes to `main`, leaving existing tags unchanged.
- Add an explicit Node type reference for editor checks of tests importing `node:async_hooks`.

- Move the general test TypeScript configuration from `tests/tsconfig.json` to root-level `tsconfig.test.json`, retaining the separate HTTP/2 options check.
- Add isolated native signal-combination benchmarks and regression coverage for per-request composite signals and first-reason cancellation propagation from either parent.
- Bundle the Chromium smoke test as ESM and load it as a module script, allowing dependencies with top-level await without externalizing them or disabling crypto.

## [0.7.10] - 2026-11-27

### Added

- Added automatic HTTP/2 transport selection for REST and gRPC through the `http2: true` client option.
- Added a dedicated `d-esbuild` script for JavaScript minification.
- Added a `clean:maps` script to remove generated source maps from the distribution.

### Changed

- Updated `@hyperttp/core` from `^3.0.9` to `^3.1.2`.
- Reworked the build pipeline: clean `dist`, compile TypeScript, minify JavaScript, run `d-build`, and remove generated source maps.
- Simplified build configuration by separating compilation, minification, packaging, and cleanup into explicit steps.
- Refreshed `bun.lock` for the updated dependency tree.

## [0.7.9] - 2026-11-24

### Added

- Re-exported authentication APIs from `@hyperttp/auth`.
- Re-exported retry APIs from `@hyperttp/retry`.
- Re-exported HyperCore APIs from `@hyperttp/core`.
- Re-exported REST protocol APIs from `@hyperttp/protocol-rest`.
- Re-exported Node transport APIs from `@hyperttp/transport-node`.
- Exported `HyperClientError` and `TimeoutError` directly from the package root.
- Added a dedicated TypeScript configuration check for HTTP/2 client options.
- Added type coverage verifying that `HyperClientOptions` accepts `http2: true`.

### Changed

- Extended the `typecheck` script to include HTTP/2 option declarations.

## [0.7.8] - 2026-11-24

### Changed

- Updated `@hyperttp/core` from `^3.0.8` to `^3.0.9`.
- Restored the published npm dependency reference for `@hyperttp/core` instead of the temporary local workspace link.
- Refreshed `bun.lock`.

## [0.7.7] - 2026-11-24

### Changed

- Updated `@hyperttp/core` from `^3.0.7` to `^3.0.8`.
- Updated `@hyperttp/protocol-webrtc` from `^0.3.1` to `^0.3.2`.
- Refreshed `bun.lock` for the updated protocol and Core dependencies.

## [0.7.6] - 2026-11-24

### Added

- Added support for serving REST and one external protocol through a single HTTP/2 listener using `HyperServer`.
- Added the public gRPC server facade: `server.grpc.handle(...)`.
- Added the REST-only WebRTC server facade: `server.webrtc.signal(...)`.
- Added integration tests covering shared REST + gRPC and REST + WebRTC listeners.

### Changed

- Updated documentation to describe sharing a single listener between REST and an external protocol.

## [0.7.0] - 2026-11-03

### Added

- Added `client.server(port, options)` and `createServer(core, options)` with REST routing, inferred path parameters, typed application-owned services, wrapping middleware, 404/405 responses and explicit `start()` / `close()` lifecycle. Core remains responsible for listener and transport ownership.
- Automatically registered external retry support: eligible idempotent REST requests can retry transient failures and selected HTTP responses, with `Retry-After` and cancellation during backoff. Each attempt runs the Core plugin pipeline again.

### Changed

- Updated Core to `^3.0.2` and shared contracts to `@hyperttp/types@^0.5.0`.
- Updated auth, cache, crypto, interceptors, metrics, ratelimit, retry and serializer to `^3.0.0`; inflight and queue to `^3.0.1`; parser to `^3.0.2`. All plugins now resolve from npm without local file/link dependencies.
- Use canonical `HyperProtocolName` instead of deprecated `SenderProtocol` in the high-level client.
- Register retry through `createRetryPlugin()` for independent per-Core ownership, including derived clients.
- Cache and metrics observe final settlement; queue/inflight cleanup and followers use the final logical request outcome with compatible Core/plugins.
- Authenticated requests use conservative cache/inflight defaults, requiring a non-secret identity and explicit credential-free keys to opt in.
- Default metrics URL labels and operation keys omit query strings, fragments and URL userinfo.
- Clean `dist` before building so deleted sources cannot leave stale publication artifacts.
- Updated development dependencies and refreshed `bun.lock`.

### Fixed

- Preserve configured REST protocols, senders, receivers and `customSender` instead of replacing them during construction.
- Preserve plain-object custom transport identity during constructor/extend merging, enabling shared ownership and exactly-once closure.
- Generate valid public declarations for `server.rest.*` chaining by returning `HyperServer<Services>` rather than a nested polymorphic `this` type.
- Preserve repeated query parameters named `constructor`, `toString` and `__proto__` in prepared requests.
- Preserve repeated slashes inside paths; normalize only the host-prefix/path join.
- Skip null/undefined array query entries consistently while preserving `0`, `false` and empty strings.

### Testing

- Added coverage for retry policy/opt-out, protocol overrides, auth origin boundaries, credential-free cache keys and concurrent identity isolation.
- Added server routing/lifecycle tests, per-client plugin factory tests and transport ownership regressions.
- Verified installed tarball runtime behavior and strict TypeScript consumer declarations without `skipLibCheck`.

### Migration

- Eligible requests may execute more than once. Set `retry.enabled: false` for single-attempt behavior; `builtInPlugins: false` skips automatic plugins.
- Core 3 rejects implicit cross-Core stateful plugin reuse. Prefer `pluginFactories`; when deriving clients with explicit stateful `plugins`, provide fresh instances or replace the inherited list with `plugins: []`.
- Request digests use RFC 9530 `Content-Digest`, not `Digest`. Update server checks and HMAC `includeHeaders` accordingly.
- Built-in auth requires a non-empty `auth.allowedOrigins` allow-list. Use a stable, non-secret identity and explicit safe cache/inflight keys to enable authenticated reuse.
- Client auth/cache/retry do not automatically protect incoming server requests. Use server middleware or explicit server plugin hooks.
- Custom cache keys and metrics extractors remain application-controlled; secrets in URL paths are not automatically redacted.

## [0.6.2] - 2026-10-26

### Added

- Exposed namespaces for protocols configured through `protocols`, `senders`, `receivers`, or `customSender`, such as `client.webrtc` for a configured WebRTC protocol.

### Changed

- Updated `@hyperttp/core` ^2.0.4 → ^2.0.5.

### Fixed

- Reject configured protocol namespaces that conflict with the public `HyperClient` API instead of allowing them to overwrite client methods.

## [0.6.1] - 2026-10-22

### Added

- Added `HyperClient.listen()` to start a protocol server through the Core server lifecycle with typed protocol-specific listen options and handler. Calling it without `protocol` starts a REST server.

## [0.6.0] - 2026-10-20

### Added

- Added built-in authentication support through `@hyperttp/auth`. Configure `HyperClient` with `auth` to attach dynamic Bearer, Basic, or API-key credentials to outgoing requests.
- Added `getProtocolName()`, `getReceiverName()`, and `getSenderName()` for protocol introspection; each accepts an optional protocol identifier and defaults to `rest`.

### Changed

- Registered configured authentication before cache and inflight plugins so non-secret auth identities can partition cache and request-deduplication keys.
- Updated runtime dependencies: `@hyperttp/auth` ^1.0.0, `@hyperttp/cache` ^2.0.1 → ^2.0.3, `@hyperttp/core` ^2.0.3 → ^2.0.4, and `@hyperttp/inflight` ^2.0.0 → ^2.0.2.
- Updated development dependencies: `@vitest/coverage-v8` and `vitest` ^5.0.4 → ^5.0.5, `oxfmt` ^0.73.0 → ^0.74.0, and `oxlint` ^1.88.0 → ^1.89.0.

### Fixed

- Resolved protocol registration typing against `@hyperttp/core` 2.0.4 without weakening the protocol type contract.

## [0.5.6] - 2026-10-14

### Changed

- Updated runtime dependencies: `@hyperttp/core` ^2.0.1 → ^2.0.3 and `@hyperttp/types` ^0.3.0 → ^0.4.2.
- Updated development dependencies: `@types/node` ^26.4.0 → ^26.6.5, `@vitest/coverage-v8` and `vitest` ^4.1.11 → ^5.0.4, `chalk` ^6.0.0 → ^6.0.1, `oxfmt` ^0.65.0 → ^0.73.0, `oxlint` ^1.80.0 → ^1.88.0, and `tsx` ^4.23.13 → ^4.23.15.
- Added `lock:bun` and updated `dist` to synchronize both Bun and Deno lockfiles before packaging.
- Refreshed `bun.lock` for the updated dependency tree.

## [0.5.5] - 2026-08-29

### Changed

- Added the built-in `withCrypto()` plugin, which adds a SHA-256 `Digest` header to requests with a body.
- `HyperClient.extend()` now deep-merges nested plugin configuration.
- Consolidated shortcut-method option and response-type argument normalization.
- Added typed direct `AbortSignal` overloads for all shortcut methods.

### Fixed

- Preserved `options.body` when no separate shortcut-method body argument is provided.
- Combined shortcut-method and request-option cancellation signals with `AbortSignal.any()`.
- Preserved direct `AbortSignal` arguments in `get()` and `delete()`.
- Allowed exposed protocol namespaces to be redefined at runtime.

## [0.5.4] - 2026-08-27

### Changed

- Removed the project's direct `undici` and `@hyperttp/transport-undici` dependency.

## [0.5.3] - 2026-08-26

### Changed

- Updated `@hyperttp/cache` ^2.0.0 → ^2.0.1 and removed the project's direct `hcacher` dependency.

## [0.5.2] - 2026-08-25

### Fixed

- Fixed Node.js ESM interop with both CommonJS and ESM releases of `@hyperttp/ratelimit`.

## [0.5.1] - 2026-08-24

### Added

- Added `baseURL` support for relative URLs used by `HyperClient` shortcuts and `RequestBuilder`.
- Exported public client, transport, response, REST request, method, and response-format types from the package root.

### Changed

- **Breaking:** `UrlExtractor.extractId()` now returns string IDs by default. Pass `castNumbers: true` to convert safe decimal values while preserving leading-zero and unsafe integer identifiers as strings.
- `Request` and `PreparedRequest` are deprecated in favor of `HyperClient.request()` and `RequestBuilder`.
- Streaming responses are now typed as async-iterable byte streams.
- `HyperClient.extend()` now deep-merges retry options and preserves an explicitly injected transport.

### Fixed

- Forwarded `RequestBuilder` query parameters through the REST protocol so relative URLs no longer lose query values.
- Omitted request bodies from GET and HEAD `RequestInit` objects.
- Deep-cloned structured-cloneable request body, query, header, and metadata values in `Request.clone()` and `Request.withQuery()`.
- Preserved REST options such as redirect settings and request signals across shortcut, HEAD, and stream dispatch paths.
- Forwarded configured interceptor and queue options to their built-in plugins.

- Aligned CI and package metadata with Undici 8's Node.js 22.19.0 minimum.
- Corrected Bun/Deno/package smoke-test client references and browser bundling of optional Node imports.

### Testing

- Added GitHub Actions coverage for quality checks, supported Node.js versions, Bun, Deno,
  browser bundling, and installed-package smoke tests.

- Replaced the fixed test server port with an OS-assigned ephemeral port shared through Vitest `provide`/`inject`.
- Added TypeScript checking, linting, and formatting for tests and strengthened query, stream, transport, retry, clone, and URL extraction coverage.

All notable changes to this project will be documented in this file.

### Documentation

- Reworked the English and Russian READMEs around task-oriented Axios-like usage, request and
  response semantics, migration guidance, lifecycle, streaming, and an objective comparison with
  Fetch, Axios, Ky, ofetch, and Got.

## [0.5.0] - 2026-08-23

### Added

- Added protocol namespaces backed by HyperCore v2, including the REST request pipeline.
- Added `builtInPlugins: false` to disable automatic registration of interceptors, serializer, metrics, inflight deduplication, cache, rate limiter, queue, and parser plugins while keeping REST and manually registered plugins available.
- Added `responseConverter: false` to disable only the built-in response parser.
- Added `@hyperttp/transport-undici` to the `hyperttp` distribution for automatic optimized transport selection on Node.js.

### Changed

- **Breaking:** Migrated HyperClient and its built-in plugins to the Core v2 universal request/response envelope (`SendRequest`, `UniversalResponse`, and `RequestContext`).
- **Breaking:** Request data now uses protocol-specific `input` and per-request `metadata`; response payloads use `data` instead of the legacy HTTP-only request and response fields.
- Updated built-in plugin packages to their protocol-neutral Core v2 implementations and `@hyperttp/types` `^0.3.0`.
- Automatic built-in plugin registration can now be skipped as a group; parser registration is skipped independently when `responseConverter` is `false`.

### Performance

- Avoided disabled parser hook registration and added an all-built-ins-off mode for latency-sensitive clients and benchmark isolation.
- Reduced response parsing overhead through the parser's already-converted-data fast path.
- Reached 18.26K median RPS in the Node.js v26.7.0 UndiciTransport benchmark, 28.9% above `hyperttp@0.4.16` (14.16K RPS); `hyperttp@0.5.0` remained 26.7% below raw `undici` in the same run.

### Migration

- Replace legacy request fields such as `method` and `body` with the appropriate protocol `input`.
- Replace response access through `body` with `data`.
- Move per-request options from legacy `meta` fields to `metadata`.

## [0.4.16] - 2026-07-19

### Changed

- Updated `@hyperttp/cache` ^1.1.6 → ^1.2.0
- Updated `@hyperttp/parser` ^1.1.8 → ^1.2.0

## [0.4.15] - 2026-07-19

### Fixed

- **`_buildRequest` (Hot Path Optimization):** Implemented a zero-allocation fast path for clean `RequestInterface` objects. The engine now safely bypasses object recreation, legacy query string parsing, and `meta` shallow copying when the URL is already finalized and the `responseType` matches. Reduces temporary object generation from ~4 to ~1 per request.
- **`RequestBuilder.send()` Pipeline:** Optimized execution flow by routing the internal dispatch directly to the private `_execute` method, eliminating the redundant double-pass wrapper overhead (`client.get/post` → `_execute` → `_buildRequest`).
- **Memory Allocation in Method Resolution:** Replaced the array-literal `.includes()` call for tracking HTTP methods with body payloads (`hasBody`) with explicit string comparisons, eliminating the creation of 200k+ temporary arrays under high concurrency.
- **`meta` Allocation Overhead:** Swapped out `Object.assign` and temporary object literal configurations for direct in-place property mutations on the fast path when updating `req.meta.responseType`.

### Performance Impact

- **Garbage Collector Relief:** Drastic reduction in V8 Young Generation (Scavenge) GC churn under intensive local load.
- **Latency Stability:** Narrowed down the `p99` latency tail by smoothing out unexpected GC pauses during micro-allocations.

## [0.4.14] - 2026-07-18

### Changed

- Updated `@hyperttp/core` ^1.5.4 → ^1.5.5

## [0.4.13] - 2026-07-18

### Changed

- Updated `@hyperttp/core` ^1.5.3 → ^1.5.4

## [0.4.12] - 2026-06-22

### Changed

- Dependency updates: `@hyperttp/core` ^1.5.0 → ^1.5.3, `@hyperttp/types` ^0.2.4 → ^0.2.5
- Dev dependency updates: TypeScript ^6.0.3 → ^7.0.2, Vitest ^4.1.9 → ^4.1.10, oxfmt ^0.56.0 → ^0.59.0, oxlint ^1.71.0 → ^1.74.0, tsx ^4.22.4 → ^4.23.1, @types/node ^26.0.0 → ^26.1.1
- Removed `@vitest/ui` from devDependencies
- README.md and `lang/ru/README.md` refactored

## [0.4.11] - 2026-06-22

### Fixed

- `HyperClient._buildRequest` no longer duplicates query parameters when a `Request`/`PreparedRequest` object is passed. `Request.buildURL()` already bakes query params into the URL via the `url` getter, but `_buildRequest` was also reading `getQuery()` and appending them again, producing malformed URLs like `?ts=a&sign=b?ts=a&sign=b`. Added a guard — query appending is skipped for objects that have a `getURL` method (i.e., `Request`-like).

## [0.4.10] - 2026-06-22

### Added

- `HyperClient.request(url)` method — returns a `RequestBuilder` instance for fluent chainable API (`client.request(url).get().send()`)
- `RequestBuilder` is now publicly exported from the package entry point (`import { RequestBuilder } from "hyperttp"`)
- Test suite: 50 tests covering HyperClient, RequestBuilder, Request, UrlExtractor, and query utilities

### Fixed

- Removed `withSerializer` from pre-wired plugins (serialization moved to `@hyperttp/core`)
- Eliminated `any` types in `Request.ts`: `_meta`, constructor, and `meta` getter now use `Record<string, unknown>`
- Replaced unsafe `(this._engine as unknown as IHyperCore)` casts with a proper `HyperCoreEngine` interface
- Extracted duplicated query parameter encoding into shared `appendQueryToUrl()` utility
- Removed unused `IHyperCore` import from `HyperClient.ts`

### Changed

- Build: esbuild minify added after tsc — JS size reduced from 48KB to 11.6KB (gzip: 12.7KB → 4.9KB)

## [0.4.9] - 2026-06-??

- Various stability improvements and dependency updates

## Unreleased — server facade

- Added HyperClient.server(port, options), REST routes, typed path parameters/services, middleware and explicit start/close lifecycle. Server lifecycle hooks remain owned by @hyperttp/core.
