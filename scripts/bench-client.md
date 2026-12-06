# Client overhead benchmark

```sh
node scripts/bench-client.mjs
BENCH_CASE=get BENCH_ITERATIONS=100000 BENCH_ROUNDS=5 node scripts/bench-client.mjs
```

Requires installed development dependencies and Node.js with the inspector sampling heap profiler. The runner bundles the current client source with esbuild, leaving installed npm dependencies external. Each case and round runs in a separate child process. The temporary bundle directory is removed afterwards.

Cases: `get`, `get-options`, `get-text`, `post`, `builder`. Defaults: 20,000 iterations, three rounds, 3,000 warmup operations per child. `bare` disables built-in plugins; `full` registers them, but explicitly disables retries, cache, inflight deduplication and metrics. Neither mode measures a cache-hit path.

The transport returns the same UTF-8 bytes for `ok` without network I/O. Output and transport call counts are checked outside measurement. Construction, bundling, warmup and teardown are excluded. Sequential awaited requests measure client/core/protocol processing, not network throughput or concurrent load.

Throughput and allocation are measured in separate loops. Allocation sampling uses a 32,768-byte interval and retains samples for collected objects. Sampled B/op is a statistical estimate, not exact allocations, retained heap or a latency percentile. Profiler overhead is excluded from throughput timing. Results are medians across isolated rounds.

## Shortcut fast path comparison

Node.js 26.13.1, Linux x64; `BENCH_CASE=get BENCH_ITERATIONS=100000 BENCH_ROUNDS=5`. Same installed dependencies and benchmark before/after the client-only change:

| Mode | Before ops/s | After ops/s | Before sampled B/op | After sampled B/op |
| ---- | -----------: | ----------: | ------------------: | -----------------: |
| bare |    1,013,718 |   1,040,447 |               2,285 |              2,187 |
| full |      617,097 |     630,169 |               2,820 |              2,693 |

The small throughput difference is not a guarantee of faster real network requests. The change avoids empty option construction and object-rest copying for shortcuts without options; other scenarios are retained as controls.
