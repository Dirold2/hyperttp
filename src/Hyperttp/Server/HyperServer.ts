import type {
  HyperProtocolName,
  HyperServerListenOptions,
  HyperServerProtocols,
  ProtocolServerHost,
  RouteHandler,
  ServerMiddleware,
  ServerOptions,
  RouteContext,
  RestRouteMethod,
  ServerRequestContext,
  TransportServer,
} from "@hyperttp/types";
import type { HyperCore } from "@hyperttp/core";
import type { HttpMethod, RestServerInput, RestServerResponse } from "@hyperttp/protocol-rest";

export type {
  RouteParams,
  RouteContext,
  RouteHandler,
  ServerMiddleware,
  ServerOptions,
} from "@hyperttp/types";

type Segment = { literal: string } | { param: string };
type ProtocolEndpoint = {
  protocol: HyperProtocolName;
  options: Omit<
    HyperServerListenOptions,
    "protocol" | "protocols" | "handler" | "port" | "host" | "signal"
  >;
  handler: ProtocolHandler;
};
type ProtocolHandler = (
  request: unknown,
  context: ServerRequestContext,
) => unknown | Promise<unknown>;
type Route<Services> = {
  segments: Segment[];
  handler: RouteHandler<Services>;
};
type RouteNode<Services> = {
  literals?: Map<string, RouteNode<Services>>;
  parameter?: RouteNode<Services>;
  methods?: Map<string, Route<Services>>;
  allow?: string;
};

/**
 * @ru Ищет наиболее конкретный путь независимо от метода, возвращаясь к параметрам при тупике.
 * @en Finds the most specific path independently of its method, backtracking to parameters on a dead end.
 * @param root - Route trie built during registration.
 * @param parts - Raw path segments; empty segments never match parameters.
 * @returns The best complete path node, or undefined. Uses no recursion for untrusted path depth.
 */
function findRouteNode<S>(root: RouteNode<S>, parts: string[]): RouteNode<S> | undefined {
  let node = root;
  let index = 0;
  let alternatives: Array<{ node: RouteNode<S>; index: number }> | undefined;
  while (true) {
    if (index === parts.length) {
      if (node.methods) return node;
    } else {
      const part = parts[index]!;
      const literal = node.literals?.get(part);
      const parameter = part !== "" ? node.parameter : undefined;
      if (literal) {
        if (parameter) (alternatives ??= []).push({ node: parameter, index: index + 1 });
        node = literal;
        index++;
        continue;
      }
      if (parameter) {
        node = parameter;
        index++;
        continue;
      }
    }
    const alternative = alternatives?.pop();
    if (!alternative) return undefined;
    node = alternative.node;
    index = alternative.index;
  }
}

function parsePath(path: string): Segment[] {
  if (!path.startsWith("/") || /[?#]/.test(path)) {
    throw new Error("[HyperServer] Route must be an absolute pathname without query or fragment.");
  }
  const names = new Set<string>();
  return path
    .split("/")
    .slice(1)
    .map((part): Segment => {
      if (!part.startsWith(":")) return { literal: part };
      const param = part.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(param) || names.has(param)) {
        throw new Error("[HyperServer] Invalid or duplicate path parameter.");
      }
      names.add(param);
      return { param };
    });
}

export type HyperServer<Services = Record<never, never>> = HyperServerImplementation<Services> &
  HyperServerProtocols<Services, HyperServer<Services>>;

/** Optional protocol server facade. Constructing it never opens a port. */
class HyperServerImplementation<Services = Record<never, never>> {
  private protocolEndpoint?: ProtocolEndpoint;
  private readonly protocolFacades = new Map<string, object>();
  private readonly routes: RouteNode<Services> = {};
  private readonly middleware: ServerMiddleware<Services>[] = [];
  private state: "configuring" | "starting" | "running" | "closing" | "closed" = "configuring";
  private startup?: Promise<TransportServer>;
  private closing?: Promise<void>;
  private readonly services: Services;
  private readonly options: ServerOptions<Services>;
  private readonly facade: HyperServer<Services>;

  constructor(
    private readonly core: HyperCore,
    options: ServerOptions<Services>,
  ) {
    if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
      throw new Error("[HyperServer] Port must be an integer between 0 and 65535.");
    }
    this.options = { ...options };
    this.services = options.services ?? (Object.freeze({}) as Services);
    // All fluent paths, including arrow functions, must return the public proxy.
    this.facade = new Proxy(this, {
      get: (target, key, receiver) => {
        if (Reflect.has(target, key) || typeof key !== "string")
          return Reflect.get(target, key, receiver);
        return (receiver as HyperServer<Services>).protocolFacade(key);
      },
    }) as unknown as HyperServer<Services>;
    return this.facade;
  }

  /** Lazily constructs protocol-owned namespaces from explicitly registered modules. */
  private protocolFacade(name: string): object | undefined {
    const cached = this.protocolFacades.get(name);
    if (cached) return cached;
    const factory = this.core.getProtocol(name)?.server;
    if (!factory) return undefined;
    const host: ProtocolServerHost<Services, HyperServer<Services>> = {
      services: this.services,
      configure: (options) => this.configureProtocol(options),
      registerRestRoutes: (methods, path, handler) =>
        this.registerRestRoutes(methods, path, handler),
    };
    const facade = factory(host);
    this.protocolFacades.set(name, facade);
    return facade;
  }

  private configureProtocol<P extends HyperProtocolName>(
    options: Omit<HyperServerListenOptions<P>, "port" | "host" | "signal">,
  ): HyperServer<Services> {
    this.assertConfiguring();
    if (this.protocolEndpoint)
      throw new Error("[HyperServer] Only one protocol endpoint per server is supported.");
    if (!options.protocol)
      throw new Error("[HyperServer] Protocol server facades must configure one protocol.");
    const { protocol, protocols: _protocols, handler, ...listener } = options;
    this.protocolEndpoint = {
      protocol,
      options: listener,
      handler: handler
        ? (handler as ProtocolHandler)
        : (request, context) => {
            const receiver = this.core.getProtocol(protocol)?.receiver;
            if (!receiver) throw new Error(`[HyperServer] Protocol "${protocol}" has no receiver.`);
            return receiver.handle(request, context);
          },
    };
    return this.facade;
  }

  readonly rest = {
    get: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("GET", path, handler),
    post: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("POST", path, handler),
    put: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("PUT", path, handler),
    patch: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("PATCH", path, handler),
    delete: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("DELETE", path, handler),
    head: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("HEAD", path, handler),
    options: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("OPTIONS", path, handler),
    query: <const P extends string>(
      path: P,
      handler: RouteHandler<Services, P>,
    ): HyperServer<Services> => this.route("QUERY", path, handler),
  };

  private assertConfiguring(): void {
    if (this.state !== "configuring")
      throw new Error("[HyperServer] Registration is closed after start or close.");
  }

  private route<P extends string>(
    method: HttpMethod,
    path: P,
    handler: RouteHandler<Services, P>,
  ): HyperServer<Services> {
    return this.registerRestRoutes([method], path, handler);
  }

  private registerRestRoutes<P extends string>(
    methods: readonly RestRouteMethod[],
    path: P,
    handler: RouteHandler<Services, P>,
  ): HyperServer<Services> {
    this.assertConfiguring();
    const segments = parsePath(path);
    let node = this.routes;
    for (const segment of segments) {
      if ("param" in segment) {
        node = node.parameter ??= {};
      } else {
        const literals = (node.literals ??= new Map());
        let child = literals.get(segment.literal);
        if (!child) {
          child = {};
          literals.set(segment.literal, child);
        }
        node = child;
      }
    }
    for (const method of methods) {
      if (node.methods?.has(method)) {
        throw new Error("[HyperServer] Duplicate route pattern for this method.");
      }
    }
    const handlers = (node.methods ??= new Map());
    for (const method of methods) {
      handlers.set(method, { segments, handler: handler as RouteHandler<Services> });
    }
    node.allow = [...handlers.keys()].sort().join(", ");
    return this.facade;
  }

  use(middleware: ServerMiddleware<Services>): HyperServer<Services> {
    this.assertConfiguring();
    this.middleware.push(middleware);
    return this.facade;
  }

  private async handle(
    request: RestServerInput,
    context: ServerRequestContext,
  ): Promise<RestServerResponse> {
    const parts = request.path.split("/").slice(1);
    // Select the path before the method: a static path must still produce 405 over a parameter route.
    const best = findRouteNode(this.routes, parts);
    const route = best?.methods?.get(request.method);
    const params: Record<string, string> = Object.create(null);
    try {
      route?.segments.forEach((segment, i) => {
        if ("param" in segment) params[segment.param] = decodeURIComponent(parts[i]!);
      });
    } catch {
      return { status: 400, body: "Malformed path parameter" };
    }
    const routeContext: RouteContext<Services> = {
      ...request,
      params,
      services: this.services,
      context,
    };
    const terminal = (): RestServerResponse | Promise<RestServerResponse> => {
      if (route) return route.handler(routeContext);
      if (best)
        return {
          status: 405,
          headers: { Allow: best.allow! },
        };
      return { status: 404 };
    };
    const dispatch = async (index: number): Promise<RestServerResponse> => {
      const middleware = this.middleware[index];
      if (!middleware) return terminal();
      let called = false;
      return middleware(routeContext, () => {
        if (called)
          return Promise.reject(new Error("[HyperServer] next() may only be called once."));
        called = true;
        return dispatch(index + 1);
      });
    };
    return dispatch(0);
  }

  /** Starts once; concurrent callers share startup. Failed startup closes this facade. */
  start(): Promise<TransportServer> {
    if (this.state === "closing" || this.state === "closed") {
      return Promise.reject(new Error("[HyperServer] Server is closed."));
    }
    if (this.startup) return this.startup;
    this.state = "starting";
    const endpoint = this.protocolEndpoint;
    const startup = endpoint
      ? this.core.listen({
          ...endpoint.options,
          protocols: ["rest", endpoint.protocol],
          port: this.options.port,
          host: this.options.host,
          signal: this.options.signal,
          handler: (request, context) =>
            context.protocol === "rest"
              ? this.handle(request as RestServerInput, context)
              : endpoint.handler(request, context),
        })
      : this.core.listen({
          protocol: "rest",
          port: this.options.port,
          host: this.options.host,
          signal: this.options.signal,
          handler: (request, context) => this.handle(request, context),
        });
    this.startup = startup.then(
      (handle) => {
        if (this.state === "starting") this.state = "running";
        return handle;
      },
      (error: unknown) => {
        if (this.state !== "closing") this.state = "closed";
        throw error;
      },
    );
    return this.startup;
  }

  /** Waits for pending startup and closes the Core-owned, idempotent handle. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.state = "closing";
    this.closing = (async () => {
      let handle: TransportServer | undefined;
      try {
        handle = await this.startup;
      } catch {
        /* Startup owns its error. */
      }
      try {
        await handle?.close();
      } finally {
        this.state = "closed";
      }
    })();
    return this.closing;
  }
}

/** The proxy supplies augmented namespaces; no class/interface merging is needed. */
export const HyperServer = HyperServerImplementation as {
  new <Services = Record<never, never>>(
    core: HyperCore,
    options: ServerOptions<Services>,
  ): HyperServer<Services>;
  readonly prototype: HyperServerImplementation;
};

/** Creates an optional server facade for an existing Core. */
export function createServer<S = Record<never, never>>(
  core: HyperCore,
  options: ServerOptions<S>,
): HyperServer<S> {
  return new HyperServer(core, options);
}
