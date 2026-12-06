import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Run with: node scripts/bench-client.mjs
// Separate child processes isolate cases. No network, construction or teardown is timed.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
function positiveInt(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${name}`);
  return value;
}
const iterations = positiveInt("BENCH_ITERATIONS", 20000, 1000000);
const rounds = positiveInt("BENCH_ROUNDS", 3, 20);
const availableCases = ["get", "get-options", "get-text", "post", "builder"];
const cases = process.env.BENCH_CASE ? [process.env.BENCH_CASE] : availableCases;
if (cases.some((name) => !availableCases.includes(name))) throw new Error("Invalid BENCH_CASE");

if (process.argv[2] === "--child") {
  const { HyperClient } = await import(pathToFileURL(process.argv[3]).href);
  const name = process.argv[4];
  const full = process.argv[5] === "full";
  let calls = 0;
  const bytes = new TextEncoder().encode("ok");
  const client = new HyperClient(
    {
      builtInPlugins: full,
      retry: { enabled: false },
      cache: { enabled: false },
      inflight: { enabled: false },
      metrics: { enabled: false },
    },
    {
      async execute() {
        calls++;
        return { status: 200, headers: { "content-type": "text/plain" }, body: bytes };
      },
    },
  );
  const url = "https://example.test/resource";
  const options = { headers: { accept: "text/plain" } };
  const run = {
    get: () => client.get(url),
    "get-options": () => client.get(url, options),
    "get-text": () => client.get(url, "text"),
    post: () => client.post(url, "payload"),
    builder: () => client.request(url).get().send(),
  }[name];
  try {
    const result = await run();
    if (result !== "ok" || calls !== 1) throw new Error("Invalid benchmark output");
    for (let i = 0; i < 3000; i++) await run();
    const start = performance.now();
    for (let i = 0; i < iterations; i++) await run();
    const elapsed = performance.now() - start;
    const session = new Session();
    session.connect();
    let profile;
    try {
      await session.post("HeapProfiler.startSampling", {
        samplingInterval: 32768,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      for (let i = 0; i < iterations; i++) await run();
      ({ profile } = await session.post("HeapProfiler.stopSampling"));
    } finally {
      session.disconnect();
    }
    function size(node) {
      return node.selfSize + node.children.reduce((sum, child) => sum + size(child), 0);
    }
    if (calls !== 1 + 3000 + iterations * 2) throw new Error("Transport call count mismatch");
    console.log(
      JSON.stringify({
        ops: (iterations * 1000) / elapsed,
        bytes: size(profile.head) / iterations,
      }),
    );
  } finally {
    await client.destroy();
  }
} else {
  const temporary = mkdtempSync(join(root, ".bench-client-"));
  try {
    const bundle = join(temporary, "client.mjs");
    execFileSync(
      join(root, "node_modules/.bin/esbuild"),
      [
        "src/Hyperttp/Client/HyperClient.ts",
        "--bundle",
        "--packages=external",
        "--platform=node",
        "--format=esm",
        `--outfile=${bundle}`,
      ],
      { cwd: root, stdio: "pipe" },
    );
    const rows = [];
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    for (const mode of ["bare", "full"]) {
      for (const name of cases) {
        const results = [];
        for (let round = 0; round < rounds; round++) {
          results.push(
            JSON.parse(
              execFileSync(
                process.execPath,
                [fileURLToPath(import.meta.url), "--child", bundle, name, mode],
                { cwd: root, encoding: "utf8", timeout: 60000 },
              ),
            ),
          );
        }
        rows.push({
          mode,
          case: name,
          "median ops/s": Math.round(median(results.map((r) => r.ops))),
          "median sampled B/op": Math.round(median(results.map((r) => r.bytes))),
        });
      }
    }
    console.log({
      runtime: process.version,
      iterations,
      rounds,
      warmup: 3000,
      samplingInterval: 32768,
    });
    console.table(rows);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
