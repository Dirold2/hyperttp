import { RestProtocol } from "@hyperttp/protocol-rest";
import type {
  AnyHyperProtocol,
  HyperProtocolName,
  HyperPlugin,
  HyperTransport,
  HyperClientOptions,
  HyperProtocols,
  UniversalResponse,
  HyperServerListenOptions,
  TransportServer,
} from "@hyperttp/types";
import { deepMerge, HyperCore, KNOWN_PROTOCOLS } from "@hyperttp/core";
import { withCache } from "@hyperttp/cache";
import { withInflight } from "@hyperttp/inflight";
import { withInterceptors } from "@hyperttp/interceptors";
import { withMetrics } from "@hyperttp/metrics";
import { withParser } from "@hyperttp/parser";
import { withQueue } from "@hyperttp/queue";
import { withRateLimit } from "@hyperttp/ratelimit";
import { createRetryPlugin } from "@hyperttp/retry";
import { withSerializer } from "@hyperttp/serializer";
import { defaultConfig } from "../defaultConfig.js";
import { RequestBuilder, type ResponseType } from "../Utils/RequestBuilder.js";
import type { HttpMethod, RestInput, RestRequestOptions } from "@hyperttp/protocol-rest";
import { withCrypto } from "@hyperttp/crypto";
import { withAuth } from "@hyperttp/auth";

import { createServer, type HyperServer, type ServerOptions } from "../Server/HyperServer.js";

/**
 * @ru Параметры REST-запроса с выбором формата ответа для shortcut-методов.
 * @en REST request options with a response format override for shortcut methods.
 */
export type ShortcutRequestOptions = RestRequestOptions & {
  /**
   * @ru Формат ответа, передаваемый плагинам через метаданные запроса.
   * @en Response format forwarded to plugins through request metadata.
   */
  responseType?: ResponseType;
};

declare module "@hyperttp/types" {
  interface HyperClientOptions {
    /**
     * @ru Базовый URL для разрешения адресов высокоуровневых методов; без него адрес передаётся как есть.
     * @en Base URL for high-level methods; when absent, URLs are forwarded unchanged.
     */
    baseURL?: string;
    /**
     * @ru При false отключает автоматическую регистрацию встроенных плагинов клиента.
     * @en Set to false to disable automatic registration of the client's built-in plugins.
     * @defaultValue true
     */
    builtInPlugins?: boolean;
  }
}

/**
 * @ru Высокоуровневый HTTP-клиент с автоматической регистрацией плагинов
 * (сериализация, парсинг, очередь, rate limit, inflight, кэш, перехватчики, метрики).
 * Делегирует выполнение запросов ядру HyperCore и извлекает тело ответа.
 * @en High-level HTTP client with automatic plugin registration
 * (serialization, parsing, queue, rate limit, inflight, cache, interceptors, metrics).
 * Delegates request execution to the HyperCore core and extracts the response body.
 */
// oxlint-disable-next-line no-unsafe-declaration-merging
export interface HyperClient extends HyperProtocols {}

/**
 * @ru Клиент с REST-shortcut-методами и пространствами имён протоколов, делегированными ядру.
 * @en Client with REST shortcuts and protocol namespaces delegated to the core.
 */
export class HyperClient {
  private readonly _engine: HyperCore;
  private readonly _config: HyperClientOptions;
  private readonly _transport?: HyperTransport;

  /**
   * @ru Проверяет, является ли значение AbortSignal текущего окружения.
   * @en Checks whether a value is an AbortSignal from the current realm.
   * @param value - Value received through a shortcut overload.
   * @returns Whether the current realm's AbortSignal constructor recognizes the value.
   */
  private isAbortSignal(value: unknown): value is AbortSignal {
    return typeof AbortSignal !== "undefined" && value instanceof AbortSignal;
  }

  /**
   * @ru Объединяет разные сигналы отмены в новый сигнал для каждого запроса.
   * Единственный сигнал или одинаковые сигналы возвращаются без обёртки.
   * @en Combines distinct cancellation signals into a fresh signal per request.
   * A single signal or identical signals are returned without wrapping.
   * @param optionSignal - Cancellation signal from request options.
   * @param signal - Additional positional cancellation signal.
   * @returns The existing signal, undefined, or an AbortSignal.any composite retaining the first abort reason.
   */
  private combineSignals(
    optionSignal?: AbortSignal,
    signal?: AbortSignal,
  ): AbortSignal | undefined {
    if (!optionSignal || !signal || optionSignal === signal) {
      return signal ?? optionSignal;
    }

    return AbortSignal.any([optionSignal, signal]);
  }

  /**
   * @ru Создаёт ядро, объединяет настройки с defaults и подключает встроенные плагины, если они не отключены.
   * Сохраняет настроенный REST-протокол; при его отсутствии регистрирует стандартный.
   * @en Creates the core, merges settings with defaults, and registers built-in plugins unless disabled.
   * Preserves an existing REST protocol registration, otherwise registering the default.
   * @param config - Client and core options merged with defaultConfig.
   * @param transport - Optional transport forwarded to the core without cloning.
   * @throws {TypeError} If a protocol namespace conflicts with the client API.
   */
  constructor(config: HyperClientOptions = defaultConfig, transport?: HyperTransport) {
    this._config = deepMerge(
      defaultConfig as Record<string, unknown>,
      config as Record<string, unknown>,
    ) as HyperClientOptions;
    // Transport instances have identity and lifecycle ownership; never deep-clone them.
    if (config.customTransport) this._config.customTransport = config.customTransport;
    this._transport = transport;

    this._engine = new HyperCore(this._config, transport);

    if (this._config.builtInPlugins !== false) {
      this.useDefaultPlugins();
    }
    if (!this._engine.getProtocol("rest")) {
      this.registerProtocol(RestProtocol);
    }
    this.exposeProtocolNamespaces();
  }

  /**
   * @ru Регистрирует реализацию протокола в ядре.
   * @en Registers a protocol implementation with the core.
   * @typeParam P - Protocol identifier.
   * @param protocol - Protocol implementation forwarded unchanged.
   */
  private registerProtocol<P extends HyperProtocolName>(protocol: AnyHyperProtocol<P>): void {
    this._engine.registerProtocol(protocol);
  }

  /**
   * @ru Создаёт встроенные плагины для этого клиента в порядке регистрации.
   * Auth добавляется только при наличии настроек; parser не добавляется при responseConverter: false.
   * @en Creates built-in plugins for this client in registration order.
   * Auth requires configuration; parser is omitted when responseConverter is false.
   */
  private useDefaultPlugins(): void {
    this.use(createRetryPlugin());
    this.use(withInterceptors(this._config.interceptors));
    if (this._config.auth) {
      this.use(withAuth(this._config.auth));
    }
    this.use(withSerializer(this._config.serializer));
    this.use(withMetrics(this._config.metrics));
    this.use(withInflight(this._config.inflight));
    this.use(withCache(this._config.cache));
    this.use(withRateLimit(this._config.rateLimit));
    this.use(withQueue(this._config.queue));
    this.use(withCrypto());
    if (this._config.responseConverter !== false) {
      this.use(withParser(this._config.responseConverter));
    }
  }

  /**
   * @ru Возвращает имена встроенных и сконфигурированных протоколов, чьи
   * пространства имён должны быть доступны на клиенте.
   * @en Returns names of built-in and configured protocols whose namespaces
   * should be exposed on the client.
   * @returns A fresh set of unique protocol names in insertion order.
   */
  private getProtocolNamespaceNames(): Set<HyperProtocolName> {
    const names = new Set<HyperProtocolName>(["rest", ...KNOWN_PROTOCOLS]);

    for (const protocol of this._config.protocols ?? []) {
      names.add(protocol.protocol);
    }
    for (const sender of this._config.senders ?? []) {
      names.add(sender.protocol);
    }
    for (const receiver of this._config.receivers ?? []) {
      names.add(receiver.protocol);
    }
    if (this._config.customSender) {
      names.add(this._config.customSender.protocol);
    }

    return names;
  }

  /**
   * @ru Делегирует пространства имён протоколов ядра клиенту.
   * Внешние пакеты расширяют HyperProtocols через module augmentation, поэтому
   * после установки @hyperttp/protocol-grpc доступен client.grpc.call(...).
   * @en Delegates core protocol namespaces to the client. External protocol
   * packages augment HyperProtocols, making client.grpc.call(...) available.
   * @throws {TypeError} If a namespace name already exists on the client or its prototype.
   */
  private exposeProtocolNamespaces(): void {
    for (const protocol of this.getProtocolNamespaceNames()) {
      if (protocol in this) {
        throw new TypeError(`Protocol namespace "${protocol}" conflicts with the HyperClient API.`);
      }

      Object.defineProperty(this, protocol, {
        configurable: true,
        enumerable: true,
        get: () => (this._engine as HyperCore & Record<string, unknown>)[protocol],
      });
    }
  }

  /**
   * @ru Регистрирует дополнительный плагин в клиенте.
   * @en Registers an additional plugin in the client.
   * @param plugin - Plugin instance to register.
   * @returns The current instance for chaining.
   */
  public use(plugin: HyperPlugin): this {
    this._engine.use(plugin);
    return this;
  }

  /**
   * @ru Возвращает имя класса активного транспорта.
   * @en Returns the class name of the active transport.
   * @returns Promise resolving to the transport class name.
   */
  public async getTransportName(): Promise<string> {
    return this._engine.getTransportName();
  }

  /**
   * @ru Возвращает имя зарегистрированного протокола.
   * @en Returns the name of a registered protocol.
   * @param protocol - Protocol identifier; defaults to `rest`.
   * @returns Promise resolving to the protocol name.
   */
  public async getProtocolName(protocol?: HyperProtocolName): Promise<string> {
    return this._engine.getProtocolName(protocol);
  }

  /**
   * @ru Возвращает имя receiver зарегистрированного протокола.
   * @en Returns the name of a registered protocol receiver.
   * @param protocol - Protocol identifier; defaults to `rest`.
   * @returns Promise resolving to the receiver name.
   */
  public async getReceiverName(protocol?: HyperProtocolName): Promise<string> {
    return this._engine.getReceiverName(protocol);
  }

  /**
   * @ru Возвращает имя sender зарегистрированного протокола.
   * @en Returns the name of a registered protocol sender.
   * @param protocol - Protocol identifier; defaults to `rest`.
   * @returns Promise resolving to the sender name.
   */
  public async getSenderName(protocol?: HyperProtocolName): Promise<string> {
    return this._engine.getSenderName(protocol);
  }

  /**
   * @ru Разрешает URL относительно baseURL либо возвращает исходную строку.
   * @en Resolves a URL against baseURL or returns the original string.
   * @param url - Absolute or relative request URL.
   * @returns The resolved URL when baseURL is configured; otherwise the original value.
   * @throws {TypeError} If URL construction fails with a configured baseURL.
   */
  private resolveUrl(url: string): string {
    return this._config.baseURL ? new URL(url, this._config.baseURL).toString() : url;
  }

  /**
   * @ru Выполняет HTTP-запрос через ядро и возвращает распарсенное тело ответа.
   * @en Executes an HTTP request through the core and returns the parsed response body.
   * @template T - Expected response body type.
   * @param method - HTTP method.
   * @param url - Request URL.
   * @param options - Optional request options (headers, query, body, timeout).
   * @param signal - Additional abort signal combined with options.signal.
   * @param metadata - Per-request metadata forwarded to core plugins.
   * @returns Promise resolving to the response data; preparation and core failures reject it.
   * @internal Used by RequestBuilder and shortcuts; options are shallow-copied before dispatch.
   */
  public async _execute<T>(
    method: HttpMethod,
    url: string,
    options?: RestRequestOptions,
    signal?: AbortSignal,
    metadata?: Record<string, unknown>,
  ): Promise<T> {
    const requestSignal = this.combineSignals(options?.signal, signal);
    const request = {
      protocol: "rest" as const,
      input: {
        ...options,
        method,
        url: this.resolveUrl(url),
        signal: requestSignal,
      },
      signal: requestSignal,
      metadata,
    };
    const response = await this._engine.send<RestInput, T, "rest">(request);
    return response.data;
  }

  /**
   * @ru Создаёт серверный фасад без открытия порта; сервисы остаются собственностью приложения.
   * @en Creates a server facade without opening a port; services remain application-owned.
   * @typeParam S - Application service container.
   * @param options - Routing, listener, and service options.
   * @returns A facade bound to this client's core; call start() to listen.
   */
  public server<S = Record<never, never>>(options: ServerOptions<S>): HyperServer<S>;
  /**
   * @ru Создаёт серверный фасад для указанного порта без запуска прослушивания.
   * @en Creates a server facade for a port without starting a listener.
   * @typeParam S - Application service container.
   * @param port - Listener port forwarded to the server facade.
   * @param options - Additional listener, routing, and application-owned service options.
   * @returns A facade bound to this client's core; call start() to listen.
   */
  public server<S = Record<never, never>>(
    port: number,
    options?: Omit<ServerOptions<S>, "port">,
  ): HyperServer<S>;
  public server<S = Record<never, never>>(
    portOrOptions: number | ServerOptions<S>,
    options: Omit<ServerOptions<S>, "port"> = {},
  ): HyperServer<S> {
    return createServer(
      this._engine,
      typeof portOrOptions === "number" ? { ...options, port: portOrOptions } : portOrOptions,
    );
  }

  /**
   * @ru Запускает REST-сервер.
   * @en Starts a REST server.
   * @param options - Listener options and an optional REST handler.
   * @returns Promise resolving to the running server handle.
   */
  public listen(
    options: Omit<HyperServerListenOptions<"rest">, "protocol">,
  ): Promise<TransportServer>;

  /**
   * @ru Запускает сервер для указанного протокола.
   * @en Starts a server for the specified protocol.
   * @typeParam P - Protocol identifier.
   * @param options - Listener options and an optional protocol handler.
   * @returns Promise resolving to the running server handle.
   */
  public listen<P extends HyperProtocolName>(
    options: HyperServerListenOptions<P>,
  ): Promise<TransportServer>;

  public listen<P extends HyperProtocolName>(
    options: Omit<HyperServerListenOptions<"rest">, "protocol"> | HyperServerListenOptions<P>,
  ): Promise<TransportServer> {
    if ("protocol" in options || "protocols" in options) {
      return this._engine.listen(options as HyperServerListenOptions<P>);
    }

    return this._engine.listen({
      ...options,
      protocol: "rest",
    } as HyperServerListenOptions<"rest">);
  }

  /**
   * @ru Нормализует перегрузки shortcut-методов без промежуточной обёртки аргументов.
   * @en Normalizes shortcut overloads without an intermediate argument wrapper.
   * @param method - HTTP method forwarded to request execution.
   * @param url - Request URL, resolved during execution.
   * @param options - Request options, response type, or positional cancellation signal.
   * @param signal - Explicit signal, taking precedence over a positional signal.
   * @param body - Defined values override options.body; undefined preserves it.
   * @returns The request promise; caller-owned options are never mutated.
   */
  private executeShortcut<T>(
    method: HttpMethod,
    url: string,
    options?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
    body?: unknown,
  ): Promise<T> {
    if (this.isAbortSignal(options)) {
      signal ??= options;
      options = undefined;
    }
    if (typeof options === "string") {
      return this._execute<T>(method, url, body === undefined ? undefined : { body }, signal, {
        responseType: options,
      });
    }
    if (options === undefined) {
      return this._execute<T>(method, url, body === undefined ? undefined : { body }, signal);
    }
    // Snapshot body-bearing options first, preserving object-spread getter and inheritance semantics.
    const { responseType, ...requestOptions } = body === undefined ? options : { ...options, body };
    return this._execute<T>(
      method,
      url,
      requestOptions,
      signal,
      responseType ? { responseType } : undefined,
    );
  }

  /**
   * @ru Выполняет GET-запрос и возвращает распарсенный ответ.
   * @en Performs a GET request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public get<T = unknown>(url: string, signal?: AbortSignal): Promise<T>;
  public get<T = unknown>(
    url: string,
    responseType: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public get<T = unknown>(
    url: string,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public get<T = unknown>(
    url: string,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("GET", url, optionsOrResponseType, signal);
  }

  /**
   * @ru Выполняет POST-запрос и возвращает распарсенный ответ.
   * @en Performs a POST request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param body - Request body data.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public post<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  public post<T = unknown>(
    url: string,
    body?: unknown,
    responseType?: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public post<T = unknown>(
    url: string,
    body?: unknown,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public post<T = unknown>(
    url: string,
    body?: unknown,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("POST", url, optionsOrResponseType, signal, body);
  }

  /**
   * @ru Выполняет PUT-запрос и возвращает распарсенный ответ.
   * @en Performs a PUT request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param body - Request body data.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public put<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  public put<T = unknown>(
    url: string,
    body?: unknown,
    responseType?: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public put<T = unknown>(
    url: string,
    body?: unknown,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public put<T = unknown>(
    url: string,
    body?: unknown,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("PUT", url, optionsOrResponseType, signal, body);
  }

  /**
   * @ru Выполняет PATCH-запрос и возвращает распарсенный ответ.
   * @en Performs a PATCH request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param body - Request body data.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public patch<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  public patch<T = unknown>(
    url: string,
    body?: unknown,
    responseType?: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public patch<T = unknown>(
    url: string,
    body?: unknown,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public patch<T = unknown>(
    url: string,
    body?: unknown,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("PATCH", url, optionsOrResponseType, signal, body);
  }

  /**
   * @ru Выполняет DELETE-запрос и возвращает распарсенный ответ.
   * @en Performs a DELETE request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public delete<T = unknown>(url: string, signal?: AbortSignal): Promise<T>;
  public delete<T = unknown>(
    url: string,
    responseType: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public delete<T = unknown>(
    url: string,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public delete<T = unknown>(
    url: string,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("DELETE", url, optionsOrResponseType, signal);
  }

  /**
   * @ru Выполняет OPTIONS-запрос и возвращает распарсенный ответ.
   * @en Performs an OPTIONS request and returns the parsed response.
   * @template T - Expected response body type.
   * @param url - Request URL.
   * @param body - Optional request body data.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the parsed response body.
   */
  public options<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  public options<T = unknown>(
    url: string,
    body?: unknown,
    responseType?: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public options<T = unknown>(
    url: string,
    body?: unknown,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public options<T = unknown>(
    url: string,
    body?: unknown,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("OPTIONS", url, optionsOrResponseType, signal, body);
  }

  /**
   * @ru Выполняет HEAD-запрос и возвращает статус и заголовки (без тела).
   * @en Performs a HEAD request and returns status and headers (no body).
   * @param url - Request URL.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to an object with status and headers.
   */
  public async head(
    url: string,
    options?: RestRequestOptions,
    signal?: AbortSignal,
  ): Promise<{ status: number; headers: Record<string, string | string[]> }> {
    const requestSignal = this.combineSignals(options?.signal, signal);
    const response = await this._engine.send<RestInput, unknown, "rest">({
      protocol: "rest",
      input: {
        ...options,
        method: "HEAD",
        url: this.resolveUrl(url),
        signal: requestSignal,
      },
      signal: requestSignal,
    });
    return {
      status: response.status,
      headers: response.headers as Record<string, string | string[]>,
    };
  }

  /**
   * @ru Выполняет потоковый GET-запрос. Тело ответа возвращается как асинхронно итерируемый поток.
   * @en Performs a streaming GET request. Response data is returned as an async-iterable stream.
   * @param url - Request URL.
   * @param options - Optional request options.
   * @param signal - Optional abort signal.
   * @returns Promise resolving to the stream response.
   */
  public async stream(
    url: string,
    options?: RestRequestOptions,
    signal?: AbortSignal,
  ): Promise<UniversalResponse<AsyncIterable<Uint8Array>>> {
    const requestSignal = this.combineSignals(options?.signal, signal);
    return this._engine.send<RestInput, AsyncIterable<Uint8Array>, "rest">({
      protocol: "rest",
      input: {
        ...options,
        method: "GET",
        url: this.resolveUrl(url),
        stream: true,
        signal: requestSignal,
      },
      metadata: {
        responseType: "stream",
      },
      signal: requestSignal,
    });
  }

  /**
   * @ru Выполняет HTTP-запрос методом QUERY с необязательным телом и возвращает распарсенный ответ.
   * @en Performs an HTTP QUERY request with an optional body and returns the parsed response.
   * @typeParam T - Expected response body type; does not perform runtime validation.
   * @param url - Absolute URL or URL resolved against the configured baseURL.
   * @param body - Optional request body; undefined does not override a body supplied in options.
   * @param signal - Additional cancellation signal.
   * @returns Promise resolving to parsed response data; request failures reject it.
   */
  public query<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  public query<T = unknown>(
    url: string,
    body?: unknown,
    responseType?: ResponseType,
    signal?: AbortSignal,
  ): Promise<T>;
  public query<T = unknown>(
    url: string,
    body?: unknown,
    options?: ShortcutRequestOptions,
    signal?: AbortSignal,
  ): Promise<T>;
  public query<T = unknown>(
    url: string,
    body?: unknown,
    optionsOrResponseType?: ShortcutRequestOptions | ResponseType | AbortSignal,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.executeShortcut<T>("QUERY", url, optionsOrResponseType, signal, body);
  }

  /**
   * @ru Возвращает построитель запросов для цепочечного формирования HTTP-запроса.
   * @en Returns a request builder for chainable HTTP request composition.
   * @param url - Target URL for the request.
   * @returns A RequestBuilder instance bound to this client.
   */
  public request(url: string): RequestBuilder {
    return new RequestBuilder(url, this);
  }

  /**
   * @ru Создаёт новый экземпляр клиента, объединяя текущую конфигурацию с переданными опциями.
   * @en Creates a new client instance by merging the current configuration with provided options.
   * @param options - Partial configuration options to extend.
   * @returns A new HyperClient instance.
   */
  public extend(options: Partial<HyperClientOptions>): HyperClient {
    const config = deepMerge(
      this._config as Record<string, unknown>,
      options as Record<string, unknown>,
    ) as HyperClientOptions;
    if (options.customTransport) config.customTransport = options.customTransport;
    else if (this._config.customTransport) config.customTransport = this._config.customTransport;
    const transport = options.customTransport ?? this._transport;

    return new HyperClient(config, transport);
  }

  /**
   * @ru Алиас для extend(). Создаёт новый экземпляр клиента.
   * @en Alias for extend(). Creates a new client instance.
   * @param options - Partial configuration options.
   * @returns A new HyperClient instance.
   */
  public create(options: Partial<HyperClientOptions>): HyperClient {
    return this.extend(options);
  }

  /**
   * @ru Завершает работу клиента и освобождает ресурсы (соединения, пулы, плагины).
   * @en Shuts down the client and releases resources (connections, pools, plugins).
   * @param graceful - If true, waits for active requests to complete before closing.
   * @returns Promise that resolves when shutdown is complete.
   */
  public async destroy(graceful?: boolean): Promise<void> {
    await this._engine.destroy(graceful);
  }
}
