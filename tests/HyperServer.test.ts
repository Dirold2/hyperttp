import { GrpcProtocol } from "@hyperttp/protocol-grpc";
import { RestProtocol } from "@hyperttp/protocol-rest";
import type { TransportListenOptions, TransportRole } from "@hyperttp/types";
import { describe, expect, it, vi } from "vitest";
import { HyperClient } from "../src/index.js";

function capabilityTransport(check: (capability: string, role: TransportRole) => boolean) {
  const close = vi.fn(async () => {});
  const listen = vi.fn(async (_options: TransportListenOptions) => ({ close }));

  const supports = vi.fn((capability: string, role: TransportRole = "client") =>
    check(capability, role),
  );

  const transport = {
    supports,
    async execute() {
      throw new Error("Unexpected client request");
    },
    listen,
  };

  return { transport, supports, listen, close };
}

describe("server transport capability roles", () => {
  it("starts HyperServer with a server-only fixed transport", async () => {
    const { transport, supports, listen, close } = capabilityTransport(
      (capability, role) => capability === "rest" && role === "server",
    );

    const client = new HyperClient({ builtInPlugins: false, protocols: [RestProtocol] }, transport);
    const server = client.server(0);

    try {
      await server.start();

      expect(supports).toHaveBeenCalledWith("rest", "server");
      expect(listen).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
      await client.destroy();
    }

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("rejects a client-only fixed transport through HyperClient.listen", async () => {
    const { transport, supports, listen } = capabilityTransport(
      (capability, role) => capability === "rest" && role === "client",
    );

    const client = new HyperClient({ builtInPlugins: false, protocols: [RestProtocol] }, transport);

    try {
      await expect(client.listen({ protocol: "rest", port: 0 })).rejects.toThrow(
        'Custom transport does not support protocol "rest".',
      );

      expect(supports).toHaveBeenCalledWith("rest", "server");
      expect(listen).not.toHaveBeenCalled();
    } finally {
      await client.destroy();
    }
  });

  it("requires server-side HTTP/2 support for a fixed REST + gRPC listener", async () => {
    const { transport, supports, listen } = capabilityTransport(
      (capability, role) =>
        capability === "rest" ||
        capability === "grpc" ||
        (capability === "http/2" && role === "client"),
    );

    const client = new HyperClient(
      {
        builtInPlugins: false,
        protocols: [GrpcProtocol],
      },
      transport,
    );
    const server = client.server(0);

    server.grpc.handle(({ request }) => ({
      body: request.message,
    }));

    try {
      await expect(server.start()).rejects.toThrow(
        "Custom transport does not declare HTTP/2 support for the requested role.",
      );

      expect(supports).toHaveBeenCalledWith("rest", "server");
      expect(supports).toHaveBeenCalledWith("grpc", "server");
      expect(supports).toHaveBeenCalledWith("http/2", "server");
      expect(listen).not.toHaveBeenCalled();
    } finally {
      await server.close();
      await client.destroy();
    }
  });
});
