# Hyperttp public API benchmark

## Reproduce

```sh
node scripts/bench-all.mjs
BENCH_GROUP=client BENCH_CASE=combined-signals BENCH_ROUNDS=5 node scripts/bench-all.mjs
BENCH_GROUP=server BENCH_CASE=table- BENCH_OUTPUT=server-results.json node scripts/bench-all.mjs
BENCH_LIST=1 node scripts/bench-all.mjs
```

Run from the package root with installed dependencies. No network or additional dependencies are used. `BENCH_GROUP` accepts `request`, `client`, `builder`, `server`, or `all`. `BENCH_CASE` is a case-sensitive substring. `BENCH_ITERATIONS`, `BENCH_ROUNDS`, and `BENCH_WARMUP` override defaults (50000 / 3 / 1000). Cases can cap iterations at 1000 for lifecycle/error paths. `BENCH_OUTPUT` writes raw JSON, including individual rounds.

## Rejected shortcut-options reuse experiment

A production experiment reused shortcut-owned options inside the request executor instead of copying them again. It added a private executor and an ownership flag. The experiment was removed: the measurements did not demonstrate a consistent throughput or allocation benefit sufficient to justify the extra production path. Earlier shortcut normalization, RequestBuilder, and route-index changes remain.

Node v26.13.1, Linux x64; 100000 iterations, 5 rounds, 10000 warmup operations, sequential isolated processes and a fixed in-memory transport. Medians below compare the same cases/settings; sampled B/op remains a statistical estimate.

| Scenario              | Before ops/s | Experiment ops/s | Before sampled B/op | Experiment sampled B/op |
| --------------------- | -----------: | ---------------: | ------------------: | ----------------------: |
| GET bare, options     |       771695 |           762828 |                2447 |                    2485 |
| POST bare, options    |       515933 |           511898 |                2627 |                    2591 |
| GET full, options     |       515427 |           498499 |                2977 |                    2977 |
| POST full, options    |       149459 |           153469 |                5544 |                    5561 |
| POST bare, no options |       561072 |           571406 |                2395 |                    2459 |
| POST full, no options |       188860 |           189201 |                4826 |                    4860 |

Raw results: `bench-dispatch-options-before.json`, `bench-dispatch-options-after.json`, `bench-dispatch-post-before.json`, and `bench-dispatch-post-after.json`. The after files describe the rejected experiment, **not the final source**.

```sh
BENCH_GROUP=client BENCH_CASE=options/fixed-transport BENCH_ITERATIONS=100000 BENCH_ROUNDS=5 BENCH_WARMUP=10000 BENCH_OUTPUT=scripts/bench-dispatch-options-after.json node scripts/bench-all.mjs
BENCH_GROUP=client BENCH_CASE=HyperClient.post/ BENCH_ITERATIONS=100000 BENCH_ROUNDS=5 BENCH_WARMUP=10000 BENCH_OUTPUT=scripts/bench-dispatch-post-after.json node scripts/bench-all.mjs
```

## Baseline

Measured 2026-12-06 on Node v26.13.1, Linux x64, Intel Core i5-8600K, 6 logical CPUs. Results: [`bench-all-results.json`](./bench-all-results.json). This is a baseline of current source, including the earlier no-options shortcut optimization, not a before/after comparison.

260 scenarios: 91 Request/query/URL, 98 client, 40 builder, 31 server. All scenarios passed validation before warmup, after warmup, after throughput, and after allocation sampling. Public API coverage includes grouped Request getters and grouped `setMethod`/`setBodyType`/`setSignal`; those grouped measurements do not isolate each constituent function. Private helpers are exercised through public callers, not measured independently. Dynamic third-party protocol facades are not exhaustively covered.

Each scenario/round uses a separate child process, sequentially, with shared fixture setup outside timing. Sync cases use a synchronous loop; promise-returning cases await every operation. Results escape through a last-result sink. Throughput is measured without the heap profiler. Allocation uses a separate loop with V8 sampling interval 32768 bytes, including objects collected by minor/major GC. Validation and cleanup are outside both loops.

**Sampled B/op is a statistical estimate, not an exact allocation budget or retained memory.** Tiny/no-allocation methods may report sampling noise or have allocations optimized away by V8. Short sync runs are screening measurements, not reliable nanosecond-level latency claims. The JSON `ns` field is elapsed loop time per operation, not p50/p95 latency. Sampling spread across rounds is included in JSON. No Node/Bun/Deno/browser cross-runtime performance claim is made.

### Measurement boundaries

- Client request cases include the real Core/REST pipeline and a fixed in-memory transport, but no sockets, DNS, TLS, or network latency.
- `bare` disables built-in plugins. `full` registers built-ins, but disables retry, cache, inflight deduplication, and metrics accumulation. Body-bearing full requests include the current crypto default (SHA-384); differences from bare cannot be attributed to a single plugin without additional isolation.
- Client constructor/create/extend/use/destroy cases include a fresh client lifecycle and destruction, **not isolated constructor or destroy cost**. `use` includes only one plugin registration per new client, preventing unbounded registry growth.
- Builder setter/clone cases use a labeled mocked client boundary. Checks dispatch outside timing. `send` cases use real Core/REST and fixed transport. Reused-builder setters overwrite fixed keys.
- Server routing uses a captured public listen handler and a Core-shaped host: excludes Core hooks, receiver parsing/serialization, sockets, and OS listener startup. Route registration cases include fresh facade construction; lifecycle cases include mock start/close.
- Streaming includes draining two fixed bytes and decoding, not only stream creation.

## Selected medians

Rounded ops/s and sampled B/op; µs/op derives from unprofiled loop time.

| Scenario                                 |   ops/s |  µs/op | sampled B/op |
| ---------------------------------------- | ------: | -----: | -----------: |
| Client GET, bare                         |  898847 |  1.113 |         2176 |
| Client GET, full                         |  563107 |  1.776 |         2660 |
| Client GET + one signal, full            |  513908 |  1.946 |         2690 |
| Client GET + two different signals, full |  169522 |  5.899 |         4529 |
| Client GET + baseURL relative, full      |  401471 |  2.491 |         2929 |
| Client POST body, full                   |  163366 |  6.121 |         4835 |
| Client stream + drain, full              |  197881 |  5.054 |         4479 |
| Builder POST fresh chain + send, bare    |  413641 |  2.418 |         3257 |
| Builder POST fresh chain + send, full    |  141797 |  7.052 |         6068 |
| Request deep clone                       |  136599 |  7.321 |         3796 |
| Request withQuery + deep copy            |  111953 |  8.932 |         4915 |
| Request getURL, mixed query              |  270696 |  3.694 |         2767 |
| Server route table 1, last hit           | 1016158 |  0.984 |         1468 |
| Server route table 100, last hit         |  335766 |  2.978 |         1450 |
| Server route table 1000, last hit        |   41993 | 23.813 |         1475 |
| Server route table 1000, miss            |   50005 | 19.998 |         1079 |
| Server 405 static/param fixture          |  695075 |  1.439 |         3730 |

## Router optimization

Replaced per-request route-table filtering/sorting with a segment trie. Literal-first iterative lookup backtracks to parameter branches on dead ends and selects the complete path before checking the method. Parameter names remain method-specific. Registration caches the sorted `Allow` header.

Repeat run: same Node v26.13.1, 50000 iterations, 3 isolated rounds, 1000 warmup operations. All 31 server cases validated. Raw rounds: [`bench-all-server-after.json`](./bench-all-server-after.json).

```sh
BENCH_GROUP=server BENCH_ITERATIONS=50000 BENCH_ROUNDS=3 BENCH_OUTPUT=scripts/bench-all-server-after.json node scripts/bench-all.mjs
```

| Scenario                        | Before ops/s | After ops/s | Before sampled B/op | After sampled B/op |
| ------------------------------- | -----------: | ----------: | ------------------: | -----------------: |
| Route table 1, last hit         |      1016158 |     1036038 |                1468 |                968 |
| Route table 100, last hit       |       335766 |      996297 |                1450 |                977 |
| Route table 1000, last hit      |        41993 |      972787 |                1475 |               1034 |
| Route table 1000, miss          |        50005 |     1531100 |                1079 |                912 |
| 405 static/param                |       695075 |     1424368 |                3730 |               1159 |
| Param decode/services/query     |       985074 |     1216255 |                1563 |               1050 |
| Fresh server + GET registration |      1504741 |     1071340 |                2042 |               2535 |

Tradeoff: the index moves work and allocations to registration. Fresh-server registration cases lost roughly 25–32% throughput and added approximately 400–560 sampled B/op; they are not isolated registration measurements. Routing improves substantially with larger tables, while single-route hit throughput is approximately unchanged. This is not a network or cross-runtime speed claim. Allocation estimates retain the sampling limitations described above.

Regression coverage includes literal dead-end backtracking at multiple levels, method-specific parameter names, sorted `Allow`, empty parameter rejection, static-path 405 precedence, malformed encoding, and duplicate patterns. After the change, 124 source tests and package typechecks passed.

## Client shortcut normalization

Removed intermediate argument wrappers and normalized shortcut overloads directly in the shared executor. Body override, options snapshot, and cancellation-signal precedence semantics are preserved.

Node v26.13.1, 100000 iterations, 5 isolated rounds, 1000 warmup operations. Raw results: [`bench-client-before.json`](./bench-client-before.json) and [`bench-client-after.json`](./bench-client-after.json).

```sh
BENCH_GROUP=client BENCH_CASE=HyperClient.get/ BENCH_ITERATIONS=100000 BENCH_ROUNDS=5 BENCH_OUTPUT=scripts/bench-client-after.json node scripts/bench-all.mjs
```

| Scenario              | Before ops/s | After ops/s | Before sampled B/op | After sampled B/op |
| --------------------- | -----------: | ----------: | ------------------: | -----------------: |
| Bare fixed GET        |       982188 |     1029727 |                2147 |               2160 |
| Bare responseType     |       961346 |     1019462 |                2249 |               2194 |
| Bare signal overload  |      1023935 |     1014964 |                2162 |               2156 |
| Full fixed GET        |       603647 |      585215 |                2647 |               2633 |
| Full responseType     |       699557 |      737231 |                2612 |               2522 |
| Bare combined signals |       218051 |      214040 |                3979 |               3982 |
| Full combined signals |       181960 |      187162 |                4482 |               4475 |

Results are mixed and modest: some shortcut forms improve, while full fixed GET is slower in this run. There is no consistent throughput improvement or material combined-signal allocation reduction. Keep this as a small normalization simplification, not a general speed claim. `AbortSignal.any()` remains unchanged.

After both optimizations, 124 tests, source/test typechecks, build, and Node/Bun/Deno built-package smoke tests passed. Lint reports one existing declaration-merging warning. Browser smoke initially failed before execution because the installed crypto dependency uses top-level await and the smoke bundle targeted IIFE. A subsequent smoke-harness fix switched the bundle to ESM with a module script; Chromium now passes the existing retry, Unicode POST, independent-client, server-facade, shutdown, and no-Buffer-polyfill checks. Dependencies remain bundled without externals. This smoke result is not a browser performance measurement or an exhaustive compatibility guarantee.

## Signal combination isolation

Measured on Node v26.13.1 with 50000 iterations, 5 isolated rounds and 1000 warmup operations. Native cases use async functions so each result is awaited, like the client loop, but exclude Core, REST and transport work. Reused-controller cases combine the same two un-aborted parent signals on every call, matching the original client fixture. The fresh-controller case includes constructing both controllers inside each measured operation and is not an equivalent-input alternative.

```sh
BENCH_GROUP=client BENCH_CASE=AbortSignal. BENCH_ITERATIONS=50000 BENCH_ROUNDS=5 BENCH_OUTPUT=scripts/bench-signals-native.json node scripts/bench-all.mjs
BENCH_GROUP=client BENCH_CASE=combined-signals/fixed-transport BENCH_ITERATIONS=50000 BENCH_ROUNDS=5 BENCH_OUTPUT=scripts/bench-signals-client.json node scripts/bench-all.mjs
```

| Scenario                                       | Median ops/s | Median sampled B/op |
| ---------------------------------------------- | -----------: | ------------------: |
| Native single-signal reference, awaited        |      7097361 |                  97 |
| Native any, reused parent controllers, awaited |       342099 |                1800 |
| Native any, fresh parent controllers, awaited  |       255456 |                2532 |
| Client combined signals, bare                  |       208742 |                3985 |
| Client combined signals, full                  |       172978 |                4495 |

Raw rounds: [`bench-signals-native.json`](./bench-signals-native.json), [`bench-signals-client.json`](./bench-signals-client.json). The native measurement demonstrates substantial cost without any client pipeline. Costs from independently optimized loops are not additive, and this does not prove an exact percentage attributable to the runtime. Throughput remains sensitive to GC and parent-signal reuse; these are not network or cross-runtime results.

No production signal optimization was applied: native `AbortSignal.any()` is retained rather than introducing pair caching or manual-listener lifecycle changes without evidence. Added regressions verify distinct composite signals per request and preservation of the first cancellation reason from either parent, including cancellation after request completion. Full source suite: 126 tests passed; package and benchmark typechecks passed.

## Builder options preparation

`RequestBuilder.send()` now passes its freshly constructed options directly instead of copying them again for POST/PUT/PATCH/OPTIONS. Normalization allocates a query record only when a scalar or nonempty filtered array is present. Own `body: undefined` properties for those four methods are preserved, as are query-array snapshots and fresh options on every dispatch. Caller-owned state is not cached or reused as dispatch options.

Node v26.13.1, Linux x64; 100000 iterations, 5 isolated rounds, 10000 warmup operations. Both before and final after runs were sequential with no concurrent validation commands. The isolated cases replace the client with an explicit capture boundary; real-pipeline cases retain Core/REST and the fixed transport. All 22 selected cases validated outside timed and sampled loops. Raw results: [`bench-builder-before.json`](./bench-builder-before.json), [`bench-builder-after.json`](./bench-builder-after.json).

```sh
BENCH_GROUP=builder BENCH_CASE=RequestBuilder.send BENCH_ITERATIONS=100000 BENCH_ROUNDS=5 BENCH_WARMUP=10000 BENCH_OUTPUT=scripts/bench-builder-after.json node scripts/bench-all.mjs
```

| Scenario                   | Before ops/s | After ops/s | Before sampled B/op | After sampled B/op |
| -------------------------- | -----------: | ----------: | ------------------: | -----------------: |
| Isolated GET, empty query  |      8785668 |     9957431 |                 365 |                276 |
| Isolated POST, empty query |      7839545 |     9811060 |                 421 |                281 |
| Isolated GET, mixed query  |      2125149 |     2182196 |                 837 |                848 |
| Isolated POST, mixed query |      2091631 |     2157652 |                 889 |                828 |
| Bare POST, reused builder  |       469306 |      456695 |                2927 |               2904 |
| Full POST, reused builder  |       146487 |      151082 |                5951 |               5789 |
| Full POST, fresh chain     |       149551 |      148158 |                6060 |               6020 |
| Full GET, reused builder   |       526623 |      517800 |                3206 |               3225 |

This is a local options-preparation improvement, most visible with empty queries. Real-pipeline throughput changes are mixed (approximately -3% to +4.5% across these cases), not evidence of a general client speedup. Sampled allocation reductions are estimates, not exact object budgets; isolated and complete-pipeline costs are not additive. No network or cross-runtime performance claim is made. Native signal combination, SHA-384 and installed Core/REST dependencies are unchanged.

Validation: 134 Node source tests and 73 client/builder tests under Bun passed; source/test and benchmark typechecks, build, and built-package Node/Bun/Deno/Chromium smoke checks passed. Lint retains the existing declaration-merging warning.

## Parser and crypto isolation

Measured on Node v26.13.1, Linux x64: 50000 operations, 3 isolated rounds, 5000 warmup operations. Raw rounds: [`bench-isolation.json`](./bench-isolation.json).

```sh
BENCH_GROUP=client BENCH_CASE=HyperClient.isolation BENCH_ITERATIONS=50000 BENCH_ROUNDS=3 BENCH_WARMUP=5000 BENCH_OUTPUT=scripts/bench-isolation.json node scripts/bench-all.mjs
```

Each case owns an independent Core, REST protocol and fixed transport. The only registered plugin is the one named in the table; `none` registers no plugins. These are **not** full-client measurements and **not** before/after optimization results. Response bytes are either `ok` with `text/plain` or `{"ok":true}` with `application/json`. POST sends the same string and corresponding content type; serialization is performed by REST, not the serializer plugin. Explicit response type is supplied through request metadata. Setup, validation and cleanup remain outside measurement.

| Workload           | No plugins ops/s | Parser ops/s | Crypto ops/s | No plugins sampled B/op | Parser sampled B/op | Crypto sampled B/op |
| ------------------ | ---------------: | -----------: | -----------: | ----------------------: | ------------------: | ------------------: |
| GET text, auto     |          1226727 |       759584 |       983578 |                    1556 |                2018 |                1828 |
| GET text, explicit |          1218286 |       976702 |       985733 |                    1570 |                1805 |                1827 |
| GET JSON, auto     |           887025 |       753782 |       709022 |                    1622 |                1887 |                1870 |
| GET JSON, explicit |           902357 |       720249 |       752330 |                    1595 |                1882 |                1786 |
| POST text          |           604160 |       470378 |       197609 |                    1816 |                2198 |                4498 |
| POST JSON          |           470988 |       428805 |       170746 |                    1887 |                2047 |                4467 |

Checks verify parsed output, prepared method/URL/body, SHA-384 digest header presence/format only for crypto POST, absence elsewhere, and no mutation of input headers. Digest bytes are not independently verified by this benchmark. After tightening header checks, all 18 cases were validated again with 10 operations; that short check is not a performance measurement.

Findings:

- REST already produces text or parsed JSON before parser runs. Auto text parsing still goes through detection/conversion and creates a response wrapper; explicit text can return the existing string. JSON already parsed as an object takes the parser's pass-through path, but hook dispatch still costs work.
- Crypto skips hashing for null/undefined bodies. GET overhead here is hook dispatch and request/config inspection, **not SHA-384 calculation**. POST includes digest calculation, header normalization, request copying and the async hook path; the table does not isolate hash cost from those other stages.
- Do not infer additive stage budgets from independently optimized loops. Sampled B/op remains statistical. These results justify investigating parser/crypto internals, not removing defaults or bypassing installed plugins in HyperClient.
- No production code or dependency versions changed in this isolation pass. No network or cross-runtime performance claim is made.

## Remaining investigations

1. **Router follow-up:** the indexed lookup resolves the measured linear-scan bottleneck. Measure mixed/overlapping parameter trees and registration memory at application-scale route counts before further tuning.
2. **Signal combination:** native isolation confirms substantial runtime cost (see above). Preserve per-request signal identity, late cancellation and reason propagation; do not remove signal semantics to improve synthetic numbers. Measure other runtimes before considering a replacement.
3. **Body-bearing full requests:** parser/crypto isolation above identifies follow-up work inside those packages; serializer and complete-pipeline interactions still require separate measurements. SHA-384 remains the default.
4. **Builder send/query normalization:** investigate allocations through its real dispatch path; setters alone do not represent complete request cost.
5. **Legacy Request deep copies and URL/query construction:** measurable allocation, but deprecated API. Preserve deep-copy semantics and prioritize according to real usage.

The initial broad measurement pass changed no production code and passed 123 tests and package typechecks. The subsequent router and shortcut changes are reported separately above. Benchmark scenarios validated under Node; this baseline does not establish network or cross-runtime performance.
