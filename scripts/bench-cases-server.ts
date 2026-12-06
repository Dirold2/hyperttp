import assert from "node:assert/strict";
import { HyperCore } from "@hyperttp/core";
import { GrpcProtocol } from "@hyperttp/protocol-grpc";
import type { RestServerInput, RestServerResponse } from "@hyperttp/protocol-rest";
import type {
  HyperServerListenOptions,
  RouteHandler,
  ServerMiddleware,
  ServerRequestContext,
  TransportServer,
} from "@hyperttp/types";
import { createServer, HyperServer } from "../src/Hyperttp/Server/HyperServer.js";

interface ServerCase {
  name: string;
  run: () => unknown | Promise<unknown>;
  check: (value: any) => void;
  dispose?: () => unknown | Promise<unknown>;
  iterations?: number;
}

/**
 * @ru Изолирует фасад: перехватывает публичный listen без Core pipeline и сети.
 * @en Isolates the facade by capturing public listen without the Core pipeline or network.
 * @returns A bounded Core-shaped test host; each listen replaces the captured handler.
 */
function isolatedHost() {
  let handler: HyperServerListenOptions<"rest">["handler"];
  let listens = 0;
  let closes = 0;
  const handle: TransportServer = {
    close: () => {
      closes++;
    },
  };
  const surface = {
    listen: async (options: HyperServerListenOptions<"rest">): Promise<TransportServer> => {
      handler = options.handler;
      listens++;
      return handle;
    },
    getProtocol: () => undefined,
  };
  // Only this explicit test boundary substitutes Core. No private server API is used.
  const core = surface as unknown as HyperCore;
  return {
    core,
    handle,
    counts: () => ({ listens, closes }),
    captured: () => {
      if (!handler) throw new Error("Benchmark fixture did not capture a REST listen handler");
      return handler;
    },
  };
}

/**
 * @ru Создаёт сценарии публичного HyperServer; проверки и освобождение выполняются вне замеров.
 * @en Creates public HyperServer cases; validation and fixture disposal run outside measurements.
 * @returns Independent cases. Await factory setup, await only asynchronous runs, check resolved
 * results outside timed loops, and call every dispose in finally. Registration includes fresh
 * server construction. Router cases reuse parsed input/context and exclude parsing, serialization,
 * Core hooks and network I/O. Lifecycle cases use a Core-shaped host, not real socket startup.
 */
export async function serverCases(): Promise<ServerCase[]> {
  const cases: ServerCase[] = [];
  const core = new HyperCore({ protocols: [GrpcProtocol] });
  const add = <T>(
    name: string,
    run: () => T,
    check: (value: Awaited<T>) => void,
    options: Pick<ServerCase, "dispose" | "iterations"> = {},
  ) => {
    cases.push({ name, run, check, ...options });
  };
  const options = { port: 0, services: { token: "bench" } };
  type Services = typeof options.services;
  const route: RouteHandler<Services> = ({ services }) => ({ status: 200, body: services.token });
  const middleware: ServerMiddleware<Services> = (_context, next) => next();
  const checkServer = (server: HyperServer<Services>) => {
    assert.ok(server instanceof HyperServer);
    assert.equal(server.use(middleware), server);
    assert.equal(server.rest.get("/check", route), server);
  };

  // A single real Core is prepared once; unstarted facades do not register Core listeners.
  add("HyperServer.constructor/real-core", () => new HyperServer(core, options), checkServer, {
    dispose: () => core.destroy(),
  });
  add("HyperServer.createServer/real-core", () => createServer(core, options), checkServer);

  const methods = ["get", "post", "put", "patch", "delete", "head", "options", "query"] as const;
  for (const method of methods) {
    add(
      `HyperServer.rest.${method}/fresh-server`,
      () => {
        const server = createServer(core, options);
        return { server, result: server.rest[method]("/users/:id", route) };
      },
      ({ server, result }) => {
        assert.equal(result, server);
        assert.throws(() => server.rest[method]("/users/:other", route), /Duplicate route/);
      },
    );
  }
  add(
    "HyperServer.use/fresh-server",
    () => {
      const server = createServer(core, options);
      return { server, result: server.use(middleware) };
    },
    ({ server, result }) => {
      assert.equal(result, server);
      assert.ok(server instanceof HyperServer);
    },
  );

  add(
    "HyperServer.protocol.grpc/cold-fresh-server",
    () => {
      const server = createServer(core, options);
      return { server, facade: server.grpc };
    },
    ({ server, facade }) => {
      assert.equal(typeof facade.handle, "function");
      assert.equal(server.grpc, facade);
      assert.equal(
        facade.handle(() => ({ body: new Uint8Array([1, 2, 3]) })),
        server,
      );
      assert.throws(() => facade.handle(() => ({})), /Only one protocol endpoint/);
    },
  );
  const namespaceServer = createServer(core, options);
  const namespace = namespaceServer.grpc;
  add(
    "HyperServer.protocol.grpc/cached",
    () => namespaceServer.grpc,
    (value) => assert.equal(value, namespace),
  );

  const context: ServerRequestContext = {
    protocol: "rest",
    requestId: "bench",
    startTime: 0,
    meta: {},
    state: {},
  };
  const input = (path: string, method = "GET"): RestServerInput => ({
    method,
    path,
    headers: {},
    query: { q: ["a", "b"] },
  });
  const disposers: Array<() => Promise<void>> = [];
  try {
    /**
     * @ru Готовит роутер через публичные регистрацию и start до измерений.
     * @en Prepares the router through public registration and start before measurements.
     * @param label - Case suffix, explicitly identifying the isolated host.
     * @param setup - Untimed route and middleware registration.
     * @param request - Reusable parsed REST input; not mutated by these fixtures.
     * @param expected - Application response before receiver serialization/defaults.
     * @returns Resolves when the captured public handler is ready to benchmark.
     */
    const router = async (
      label: string,
      setup: (server: HyperServer<Services>) => void,
      request: RestServerInput,
      expected: RestServerResponse,
    ) => {
      const host = isolatedHost();
      const server = createServer(host.core, options);
      disposers.push(() => server.close());
      setup(server);
      await server.start();
      const handler = host.captured();
      add(
        `HyperServer.router/core-shaped/${label}`,
        () => handler(request, context),
        (value) => assert.deepStrictEqual(value, expected),
        { dispose: () => server.close() },
      );
    };
    const users = (server: HyperServer<Services>) => {
      server.rest.get("/users/:id", ({ params, services, query, context: ctx }) => ({
        status: 200,
        body: { id: params.id, token: services.token, query: query.q, requestId: ctx.requestId },
      }));
      // Static routes must win even when the parameter route was registered first.
      server.rest.get("/users/me", route);
      server.rest.post("/users/me", route);
    };
    await router("static-precedence", users, input("/users/me"), { status: 200, body: "bench" });
    await router("param-decode-services-query", users, input("/users/a%20b"), {
      status: 200,
      body: { id: "a b", token: "bench", query: ["a", "b"], requestId: "bench" },
    });
    await router("404", users, input("/missing"), { status: 404 });
    await router("405-static-over-param", users, input("/users/me", "PUT"), {
      status: 405,
      headers: { Allow: "GET, POST" },
    });
    await router("malformed-param", users, input("/users/%ZZ"), {
      status: 400,
      body: "Malformed path parameter",
    });
    await router(
      "middleware-in-out",
      (server) => {
        server.use(async (ctx, next) => {
          const response = await next();
          return { ...response, headers: { ...response.headers, "x-outer": ctx.services.token } };
        });
        server.use(async (_ctx, next) => {
          const response = await next();
          return { ...response, headers: { ...response.headers, "x-inner": "yes" } };
        });
        server.rest.get("/", route);
      },
      input("/"),
      { status: 200, body: "bench", headers: { "x-inner": "yes", "x-outer": "bench" } },
    );
    await router(
      "middleware-short-circuit",
      (server) => {
        server.use(() => ({ status: 403, body: "blocked" }));
        server.rest.get("/", () => {
          throw new Error("Short circuit reached route");
        });
      },
      input("/"),
      { status: 403, body: "blocked" },
    );

    for (const size of [1, 10, 100, 1_000]) {
      const setup = (server: HyperServer<Services>) => {
        for (let i = 0; i < size; i++) {
          server.rest.get(`/routes/${i}`, () => ({ status: 200, body: i }));
        }
      };
      await router(`table-${size}/last-hit`, setup, input(`/routes/${size - 1}`), {
        status: 200,
        body: size - 1,
      });
      await router(`table-${size}/miss`, setup, input("/routes/missing"), { status: 404 });
    }

    // New facade/host per cycle: no listener registry or closed-server accumulation.
    // This intentionally includes construction + start + close, not OS/network lifecycle.
    add(
      "HyperServer.lifecycle/core-shaped/fresh-start-close",
      async () => {
        const host = isolatedHost();
        const server = createServer(host.core, options);
        const first = server.start();
        const second = server.start();
        const handle = await first;
        const closing = server.close();
        const repeated = server.close();
        await closing;
        return {
          handle,
          expectedHandle: host.handle,
          sharedStart: first === second,
          sharedClose: closing === repeated,
          counts: host.counts(),
        };
      },
      (value) => {
        assert.equal(value.handle, value.expectedHandle);
        assert.equal(value.sharedStart, true);
        assert.equal(value.sharedClose, true);
        assert.deepStrictEqual(value.counts, { listens: 1, closes: 1 });
      },
      { iterations: 1_000 },
    );

    const runningHost = isolatedHost();
    const running = createServer(runningHost.core, options);
    disposers.push(() => running.close());
    const startup = running.start();
    await startup;
    add(
      "HyperServer.start/core-shaped/already-running",
      () => running.start(),
      (value) => {
        assert.equal(value, runningHost.handle);
        assert.equal(running.start(), startup);
        assert.deepStrictEqual(runningHost.counts(), { listens: 1, closes: 0 });
      },
      { iterations: 1_000, dispose: () => running.close() },
    );

    const closedHost = isolatedHost();
    const closed = createServer(closedHost.core, options);
    await closed.start();
    const closing = closed.close();
    await closing;
    add(
      "HyperServer.close/core-shaped/already-closed",
      () => closed.close(),
      (value) => {
        assert.equal(value, undefined);
        assert.equal(closed.close(), closing);
        assert.deepStrictEqual(closedHost.counts(), { listens: 1, closes: 1 });
      },
      { iterations: 1_000, dispose: () => closed.close() },
    );
    return cases;
  } catch (error) {
    await Promise.allSettled(disposers.map((dispose) => dispose()));
    await core.destroy();
    throw error;
  }
}
