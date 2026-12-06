import { createServer as createTcpServer } from "node:net";
import type { AddressInfo } from "node:net";
import { GrpcProtocol, encodeGrpcFrame } from "@hyperttp/protocol-grpc";
import { WebRtcProtocol } from "@hyperttp/protocol-webrtc";
import { RestProtocol } from "@hyperttp/protocol-rest";
import type { WebRtcSignalingHandler, WebRtcTransport } from "@hyperttp/transport-webrtc";
import { Http2Transport } from "@hyperttp/transport-node";
import { describe, expect, it, vi } from "vitest";
import type {
  AnyHyperProtocol,
  AnyHyperReceiver,
  TransportListenOptions,
  TransportRequest,
} from "@hyperttp/types";
import { HyperCore } from "@hyperttp/core";
import { HyperClient } from "../src/index.js";
import { createServer, HyperServer } from "../src/Hyperttp/Server/HyperServer.js";

function fixture(receivers: AnyHyperReceiver[] = [], protocols: AnyHyperProtocol[] = []) {
  let receive: TransportListenOptions["onRequest"] | undefined;
  const close = vi.fn(async () => {});
  const listen = vi.fn(async (options: TransportListenOptions) => {
    receive = options.onRequest;
    return { close };
  });
  const core = new HyperClient(
    { builtInPlugins: false, receivers, protocols },
    {
      execute: async () => {
        throw new Error("unexpected client request");
      },
      listen,
    },
  );
  const request = (url: string, method = "GET") => {
    if (!receive) throw new Error("not started");
    return Promise.resolve(
      receive({ protocol: "rest", url, method, headers: {} } as TransportRequest),
    );
  };
  return { core, listen, close, request };
}

async function getAvailablePort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

describe("optional server facade", () => {
  it("preserves the public constructor and fluent proxy identity", async () => {
    const core = new HyperCore();
    const server = new HyperServer(core, { port: 0, services: { token: "test" } });
    expect(server).toBeInstanceOf(HyperServer);
    expect(server.use((_context, next) => next())).toBe(server);
    expect(server.rest.get("/", ({ services }) => ({ body: services.token }))).toBe(server);
    await server.close();
    await core.destroy();
  });
  it("defers startup, shares concurrent startup and routes typed services and decoded params", async () => {
    const { core, listen, close, request } = fixture();
    const find = vi.fn((id: string) => ({ id }));
    const server = core.server(3000, { services: { users: { find } } });
    server.rest.get("/users/:id", ({ params, services, query }) => {
      expect(query.q).toEqual(["a", "b"]);
      return { body: services.users.find(params.id) };
    });
    expect(listen).not.toHaveBeenCalled();
    const first = server.start();
    expect(server.start()).toBe(first);
    await first;
    expect(listen).toHaveBeenCalledTimes(1);
    const response = await request("/users/a%20b?q=a&q=b");
    expect(response.status).toBe(200);
    expect(find).toHaveBeenCalledWith("a b");
    await server.close();
    await core.destroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("matches static routes first and distinguishes 404, 405 and invalid encoding", async () => {
    const { core, request } = fixture();
    const server = core.server(0);
    server.rest.get("/users/:id", () => ({ body: "dynamic" }));
    server.rest.post("/users/me", () => ({ body: "static" }));
    await server.start();
    expect((await request("/missing")).status).toBe(404);
    const disallowed = await request("/users/me");
    expect(disallowed.status).toBe(405);
    expect(disallowed.headers.Allow).toBe("POST");
    expect((await request("/users/%ZZ")).status).toBe(400);
    expect((await request("/users/x", "HEAD")).status).toBe(405);
    await core.destroy();
  });

  it("backtracks from literal dead ends and preserves per-method parameter names", async () => {
    const { core, request } = fixture();
    const server = core.server(0);
    server.rest.get("/users/me/detail", () => ({ body: "static" }));
    server.rest.get("/users/:id/profile", ({ params }) => ({ body: params.id }));
    server.rest.post("/users/:name/profile", ({ params }) => ({ body: params.name }));
    server.rest.get("/:group/:id/settings", ({ params }) => ({ body: params.group }));
    await server.start();
    try {
      expect((await request("/users/me/detail")).body).toEqual(Buffer.from("static"));
      expect((await request("/users/me/profile")).body).toEqual(Buffer.from("me"));
      expect((await request("/users/alice/profile", "POST")).body).toEqual(Buffer.from("alice"));
      expect((await request("/users/me/settings")).body).toEqual(Buffer.from("users"));
      const disallowed = await request("/users/me/profile", "DELETE");
      expect(disallowed.status).toBe(405);
      expect(disallowed.headers.Allow).toBe("GET, POST");
      expect((await request("/users/me/missing")).status).toBe(404);
      expect((await request("/users//profile")).status).toBe(404);
    } finally {
      await core.destroy();
    }
  });

  it("supports incoming and outgoing middleware and short circuit", async () => {
    const { core, request } = fixture();
    const server = core.server(0);
    const events: string[] = [];
    server.use(async (_ctx, next) => {
      events.push("in");
      const response = await next();
      events.push("out");
      return { ...response, headers: { "x-test": "yes" } };
    });
    server.rest.get("/", () => {
      events.push("handler");
      return { status: 201 };
    });
    await server.start();
    expect((await request("/")).headers["x-test"]).toBe("yes");
    expect(events).toEqual(["in", "handler", "out"]);
    expect(() => server.rest.get("/late", () => ({}))).toThrow("Registration is closed");
    await core.destroy();

    const second = fixture();
    const blocked = second.core.server(0);
    const handler = vi.fn(() => ({}));
    blocked.use(() => ({ status: 403 }));
    blocked.rest.get("/", handler);
    await blocked.start();
    expect((await second.request("/")).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    await second.core.destroy();
  });

  it("rejects duplicate patterns and unsafe parameter syntax without rejecting prototype names", async () => {
    const { core, request } = fixture();
    const server = core.server(0);
    server.rest.get("/:constructor/:__proto__", ({ params }) => {
      expect(Object.getPrototypeOf(params)).toBeNull();
      return { body: [params.constructor, params.__proto__] };
    });
    expect(() => server.rest.get("/:a/:b", () => ({}))).toThrow("Duplicate route");
    expect(() => server.rest.get("/:a/:a", () => ({}))).toThrow("parameter");
    expect(() => server.rest.get("relative", () => ({}))).toThrow("pathname");
    await server.start();
    expect((await request("/one/two")).status).toBe(200);
    await core.destroy();
  });

  it("close waits for pending startup and is idempotent", async () => {
    let finish!: () => void;
    const ready = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const close = vi.fn(async () => {});
    const core = new HyperCore(
      { protocols: [RestProtocol] },
      {
        execute: async () => {
          throw new Error("unused");
        },
        listen: async () => {
          await ready;
          return { close };
        },
      },
    );
    const server = createServer(core, { port: 0 });
    const startup = server.start();
    const closing = server.close();
    expect(server.close()).toBe(closing);
    await expect(server.start()).rejects.toThrow("closed");
    finish();
    await startup;
    await closing;
    await core.destroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("handles failed startup and closing before start", async () => {
    const core = new HyperClient({ builtInPlugins: false });
    const server = core.server(0);
    await server.close();
    await expect(server.start()).rejects.toThrow("closed");
    expect(() => core.server(NaN)).toThrow("Port");
    await core.destroy();
    const failed = core.server(0);
    await expect(failed.start()).rejects.toThrow();
    await failed.close();
  });

  it("routes through Core server response/error hooks without client hooks", async () => {
    const { core, request } = fixture();
    const client = vi.fn();
    const settled = vi.fn();
    core.use({
      name: "server-check",
      onRequest: client,
      onServerResponse: (response) => ({
        ...response,
        headers: { ...response.headers, "x-plugin": "yes" },
      }),
      onServerError: () => ({ status: 503, headers: {}, body: "recovered" }),
      onServerSettled: settled,
    });
    const server = core.server(0);
    server.rest.get("/ok", () => ({ body: "ok" }));
    server.rest.get("/error", () => {
      throw new Error("handler failed");
    });
    await server.start();
    expect((await request("/ok")).headers["x-plugin"]).toBe("yes");
    const recovered = await request("/error");
    expect(recovered.status).toBe(503);
    expect(recovered.headers["x-plugin"]).toBe("yes");
    expect(client).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(2);
    await core.destroy();
  });

  it("rejects repeated next and propagates handler failure through server hooks", async () => {
    const { core, request } = fixture();
    const server = core.server(0);
    server.use(async (_ctx, next) => {
      await next();
      return next();
    });
    server.rest.get("/", () => ({}));
    await server.start();
    await expect(request("/")).rejects.toThrow("next()");
    await core.destroy();
  });
});

// Compile-time checks are deliberately not executed.
function typeContracts(core: HyperClient) {
  const server = core.server(0, { services: { users: { find: (id: string) => id } } });
  server.rest.get("/users/:id", ({ params, services, body }) => {
    services.users.find(params.id);
    // @ts-expect-error Path has no missing parameter.
    void params.missing;
    // @ts-expect-error Unvalidated body remains unknown.
    void body.value;
    // @ts-expect-error Services are inferred, not a string dictionary.
    void services.missing;
    return { status: 204 };
  });
}
void typeContracts;

declare module "@hyperttp/types" {
  interface ProtocolServerRequestMap {
    "test-server": { message: string };
  }
  interface ProtocolServerResponseMap {
    "test-server": { reply: string };
  }
  interface HyperServerProtocols<_Services, _Server> {
    readonly "test-server": {
      handle(
        handler: import("@hyperttp/types").ProtocolRouteHandler<"test-server", _Services>,
      ): _Server;
    };
  }
}

describe("external server facade", () => {
  it("loads a protocol-owned namespace and injects typed services", async () => {
    const factory = vi.fn();
    const { core, listen, close, request } = fixture(
      [],
      [
        RestProtocol,
        {
          protocol: "test-server",
          receiver: {
            protocol: "test-server",
            receive: (request: TransportRequest) => request.body,
            handle: () => ({}),
            respond: (body: unknown) => ({ status: 200, headers: {}, body }),
          },
          server: (host) => {
            factory();
            return {
              handle: (
                handler: import("@hyperttp/types").ProtocolRouteHandler<
                  "test-server",
                  typeof host.services
                >,
              ) =>
                host.configure({
                  protocol: "test-server",
                  handler: (request, context) =>
                    handler({ request, context, services: host.services }),
                }),
            };
          },
        },
      ],
    );
    const services = { prefix: "reply:", close: vi.fn() };
    const server = core.server({ port: 0, services });
    expect(server["test-server"]).toBe(server["test-server"]);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(
      server["test-server"].handle(({ request, services: injected }) => ({
        reply: injected.prefix + request.message,
      })),
    ).toBe(server);
    server.rest.get("/health", () => ({ body: "ok" }));
    await server.start();
    expect(new TextDecoder().decode((await request("/health")).body as Uint8Array)).toEqual("ok");
    const options = listen.mock.calls[0]![0];
    const response = await options.onRequest!({
      protocol: "test-server",
      method: "POST",
      url: "/",
      headers: {},
      body: { message: "hello" },
    });
    expect(response.body).toEqual({ reply: "reply:hello" });
    expect(() => server["test-server"].handle(() => ({ reply: "late" }))).toThrow(
      "Registration is closed",
    );
    await server.close();
    expect(close).toHaveBeenCalledTimes(1);
    expect(services.close).not.toHaveBeenCalled();
    await core.destroy();
  });
});

describe("WebRTC REST signaling facade", () => {
  it("registers one application-owned signaling handler on the REST listener", async () => {
    const { core, listen, request } = fixture([], [RestProtocol, WebRtcProtocol]);
    const services = { token: "trusted", close: vi.fn() };
    const signaling: WebRtcSignalingHandler = {
      handle: vi.fn(async () => ({ status: 204, headers: {}, body: "" })),
      close: vi.fn(async () => {}),
      closeServerSession: vi.fn(async () => {}),
    };
    let signalingOptions: TransportListenOptions | undefined;
    const transport = {
      createSignalingHandler: vi.fn((options: TransportListenOptions) => {
        signalingOptions = options;
        return signaling;
      }),
    } as unknown as WebRtcTransport;
    const server = core.server({ port: 0, services });

    expect(
      server.webrtc.signal("/signal", {
        transport,
        authorize: ({ request, services: injected }) =>
          request.headers.authorization === injected.token,
      }),
    ).toBe(signaling);
    expect(transport.createSignalingHandler).toHaveBeenCalledTimes(1);

    await server.start();
    expect(listen).toHaveBeenCalledWith(
      expect.objectContaining({ onRequest: expect.any(Function) }),
    );
    expect((await request("/signal", "POST")).status).toBe(204);
    expect(signaling.handle).toHaveBeenCalledWith(
      expect.objectContaining({ protocol: "webrtc", method: "POST", url: "/signal" }),
    );
    expect(
      await signalingOptions?.signaling?.authorize?.({
        protocol: "webrtc",
        method: "POST",
        url: "/signal",
        headers: { authorization: "trusted" },
      }),
    ).toBe(true);

    await server.close();
    expect(signaling.close).not.toHaveBeenCalled();
    expect(services.close).not.toHaveBeenCalled();
    await core.destroy();
  });
});

describe("REST and gRPC HTTP/2 listener", () => {
  it("serves framed gRPC responses and trailers alongside REST", async () => {
    const port = await getAvailablePort();
    const serverTransport = new Http2Transport();
    const core = new HyperClient(
      { builtInPlugins: false, customTransport: serverTransport, protocols: [GrpcProtocol] },
      serverTransport,
    );
    const server = core.server({ host: "127.0.0.1", port });
    server.rest.get("/health", () => ({ body: "ok" }));
    server.grpc.handle(({ request }) => ({ body: request.message }));
    const client = new Http2Transport({ baseUrl: `http://127.0.0.1:${port}` });

    try {
      await server.start();
      const rest = await client.execute({
        method: "GET",
        url: "/health",
        protocol: "rest",
        headers: {},
      });
      expect(new TextDecoder().decode(rest.body as Uint8Array)).toBe("ok");

      const payload = new Uint8Array([10, 20, 30]);
      const grpc = await client.execute({
        method: "POST",
        url: "/example.Echo/Unary",
        protocol: "grpc",
        headers: { "content-type": "application/grpc", te: "trailers" },
        body: encodeGrpcFrame(payload),
      });
      expect(grpc.headers["content-type"]).toBe("application/grpc");
      expect(new Uint8Array(grpc.body as Uint8Array)).toEqual(encodeGrpcFrame(payload));
      expect(grpc.trailers?.["grpc-status"]).toBe("0");
    } finally {
      await client.destroy();
      await server.close();
      await core.destroy();
    }
  });
});
