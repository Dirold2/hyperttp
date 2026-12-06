import type { HyperProtocolName, HyperPlugin, HyperTransport, HyperClientOptions, HyperProtocols, UniversalResponse, HyperServerListenOptions, TransportServer } from "@hyperttp/types";
import { RequestBuilder, type ResponseType } from "../Utils/RequestBuilder.js";
import type { HttpMethod, RestRequestOptions } from "@hyperttp/protocol-rest";
import { type HyperServer, type ServerOptions } from "../Server/HyperServer.js";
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
export interface HyperClient extends HyperProtocols {
}
/**
 * @ru Клиент с REST-shortcut-методами и пространствами имён протоколов, делегированными ядру.
 * @en Client with REST shortcuts and protocol namespaces delegated to the core.
 */
export declare class HyperClient {
    private readonly _engine;
    private readonly _config;
    private readonly _transport?;
    /**
     * @ru Проверяет, является ли значение AbortSignal текущего окружения.
     * @en Checks whether a value is an AbortSignal from the current realm.
     * @param value - Value received through a shortcut overload.
     * @returns Whether the current realm's AbortSignal constructor recognizes the value.
     */
    private isAbortSignal;
    /**
     * @ru Объединяет разные сигналы отмены в новый сигнал для каждого запроса.
     * Единственный сигнал или одинаковые сигналы возвращаются без обёртки.
     * @en Combines distinct cancellation signals into a fresh signal per request.
     * A single signal or identical signals are returned without wrapping.
     * @param optionSignal - Cancellation signal from request options.
     * @param signal - Additional positional cancellation signal.
     * @returns The existing signal, undefined, or an AbortSignal.any composite retaining the first abort reason.
     */
    private combineSignals;
    /**
     * @ru Создаёт ядро, объединяет настройки с defaults и подключает встроенные плагины, если они не отключены.
     * Сохраняет настроенный REST-протокол; при его отсутствии регистрирует стандартный.
     * @en Creates the core, merges settings with defaults, and registers built-in plugins unless disabled.
     * Preserves an existing REST protocol registration, otherwise registering the default.
     * @param config - Client and core options merged with defaultConfig.
     * @param transport - Optional transport forwarded to the core without cloning.
     * @throws {TypeError} If a protocol namespace conflicts with the client API.
     */
    constructor(config?: HyperClientOptions, transport?: HyperTransport);
    /**
     * @ru Регистрирует реализацию протокола в ядре.
     * @en Registers a protocol implementation with the core.
     * @typeParam P - Protocol identifier.
     * @param protocol - Protocol implementation forwarded unchanged.
     */
    private registerProtocol;
    /**
     * @ru Создаёт встроенные плагины для этого клиента в порядке регистрации.
     * Auth добавляется только при наличии настроек; parser не добавляется при responseConverter: false.
     * @en Creates built-in plugins for this client in registration order.
     * Auth requires configuration; parser is omitted when responseConverter is false.
     */
    private useDefaultPlugins;
    /**
     * @ru Возвращает имена встроенных и сконфигурированных протоколов, чьи
     * пространства имён должны быть доступны на клиенте.
     * @en Returns names of built-in and configured protocols whose namespaces
     * should be exposed on the client.
     * @returns A fresh set of unique protocol names in insertion order.
     */
    private getProtocolNamespaceNames;
    /**
     * @ru Делегирует пространства имён протоколов ядра клиенту.
     * Внешние пакеты расширяют HyperProtocols через module augmentation, поэтому
     * после установки @hyperttp/protocol-grpc доступен client.grpc.call(...).
     * @en Delegates core protocol namespaces to the client. External protocol
     * packages augment HyperProtocols, making client.grpc.call(...) available.
     * @throws {TypeError} If a namespace name already exists on the client or its prototype.
     */
    private exposeProtocolNamespaces;
    /**
     * @ru Регистрирует дополнительный плагин в клиенте.
     * @en Registers an additional plugin in the client.
     * @param plugin - Plugin instance to register.
     * @returns The current instance for chaining.
     */
    use(plugin: HyperPlugin): this;
    /**
     * @ru Возвращает имя класса активного транспорта.
     * @en Returns the class name of the active transport.
     * @returns Promise resolving to the transport class name.
     */
    getTransportName(): Promise<string>;
    /**
     * @ru Возвращает имя зарегистрированного протокола.
     * @en Returns the name of a registered protocol.
     * @param protocol - Protocol identifier; defaults to `rest`.
     * @returns Promise resolving to the protocol name.
     */
    getProtocolName(protocol?: HyperProtocolName): Promise<string>;
    /**
     * @ru Возвращает имя receiver зарегистрированного протокола.
     * @en Returns the name of a registered protocol receiver.
     * @param protocol - Protocol identifier; defaults to `rest`.
     * @returns Promise resolving to the receiver name.
     */
    getReceiverName(protocol?: HyperProtocolName): Promise<string>;
    /**
     * @ru Возвращает имя sender зарегистрированного протокола.
     * @en Returns the name of a registered protocol sender.
     * @param protocol - Protocol identifier; defaults to `rest`.
     * @returns Promise resolving to the sender name.
     */
    getSenderName(protocol?: HyperProtocolName): Promise<string>;
    /**
     * @ru Разрешает URL относительно baseURL либо возвращает исходную строку.
     * @en Resolves a URL against baseURL or returns the original string.
     * @param url - Absolute or relative request URL.
     * @returns The resolved URL when baseURL is configured; otherwise the original value.
     * @throws {TypeError} If URL construction fails with a configured baseURL.
     */
    private resolveUrl;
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
    _execute<T>(method: HttpMethod, url: string, options?: RestRequestOptions, signal?: AbortSignal, metadata?: Record<string, unknown>): Promise<T>;
    /**
     * @ru Создаёт серверный фасад без открытия порта; сервисы остаются собственностью приложения.
     * @en Creates a server facade without opening a port; services remain application-owned.
     * @typeParam S - Application service container.
     * @param options - Routing, listener, and service options.
     * @returns A facade bound to this client's core; call start() to listen.
     */
    server<S = Record<never, never>>(options: ServerOptions<S>): HyperServer<S>;
    /**
     * @ru Создаёт серверный фасад для указанного порта без запуска прослушивания.
     * @en Creates a server facade for a port without starting a listener.
     * @typeParam S - Application service container.
     * @param port - Listener port forwarded to the server facade.
     * @param options - Additional listener, routing, and application-owned service options.
     * @returns A facade bound to this client's core; call start() to listen.
     */
    server<S = Record<never, never>>(port: number, options?: Omit<ServerOptions<S>, "port">): HyperServer<S>;
    /**
     * @ru Запускает REST-сервер.
     * @en Starts a REST server.
     * @param options - Listener options and an optional REST handler.
     * @returns Promise resolving to the running server handle.
     */
    listen(options: Omit<HyperServerListenOptions<"rest">, "protocol">): Promise<TransportServer>;
    /**
     * @ru Запускает сервер для указанного протокола.
     * @en Starts a server for the specified protocol.
     * @typeParam P - Protocol identifier.
     * @param options - Listener options and an optional protocol handler.
     * @returns Promise resolving to the running server handle.
     */
    listen<P extends HyperProtocolName>(options: HyperServerListenOptions<P>): Promise<TransportServer>;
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
    private executeShortcut;
    /**
     * @ru Выполняет GET-запрос и возвращает распарсенный ответ.
     * @en Performs a GET request and returns the parsed response.
     * @template T - Expected response body type.
     * @param url - Request URL.
     * @param signal - Optional abort signal.
     * @returns Promise resolving to the parsed response body.
     */
    get<T = unknown>(url: string, signal?: AbortSignal): Promise<T>;
    get<T = unknown>(url: string, responseType: ResponseType, signal?: AbortSignal): Promise<T>;
    get<T = unknown>(url: string, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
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
    post<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    post<T = unknown>(url: string, body?: unknown, responseType?: ResponseType, signal?: AbortSignal): Promise<T>;
    post<T = unknown>(url: string, body?: unknown, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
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
    put<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    put<T = unknown>(url: string, body?: unknown, responseType?: ResponseType, signal?: AbortSignal): Promise<T>;
    put<T = unknown>(url: string, body?: unknown, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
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
    patch<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    patch<T = unknown>(url: string, body?: unknown, responseType?: ResponseType, signal?: AbortSignal): Promise<T>;
    patch<T = unknown>(url: string, body?: unknown, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
    /**
     * @ru Выполняет DELETE-запрос и возвращает распарсенный ответ.
     * @en Performs a DELETE request and returns the parsed response.
     * @template T - Expected response body type.
     * @param url - Request URL.
     * @param options - Optional request options.
     * @param signal - Optional abort signal.
     * @returns Promise resolving to the parsed response body.
     */
    delete<T = unknown>(url: string, signal?: AbortSignal): Promise<T>;
    delete<T = unknown>(url: string, responseType: ResponseType, signal?: AbortSignal): Promise<T>;
    delete<T = unknown>(url: string, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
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
    options<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    options<T = unknown>(url: string, body?: unknown, responseType?: ResponseType, signal?: AbortSignal): Promise<T>;
    options<T = unknown>(url: string, body?: unknown, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
    /**
     * @ru Выполняет HEAD-запрос и возвращает статус и заголовки (без тела).
     * @en Performs a HEAD request and returns status and headers (no body).
     * @param url - Request URL.
     * @param options - Optional request options.
     * @param signal - Optional abort signal.
     * @returns Promise resolving to an object with status and headers.
     */
    head(url: string, options?: RestRequestOptions, signal?: AbortSignal): Promise<{
        status: number;
        headers: Record<string, string | string[]>;
    }>;
    /**
     * @ru Выполняет потоковый GET-запрос. Тело ответа возвращается как асинхронно итерируемый поток.
     * @en Performs a streaming GET request. Response data is returned as an async-iterable stream.
     * @param url - Request URL.
     * @param options - Optional request options.
     * @param signal - Optional abort signal.
     * @returns Promise resolving to the stream response.
     */
    stream(url: string, options?: RestRequestOptions, signal?: AbortSignal): Promise<UniversalResponse<AsyncIterable<Uint8Array>>>;
    /**
     * @ru Выполняет HTTP-запрос методом QUERY с необязательным телом и возвращает распарсенный ответ.
     * @en Performs an HTTP QUERY request with an optional body and returns the parsed response.
     * @typeParam T - Expected response body type; does not perform runtime validation.
     * @param url - Absolute URL or URL resolved against the configured baseURL.
     * @param body - Optional request body; undefined does not override a body supplied in options.
     * @param signal - Additional cancellation signal.
     * @returns Promise resolving to parsed response data; request failures reject it.
     */
    query<T = unknown>(url: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    query<T = unknown>(url: string, body?: unknown, responseType?: ResponseType, signal?: AbortSignal): Promise<T>;
    query<T = unknown>(url: string, body?: unknown, options?: ShortcutRequestOptions, signal?: AbortSignal): Promise<T>;
    /**
     * @ru Возвращает построитель запросов для цепочечного формирования HTTP-запроса.
     * @en Returns a request builder for chainable HTTP request composition.
     * @param url - Target URL for the request.
     * @returns A RequestBuilder instance bound to this client.
     */
    request(url: string): RequestBuilder;
    /**
     * @ru Создаёт новый экземпляр клиента, объединяя текущую конфигурацию с переданными опциями.
     * @en Creates a new client instance by merging the current configuration with provided options.
     * @param options - Partial configuration options to extend.
     * @returns A new HyperClient instance.
     */
    extend(options: Partial<HyperClientOptions>): HyperClient;
    /**
     * @ru Алиас для extend(). Создаёт новый экземпляр клиента.
     * @en Alias for extend(). Creates a new client instance.
     * @param options - Partial configuration options.
     * @returns A new HyperClient instance.
     */
    create(options: Partial<HyperClientOptions>): HyperClient;
    /**
     * @ru Завершает работу клиента и освобождает ресурсы (соединения, пулы, плагины).
     * @en Shuts down the client and releases resources (connections, pools, plugins).
     * @param graceful - If true, waits for active requests to complete before closing.
     * @returns Promise that resolves when shutdown is complete.
     */
    destroy(graceful?: boolean): Promise<void>;
}
//# sourceMappingURL=HyperClient.d.ts.map