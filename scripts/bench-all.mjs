import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const self = fileURLToPath(import.meta.url);
const factories = {
  request: "requestCases",
  client: "clientCases",
  builder: "builderCases",
  server: "serverCases",
};
function positiveInt(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${name}`);
  return value;
}
const iterations = positiveInt("BENCH_ITERATIONS", 50000, 1000000);
const rounds = positiveInt("BENCH_ROUNDS", 3, 20);
const warmup = positiveInt("BENCH_WARMUP", 1000, 100000);
const samplingInterval = 32768;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

if (process.argv[2] === "--child") {
  const [bundle, group, name] = process.argv.slice(3);
  const module = await import(pathToFileURL(bundle).href);
  const cases = await module[factories[group]]();
  try {
    if (name === undefined) {
      console.log(JSON.stringify(cases.map((item) => item.name)));
    } else {
      const test = cases.find((item) => item.name === name);
      if (!test) throw new Error(`Unknown case: ${name}`);
      const count = Math.min(iterations, test.iterations ?? iterations);
      // Detect promise-returning public methods, not just functions declared async.
      const initial = test.run();
      const async = initial != null && typeof initial.then === "function";
      await test.check(await initial);
      // Consume outputs in both loops. Only the last result escapes the timed loop.
      let sink;
      const loop = async
        ? async (n) => {
            for (let i = 0; i < n; i++) sink = await test.run();
          }
        : (n) => {
            for (let i = 0; i < n; i++) sink = test.run();
          };
      await loop(Math.min(warmup, count));
      await test.check(sink);
      const start = performance.now();
      await loop(count);
      const elapsed = performance.now() - start;
      await test.check(sink);
      const session = new Session();
      session.connect();
      let profile;
      try {
        await session.post("HeapProfiler.startSampling", {
          samplingInterval,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
        await loop(count);
        ({ profile } = await session.post("HeapProfiler.stopSampling"));
      } finally {
        session.disconnect();
      }
      // Assertions and async validation are deliberately outside the sampling region too.
      await test.check(sink);
      function size(node) {
        return node.selfSize + node.children.reduce((sum, child) => sum + size(child), 0);
      }
      console.log(
        JSON.stringify({
          group,
          name,
          async,
          iterations: count,
          ops: (count * 1000) / elapsed,
          ns: (elapsed * 1000000) / count,
          bytes: size(profile.head) / count,
        }),
      );
    }
  } finally {
    // Some factories share fixtures; dispose only after the selected case is complete.
    const cleanup = await Promise.allSettled(cases.map((test) => test.dispose?.()));
    const errors = cleanup.filter((result) => result.status === "rejected");
    if (errors.length) {
      console.error(
        new AggregateError(
          errors.map((result) => result.reason),
          "Fixture cleanup failed",
        ),
      );
      process.exitCode = 1;
    }
  }
} else {
  const groupFilter = process.env.BENCH_GROUP ?? "all";
  const groups = groupFilter === "all" ? Object.keys(factories) : [groupFilter];
  if (groups.some((group) => !Object.hasOwn(factories, group)))
    throw new Error("Invalid BENCH_GROUP");
  const temporary = mkdtempSync(join(root, ".bench-all-"));
  try {
    const entry = join(temporary, "entry.ts");
    const bundle = join(temporary, "cases.mjs");
    writeFileSync(
      entry,
      [
        'export { requestCases } from "../scripts/bench-cases-request.js";',
        'export { clientCases, builderCases } from "../scripts/bench-cases-client.js";',
        'export { serverCases } from "../scripts/bench-cases-server.js";',
      ].join("\n"),
    );
    execFileSync(
      join(root, "node_modules/.bin/esbuild"),
      [
        entry,
        "--bundle",
        "--packages=external",
        "--platform=node",
        "--format=esm",
        `--outfile=${bundle}`,
      ],
      { cwd: root, stdio: "pipe" },
    );
    const child = (group, name) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [self, "--child", bundle, group, ...(name === undefined ? [] : [name])],
          { cwd: root, encoding: "utf8", timeout: 90000, maxBuffer: 4 * 1024 * 1024 },
        ),
      );
    const selected = groups
      .flatMap((group) => child(group).map((name) => ({ group, name })))
      .filter(({ name }) => !process.env.BENCH_CASE || name.includes(process.env.BENCH_CASE));
    if (!selected.length) throw new Error("No matching cases");
    if (process.env.BENCH_LIST === "1") {
      console.log(selected.map(({ group, name }) => `${group}: ${name}`).join("\n"));
    } else {
      const results = [];
      for (const [index, { group, name }] of selected.entries()) {
        const samples = [];
        for (let round = 0; round < rounds; round++) samples.push(child(group, name));
        const row = {
          group,
          name,
          async: samples[0].async,
          iterations: samples[0].iterations,
          ops: median(samples.map((r) => r.ops)),
          ns: median(samples.map((r) => r.ns)),
          bytes: median(samples.map((r) => r.bytes)),
          minBytes: Math.min(...samples.map((r) => r.bytes)),
          maxBytes: Math.max(...samples.map((r) => r.bytes)),
          samples,
        };
        results.push(row);
        console.error(
          `[${index + 1}/${selected.length}] ${name}: ${Math.round(row.ops)} ops/s; ${Math.round(row.bytes)} sampled B/op`,
        );
      }
      const report = {
        runtime: process.version,
        platform: process.platform,
        arch: process.arch,
        iterations,
        rounds,
        warmup,
        samplingInterval,
        results,
      };
      if (process.env.BENCH_OUTPUT)
        writeFileSync(
          resolve(root, process.env.BENCH_OUTPUT),
          `${JSON.stringify(report, null, 2)}\n`,
        );
      console.log(JSON.stringify(report, null, 2));
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
