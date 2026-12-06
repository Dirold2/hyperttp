import assert from "node:assert/strict";
import type { HttpMethod, RestRequestOptions } from "@hyperttp/protocol-rest";
import type {
  HyperClientOptions,
  HyperPlugin,
  HyperTransport,
  TransportListenOptions,
  TransportRequest,
  TransportResponse,
} from "@hyperttp/types";
import { HyperCore, deepMerge } from "@hyperttp/core";
import { withCache } from "@hyperttp/cache";
import { withInflight } from "@hyperttp/inflight";
import { withInterceptors } from "@hyperttp/interceptors";
import { withMetrics } from "@hyperttp/metrics";
import { withParser } from "@hyperttp/parser";
import { withQueue } from "@hyperttp/queue";
import { withRateLimit } from "@hyperttp/ratelimit";
import { createRetryPlugin } from "@hyperttp/retry";
import { withSerializer } from "@hyperttp/serializer";
import { withCrypto } from "@hyperttp/crypto";
import { RestProtocol, RestSender } from "@hyperttp/protocol-rest";
import { HyperClient } from "../src/Hyperttp/Client/HyperClient.js";
import { defaultConfig } from "../src/Hyperttp/defaultConfig.js";
import { HyperServer } from "../src/Hyperttp/Server/HyperServer.js";
import { RequestBuilder, type ResponseType } from "../src/Hyperttp/Utils/RequestBuilder.js";

interface ClientCase {
  name: string;
  run: () => unknown | Promise<unknown>;
  check: (value: any) => void | Promise<void>;
  dispose?: () => unknown | Promise<unknown>;
  iterations?: number;
}

const url = "https://example.test/resource";
const bytes = new TextEncoder().encode("ok");
const payloadBytes = new TextEncoder().encode("payload");
const responseHeaders = { "content-type": "text/plain" };
const methods = ["get", "post", "put", "patch", "delete", "head", "options", "query"] as const;

/**
 * @ru Ограниченный транспорт без сети, сохраняющий только последний запрос.
 * @en Bounded no-network transport retaining only the latest request.
 */
class FixedTransport implements HyperTransport {
  last?: TransportRequest;
  listener?: TransportListenOptions;
  calls = 0;
  listens = 0;
  serverCloses = 0;
  closes = 0;
  destroys = 0;

  async execute(request: TransportRequest): Promise<TransportResponse> {
    this.last = request;
    this.calls++;
    return {
      status: 200,
      headers: responseHeaders,
      body: request.stream
        ? {
            async *[Symbol.asyncIterator]() {
              yield bytes;
            },
          }
        : bytes,
    };
  }

  async listen(options: TransportListenOptions) {
    this.listener = options;
    this.listens++;
    return {
      close: () => {
        this.serverCloses++;
      },
    };
  }

  close() {
    this.closes++;
  }
  destroy() {
    this.destroys++;
  }
}

/**
 * @ru Полный режим регистрирует встроенные плагины, но отключает кэш, повторы и накопление метрик.
 * @en Full mode registers built-ins but disables caching, retries and metric accumulation.
 * @param full - Whether to register the built-in plugin set.
 * @returns Configuration shared by lifecycle and request fixtures, not mutated by cases.
 */
function config(full: boolean): HyperClientOptions {
  return {
    builtInPlugins: full,
    retry: { enabled: false },
    cache: { enabled: false },
    inflight: { enabled: false },
    metrics: { enabled: false },
  };
}

/**
 * @ru Создаёт независимые сценарии HyperClient с настоящими Core/REST и тестовым транспортом.
 * @en Creates independent HyperClient cases with real Core/REST and a fixed test transport.
 * @returns Await setup; consume resolved run results and await checks outside timed loops.
 * Call every dispose in finally, only after all measurements. Lifecycle labels include teardown;
 * full means built-ins registered, not every optional feature enabled. No sockets are opened.
 */
export async function clientCases(): Promise<ClientCase[]> {
  const cases: ClientCase[] = [];
  const clients: HyperClient[] = [];
  const add = <T>(
    name: string,
    run: () => T,
    check: (value: Awaited<T>) => void | Promise<void>,
    options: Pick<ClientCase, "dispose" | "iterations"> = {},
  ) => {
    cases.push({ name, run, check, ...options });
  };
  const fixture = (full: boolean, extra: HyperClientOptions = {}) => {
    const transport = new FixedTransport();
    const client = new HyperClient({ ...config(full), ...extra }, transport);
    clients.push(client);
    return { client, transport, dispose: () => client.destroy() };
  };

  try {
    // Match the awaited client loop, but exclude all Core/REST work.
    const firstSignal = new AbortController().signal;
    const secondSignal = new AbortController().signal;
    for (const variant of [
      "single-signal",
      "combined-signals",
      "fresh-combined-signals",
    ] as const) {
      add(
        `AbortSignal.${variant}/native/awaited`,
        async () =>
          variant === "single-signal"
            ? firstSignal
            : variant === "combined-signals"
              ? AbortSignal.any([firstSignal, secondSignal])
              : AbortSignal.any([new AbortController().signal, new AbortController().signal]),
        (signal) => {
          assert.ok(signal instanceof AbortSignal);
          assert.equal(signal.aborted, false);
          if (variant === "single-signal") assert.equal(signal, firstSignal);
          else {
            assert.notEqual(signal, firstSignal);
            assert.notEqual(signal, secondSignal);
          }
        },
      );
    }

    // Isolate config preparation without client lifecycle ownership or plugin registration.
    const sender = new RestSender();
    const coreRequest = {
      protocol: "rest" as const,
      input: { method: "GET" as const, url },
      signal: undefined,
    };
    add(
      "HyperClient.pipeline/rest-prepare-only",
      () => sender.prepare(coreRequest, {} as never),
      (value) => {
        assert.equal(value.method, "GET");
        assert.equal(value.url, url);
        assert.equal(value.body, undefined);
      },
    );
    const fixed = new FixedTransport();
    const pipelineOptions = config(true);
    const makeCore = () => {
      const c = new HyperCore(config(false), fixed);
      c.registerProtocol(RestProtocol);
      return c;
    };
    const progressive: [string, () => unknown][] = [
      ["retry", () => createRetryPlugin()],
      ["interceptors", () => withInterceptors(pipelineOptions.interceptors)],
      ["serializer", () => withSerializer(pipelineOptions.serializer)],
      ["metrics", () => withMetrics(pipelineOptions.metrics)],
      ["inflight", () => withInflight(pipelineOptions.inflight)],
      ["cache", () => withCache(pipelineOptions.cache)],
      ["ratelimit", () => withRateLimit(pipelineOptions.rateLimit)],
      ["queue", () => withQueue(pipelineOptions.queue)],
      ["crypto", () => withCrypto()],
      [
        "parser",
        () =>
          withParser(
            typeof pipelineOptions.responseConverter === "object"
              ? pipelineOptions.responseConverter
              : undefined,
          ),
      ],
    ];
    const cores = [makeCore()];
    for (const [index] of progressive.entries()) {
      const c = makeCore();
      for (const [, factory] of progressive.slice(0, index + 1)) c.use(factory() as never);
      cores.push(c);
    }
    for (const [index, name] of [
      "no-plugins",
      ...progressive.map(([plugin]) => `plus-${plugin}`),
    ].entries()) {
      const c = cores[index]!;
      add(
        `HyperClient.pipeline/core-send-${name}/fixed-transport`,
        () => c.send(coreRequest),
        (value) => {
          assert.equal(value.data, "ok");
        },
        { dispose: () => c.destroy() },
      );
    }

    // Each case owns its Core and transport; only the named plugin differs.
    for (const workload of [
      "get-text-auto",
      "get-text-explicit",
      "get-json-auto",
      "get-json-explicit",
      "post-text",
      "post-json",
    ] as const) {
      for (const plugin of ["none", "parser", "crypto"] as const) {
        const json = workload.includes("json");
        const post = workload.startsWith("post");
        const body = json ? '{"ok":true}' : "ok";
        const data = new TextEncoder().encode(body);
        const headers = { "content-type": json ? "application/json" : "text/plain" };
        const transport = new FixedTransport();
        transport.execute = async (request) => {
          transport.last = request;
          transport.calls++;
          return { status: 200, headers, body: data };
        };
        const c = new HyperCore(config(false), transport);
        c.registerProtocol(RestProtocol);
        if (plugin === "parser") c.use(withParser());
        if (plugin === "crypto") c.use(withCrypto());
        const request = {
          protocol: "rest" as const,
          input: {
            method: post ? ("POST" as const) : ("GET" as const),
            url,
            ...(post ? { body, headers } : {}),
          },
          ...(workload.endsWith("explicit")
            ? { metadata: { responseType: json ? "json" : "text" } }
            : {}),
        };
        add(
          `HyperClient.isolation/${workload}/${plugin}`,
          () => c.send(request),
          (value) => {
            assert.deepStrictEqual(value.data, json ? { ok: true } : "ok");
            assert.equal(transport.last?.method, post ? "POST" : "GET");
            assert.equal(transport.last?.url, url);
            assert.deepStrictEqual(transport.last?.body, post ? data : undefined);
            const digest = transport.last?.headers?.["content-digest"];
            if (post && plugin === "crypto") {
              assert.ok(typeof digest === "string");
              assert.match(digest, /^sha-384=:[A-Za-z0-9+/]{64}:$/);
            } else assert.equal(digest, undefined);
            // Plugin execution must not add a header to the reusable input fixture.
            assert.equal(new Headers(request.input.headers).has("content-digest"), false);
          },
          { dispose: () => c.destroy() },
        );
      }
    }
    for (const full of [false, true]) {
      const clientFixture = fixture(full);
      add(
        `HyperClient.pipeline/client-get/${full ? "full" : "bare"}/fixed-transport`,
        () => clientFixture.client.get(url),
        (value) => {
          assert.equal(value, "ok");
        },
        { dispose: clientFixture.dispose },
      );
    }
    add(
      "HyperClient.config-preparation/deepMerge-only",
      () =>
        deepMerge(
          defaultConfig as Record<string, unknown>,
          config(true) as Record<string, unknown>,
        ),
      (value) => {
        assert.equal((value as { retry?: { maxRetries?: number } }).retry?.maxRetries, 3);
        assert.equal((value as { builtInPlugins?: boolean }).builtInPlugins, true);
        assert.notEqual(value, defaultConfig);
      },
    );
    add(
      "HyperClient.config-preparation/core-only/full",
      () => new HyperCore(config(true)),
      async (value) => {
        assert.ok(value instanceof HyperCore);
        await value.destroy();
      },
    );

    for (const full of [false, true]) {
      const mode = full ? "full" : "bare";
      const options = config(full);
      // Destruction is timed: retaining every constructed Core until final disposal would grow resources.
      for (const source of [
        "constructor",
        "constructor-customTransport",
        "extend",
        "create",
        "use",
        "destroy",
        "destroy-force",
      ] as const) {
        const parent = source === "extend" || source === "create" ? fixture(full) : undefined;
        add(
          `HyperClient.${source}/${mode}/fresh-lifecycle-includes-destroy`,
          async () => {
            const transport = new FixedTransport();
            const client = parent
              ? parent.client[source as "extend" | "create"]({
                  customTransport: transport,
                  baseURL: "https://example.test/base/",
                })
              : source === "constructor-customTransport"
                ? new HyperClient({ ...options, customTransport: transport })
                : new HyperClient(options, transport);
            let chained = true;
            try {
              if (source === "use") {
                const plugin: HyperPlugin = { name: "bench-noop", onRequest: (request) => request };
                chained = client.use(plugin) === client;
              }
              return { client, transport, chained };
            } finally {
              await client.destroy(source !== "destroy-force");
            }
          },
          ({ client, transport, chained }) => {
            assert.ok(client instanceof HyperClient);
            assert.equal(chained, true);
            // Configured transports are acquired lazily; positional transports are retained at construction.
            assert.equal(
              transport.closes,
              source === "constructor-customTransport" ? 0 : source === "destroy-force" ? 0 : 1,
            );
            assert.equal(transport.destroys, source === "destroy-force" ? 1 : 0);
          },
          { iterations: 1_000, dispose: parent?.dispose },
        );
      }

      for (const method of methods) {
        const f = fixture(full);
        add(
          `HyperClient.${method}/${mode}/fixed-transport`,
          () =>
            method === "post" ||
            method === "put" ||
            method === "patch" ||
            method === "options" ||
            method === "query"
              ? f.client[method](url, "payload")
              : method === "head"
                ? f.client.head(url)
                : f.client[method](url),
          (value) => {
            if (method === "head")
              assert.deepStrictEqual(value, { status: 200, headers: responseHeaders });
            else assert.equal(value, "ok");
            assert.equal(f.transport.last?.method, method.toUpperCase());
            assert.equal(f.transport.last?.url, url);
            if (["post", "put", "patch", "options", "query"].includes(method)) {
              assert.deepStrictEqual(f.transport.last?.body, payloadBytes);
            }
          },
          { dispose: f.dispose },
        );
      }

      // Separate fixtures prevent option/signal/transport state leaking between cases.
      for (const variant of [
        "options",
        "responseType",
        "signal-overload",
        "option-signal",
        "same-signals",
        "combined-signals",
        "baseURL-relative",
        "baseURL-absolute",
        "_execute",
      ] as const) {
        const f = fixture(
          full,
          variant.startsWith("baseURL") ? { baseURL: "https://example.test/base/" } : {},
        );
        const first = new AbortController();
        const second = new AbortController();
        const requestOptions = { headers: { "x-bench": "yes" }, query: { q: ["a", "b"] } };
        add(
          `HyperClient.${variant === "_execute" ? "_execute" : "get"}/${mode}/${variant}/fixed-transport`,
          () => {
            switch (variant) {
              case "options":
                return f.client.get(url, requestOptions);
              case "responseType":
                return f.client.get(url, "text");
              case "signal-overload":
                return f.client.get(url, first.signal);
              case "option-signal":
                return f.client.get(url, { signal: first.signal });
              case "same-signals":
                return f.client.get(url, { signal: first.signal }, first.signal);
              case "combined-signals":
                return f.client.get(url, { signal: first.signal }, second.signal);
              case "baseURL-relative":
                return f.client.get("child");
              case "baseURL-absolute":
                return f.client.get(url);
              case "_execute":
                return f.client._execute(
                  "POST",
                  url,
                  { body: "payload", ...requestOptions },
                  first.signal,
                  { responseType: "text" },
                );
            }
          },
          (value) => {
            assert.equal(value, "ok");
            const request = f.transport.last;
            assert.ok(request);
            assert.equal(
              request.url,
              variant === "options" || variant === "_execute"
                ? `${url}?q=a&q=b`
                : variant === "baseURL-relative"
                  ? "https://example.test/base/child"
                  : url,
            );
            assert.equal(request.method, variant === "_execute" ? "POST" : "GET");
            if (variant === "options" || variant === "_execute")
              assert.equal(request.headers["x-bench"], "yes");
            if (variant === "_execute") assert.deepStrictEqual(request.body, payloadBytes);
            if (["signal-overload", "option-signal", "same-signals", "_execute"].includes(variant))
              assert.equal(request.signal, first.signal);
            if (variant === "combined-signals") {
              assert.ok(request.signal instanceof AbortSignal);
              assert.notEqual(request.signal, first.signal);
              assert.notEqual(request.signal, second.signal);
              assert.equal(request.signal.aborted, false);
            }
          },
          { dispose: f.dispose },
        );
      }

      for (const method of ["post", "put", "patch", "options", "query"] as const) {
        for (const variant of ["options", "responseType", "signal-overload"] as const) {
          const f = fixture(full);
          const signal = new AbortController().signal;
          add(
            `HyperClient.${method}/${mode}/${variant}/fixed-transport`,
            () =>
              variant === "options"
                ? f.client[method](url, "payload", { headers: { "x-bench": "yes" } })
                : variant === "responseType"
                  ? f.client[method](url, "payload", "text")
                  : f.client[method](url, "payload", signal),
            (value) => {
              assert.equal(value, "ok");
              assert.equal(f.transport.last?.method, method.toUpperCase());
              assert.deepStrictEqual(f.transport.last?.body, payloadBytes);
              if (variant === "options") assert.equal(f.transport.last?.headers["x-bench"], "yes");
              if (variant === "signal-overload") assert.equal(f.transport.last?.signal, signal);
            },
            { dispose: f.dispose },
          );
        }
      }

      const stream = fixture(full);
      add(
        `HyperClient.stream/${mode}/fixed-transport-includes-drain`,
        async () => {
          const response = await stream.client.stream(url);
          let text = "";
          for await (const chunk of response.data) text += new TextDecoder().decode(chunk);
          return { response, text };
        },
        ({ response, text }) => {
          assert.equal(response.status, 200);
          assert.equal(text, "ok");
          assert.equal(stream.transport.last?.stream, true);
        },
        { dispose: stream.dispose },
      );

      for (const [method, expected] of [
        ["getTransportName", "FixedTransport"],
        ["getProtocolName", "RestProtocol"],
        ["getSenderName", "RestSender"],
        ["getReceiverName", "RestReceiver"],
      ] as const) {
        const f = fixture(full);
        add(
          `HyperClient.${method}/${mode}`,
          () => f.client[method](),
          (value) => assert.equal(value, expected),
          { dispose: f.dispose },
        );
      }

      const request = fixture(full);
      add(
        `HyperClient.request/${mode}/construct-only`,
        () => request.client.request(url),
        async (value) => {
          assert.ok(value instanceof RequestBuilder);
          assert.equal(await value.send(), "ok");
          assert.equal(request.transport.last?.url, url);
        },
        { dispose: request.dispose },
      );

      for (const overload of ["options", "port"] as const) {
        const f = fixture(full);
        add(
          `HyperClient.server/${mode}/${overload}/unstarted-facade`,
          () => (overload === "port" ? f.client.server(0) : f.client.server({ port: 0 })),
          (value) => {
            assert.ok(value instanceof HyperServer);
            assert.equal(f.transport.listens, 0);
          },
          { dispose: f.dispose },
        );
      }
      for (const explicit of [false, true]) {
        const f = fixture(full);
        add(
          `HyperClient.listen/${mode}/${explicit ? "explicit-rest" : "default-rest"}/fixed-transport-includes-close`,
          async () => {
            const server = await f.client.listen({
              port: 0,
              host: "127.0.0.1",
              ...(explicit ? { protocol: "rest" as const } : {}),
              handler: () => ({ body: "ok" }),
            });
            await server.close();
            return f.transport.serverCloses;
          },
          (value) => {
            assert.equal(value, f.transport.listens);
            assert.equal(f.transport.listener?.port, 0);
            assert.equal(f.transport.listener?.host, "127.0.0.1");
            assert.equal(typeof f.transport.listener?.onRequest, "function");
          },
          { iterations: 1_000, dispose: f.dispose },
        );
      }
    }
    // One idempotent factory-lifetime cleanup also covers partial setup failure.
    cases[0]!.dispose = async () => {
      await Promise.all(clients.map((client) => client.destroy()));
    };
    return cases;
  } catch (error) {
    await Promise.allSettled(clients.map((client) => client.destroy()));
    throw error;
  }
}

type Dispatch = {
  method: HttpMethod;
  url: string;
  options?: RestRequestOptions;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
};

/**
 * @ru Явная тестовая граница: перехватывает публичные _execute/head, не запускает Core.
 * @en Explicit test boundary capturing public _execute/head; does not run Core.
 * @returns A client-shaped dispatcher resolving captured arguments, with no retained history.
 */
function captureClient(): HyperClient {
  const boundary = {
    _execute: (
      method: HttpMethod,
      target: string,
      options?: RestRequestOptions,
      signal?: AbortSignal,
      metadata?: Record<string, unknown>,
    ) => Promise.resolve({ method, url: target, options, signal, metadata }),
    head: (target: string, options?: RestRequestOptions, signal?: AbortSignal) =>
      Promise.resolve({ method: "HEAD", url: target, options, signal }),
  };
  return boundary as unknown as HyperClient;
}

/**
 * @ru Создаёт ограниченные сценарии всех публичных методов RequestBuilder.
 * @en Creates bounded cases for every public RequestBuilder method.
 * @returns Setter/clone checks dispatch outside timing through a mocked client boundary.
 * Send cases use real Core/REST and fixed transport. Await checks and dispose only at factory end.
 */
export async function builderCases(): Promise<ClientCase[]> {
  const cases: ClientCase[] = [];
  const add = <T>(
    name: string,
    run: () => T,
    check: (value: Awaited<T>) => void | Promise<void>,
    options: Pick<ClientCase, "dispose" | "iterations"> = {},
  ) => {
    cases.push({ name, run, check, ...options });
  };
  const dispatch = (builder: RequestBuilder) => builder.send<Dispatch>();
  const checkDefaults = (value: Dispatch) => {
    assert.equal(value.method, "GET");
    assert.equal(value.url, url);
    assert.deepStrictEqual(value.options, {});
    assert.equal(value.signal, undefined);
    assert.equal(value.metadata, undefined);
  };
  const boundary = captureClient();
  add(
    "RequestBuilder.constructor/mocked-client-boundary",
    () => new RequestBuilder(url, boundary),
    async (value) => {
      assert.ok(value instanceof RequestBuilder);
      checkDefaults(await dispatch(value));
    },
  );

  const setter = (
    name: string,
    run: (builder: RequestBuilder) => RequestBuilder,
    check: (value: Dispatch) => void,
    seed: (builder: RequestBuilder) => RequestBuilder = (builder) => builder,
  ) => {
    const builder = seed(new RequestBuilder(url, captureClient()));
    add(
      `RequestBuilder.${name}/reused-builder/mocked-client-boundary`,
      () => run(builder),
      async (value) => {
        assert.equal(value, builder);
        const captured = await dispatch(value);
        assert.equal(captured.url, url);
        check(captured);
      },
    );
  };
  setter(
    "method",
    (b) => b.method("QUERY"),
    (v) => assert.equal(v.method, "QUERY"),
  );
  for (const method of methods.filter((method) => method !== "query")) {
    setter(
      method,
      (b) => b[method](),
      (v) => assert.equal(v.method, method.toUpperCase()),
    );
  }
  setter(
    "headers",
    (b) => b.headers({ "x-bench": "yes" }),
    (v) => assert.deepStrictEqual(v.options?.headers, { "x-seed": "keep", "x-bench": "yes" }),
    (b) => b.headers({ "x-seed": "keep", "x-bench": "old" }),
  );
  const body = { hello: "world" };
  setter(
    "body",
    (b) => b.body(body),
    (v) => assert.equal(v.options?.body, body),
  );
  setter(
    "jsonBody",
    (b) => b.jsonBody(body),
    (v) => {
      assert.equal(v.options?.body, body);
      assert.deepStrictEqual(v.options?.headers, {
        "Content-Type": "application/json; charset=utf-8",
      });
    },
  );
  setter(
    "query",
    (b) => b.query({ q: "a b", tags: ["a", null, "b"], zero: 0, flag: false, nil: null }),
    (v) =>
      assert.deepStrictEqual(v.options?.query, {
        seed: "keep",
        q: "a b",
        tags: ["a", "b"],
        zero: 0,
        flag: false,
      }),
    (b) => b.query({ seed: "keep", q: "old" }),
  );
  const signal = new AbortController().signal;
  setter(
    "signal",
    (b) => b.signal(signal),
    (v) => assert.equal(v.signal, signal),
  );
  // timeout() only stores a number; mocked dispatch avoids creating real timers during checks.
  setter(
    "timeout",
    (b) => b.timeout(1234),
    (v) => assert.equal(v.options?.timeout, 1234),
  );
  for (const format of [
    "json",
    "text",
    "xml",
    "html",
    "buffer",
    "stream",
  ] satisfies ResponseType[]) {
    setter(
      format,
      (b) => b[format](),
      (v) => assert.deepStrictEqual(v.metadata, { responseType: format }),
    );
  }

  const source = new RequestBuilder(url, captureClient())
    .post()
    .headers({ "x-seed": "yes" })
    .query({ q: "seed" })
    .body(body)
    .signal(signal)
    .timeout(1234)
    .json();
  add(
    "RequestBuilder.clone/configured/mocked-client-boundary",
    () => source.clone(),
    async (value) => {
      assert.notEqual(value, source);
      const captured = await dispatch(value);
      assert.equal(captured.method, "POST");
      assert.equal(captured.url, url);
      assert.equal(captured.signal, signal);
      assert.equal(captured.options?.body, body);
      assert.equal(captured.options?.timeout, 1234);
      assert.deepStrictEqual(captured.options?.headers, { "x-seed": "yes" });
      assert.deepStrictEqual(captured.options?.query, { q: "seed" });
      assert.deepStrictEqual(captured.metadata, { responseType: "json" });
      value.headers({ "x-clone": "only" }).query({ clone: true });
      const original = await dispatch(source);
      assert.deepStrictEqual(original.options?.headers, { "x-seed": "yes" });
      assert.deepStrictEqual(original.options?.query, { q: "seed" });
    },
  );

  const clients: HyperClient[] = [];
  try {
    for (const method of ["GET", "POST"] as const) {
      for (const query of ["empty", "mixed"] as const) {
        const builder = new RequestBuilder(url, captureClient()).method(method);
        if (method === "POST") builder.body("payload");
        if (query === "mixed") builder.query({ q: ["a", null, "b"], skip: null, empty: [] });
        add(
          `RequestBuilder.send-isolated/${method}/${query}/mocked-client-boundary`,
          () => dispatch(builder),
          (value) => {
            assert.equal(value.method, method);
            assert.equal(value.url, url);
            assert.deepStrictEqual(value.options, {
              ...(method === "POST" ? { body: "payload" } : {}),
              ...(query === "mixed" ? { query: { q: ["a", "b"] } } : {}),
            });
          },
        );
      }
    }
    for (const full of [false, true]) {
      const chainTransport = new FixedTransport();
      const chainClient = new HyperClient(config(full), chainTransport);
      clients.push(chainClient);
      add(
        `RequestBuilder.send/${full ? "full" : "bare"}/fresh-chain/fixed-transport`,
        () =>
          chainClient
            .request(url)
            .post()
            .headers({ "x-bench": "yes" })
            .query({ q: "a b" })
            .body("payload")
            .text()
            .send(),
        (value) => {
          assert.equal(value, "ok");
          assert.equal(chainTransport.last?.method, "POST");
          assert.equal(chainTransport.last?.url, `${url}?q=a%20b`);
          assert.equal(chainTransport.last?.headers["x-bench"], "yes");
          assert.deepStrictEqual(chainTransport.last?.body, payloadBytes);
        },
        { dispose: () => chainClient.destroy() },
      );
      for (const method of methods) {
        const transport = new FixedTransport();
        const client = new HyperClient(config(full), transport);
        clients.push(client);
        const builder = client
          .request(url)
          .method(method.toUpperCase() as HttpMethod)
          .headers({ "x-bench": "yes" })
          .query({ q: "a b" });
        if (["post", "put", "patch", "options", "query"].includes(method)) builder.body("payload");
        add(
          `RequestBuilder.send/${full ? "full" : "bare"}/${method}/reused-builder/fixed-transport`,
          () => builder.send(),
          (value) => {
            if (method === "head")
              assert.deepStrictEqual(value, { status: 200, headers: responseHeaders });
            else assert.equal(value, "ok");
            assert.equal(transport.last?.method, method.toUpperCase());
            assert.equal(transport.last?.url, `${url}?q=a%20b`);
            assert.equal(transport.last?.headers["x-bench"], "yes");
            if (["post", "put", "patch", "options", "query"].includes(method))
              assert.deepStrictEqual(transport.last?.body, payloadBytes);
          },
          { dispose: () => client.destroy() },
        );
      }
    }
    return cases;
  } catch (error) {
    await Promise.allSettled(clients.map((client) => client.destroy()));
    throw error;
  }
}
