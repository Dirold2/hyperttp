import { FormParams } from "hformen";
import type { HttpMethod } from "@hyperttp/protocol-rest";
import type { RequestQuery } from "./Utils/query.js";

export type RequestHeaders = Record<string, string>;
export type RequestBodyData = unknown;

export interface RequestConfig {
  scheme: string;
  host: string;
  port?: number;
  path?: string;
  headers?: RequestHeaders;
  query?: RequestQuery;
  bodyData?: RequestBodyData;
}

/**
 * @ru Представляет HTTP-запрос с настраиваемой схемой, хостом, портом, путём, заголовками, параметрами запроса и телом. Предоставляет методы для построения и манипуляции запросом.
 * @en Represents an HTTP request with configurable scheme, host, port, path, headers, query, and body data. Provides methods to build and manipulate the request.
 * @deprecated Use `HyperClient.request()` and `RequestBuilder` for new code.
 */
export default class Request {
  private scheme: string;
  private host: string;
  private port: number;
  private path: string;
  private _headers: RequestHeaders;
  private _bodyData: RequestBodyData;
  private _signal?: AbortSignal;
  public method: HttpMethod = "GET";
  private bodyType: "json" | "form" = "json";
  private _meta: Record<string, unknown> = {};
  public query: RequestQuery;

  /**
   * @ru Создаёт экземпляр Request.
   * @en Creates a Request instance.
   * @param config - Configuration object with scheme, host, port, path, headers, query, bodyData, meta.
   */
  constructor(config: RequestConfig & { meta?: Record<string, unknown> }) {
    this.scheme = config.scheme;
    this.host = config.host;
    this.port = config.port ?? (config.scheme === "https" ? 443 : 80);
    this.path = config.path ?? "";
    this._headers = config.headers ?? {};
    this.query = config.query ?? {};
    this._bodyData = config.bodyData;
    this._signal = undefined;
    this._meta = config.meta ?? {};
  }

  /**
   * @ru Полный URL запроса, построенный на основе схемы, хоста, порта, пути и параметров запроса.
   * @en Full request URL built from scheme, host, port, path, and query parameters.
   */
  get url(): string {
    return this.buildURL().toString();
  }

  /**
   * @ru Заголовки запроса.
   * @en Request headers.
   */
  get headers(): RequestHeaders {
    return this._headers;
  }

  /**
   * @ru Тело запроса.
   * @en Request body.
   */
  get body(): RequestBodyData {
    return this._bodyData;
  }

  /**
   * @ru Сигнал для отмены запроса (опционально).
   * @en Abort signal for request cancellation (optional).
   */
  get signal(): AbortSignal | undefined {
    return this._signal;
  }

  /**
   * @ru Мета-данные запроса (произвольные данные).
   * @en Request metadata (arbitrary data).
   */
  get meta(): Record<string, unknown> {
    return this._meta;
  }

  /**
   * @ru Строит объект URL из текущих параметров.
   * @en Builds a URL object from current parameters.
   * @returns URL instance.
   */
  private buildURL(): URL {
    let targetHost = this.host;
    let prefixPath = "";

    if (targetHost.includes("://")) {
      targetHost = targetHost.split("://")[1]!;
    }

    if (targetHost.includes("/")) {
      const parts = targetHost.split("/");
      targetHost = parts[0]!;
      prefixPath = "/" + parts.slice(1).join("/");
    }

    const url = new URL(`${this.scheme}://${targetHost}`);
    url.port = this.port.toString();

    const path = this.path.startsWith("/") ? this.path : `/${this.path}`;
    // Remove only the join separator; repeated slashes inside either path are meaningful.
    url.pathname = prefixPath.endsWith("/") ? prefixPath.slice(0, -1) + path : prefixPath + path;

    for (const [key, value] of Object.entries(this.query)) {
      if (value == null) continue;
      if (Array.isArray(value)) {
        value.forEach((v) => {
          if (v != null) url.searchParams.append(key, String(v));
        });
      } else {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  /**
   * @ru Нормализует путь, добавляя ведущий слеш при необходимости.
   * @en Normalizes the path by adding a leading slash if needed.
   * @param path - Raw path string.
   * @returns Normalized path.
   */
  private normalizePath(path: string): string {
    if (!path) return "";
    if (path === "/") return "";
    return path.startsWith("/") ? path : `/${path}`;
  }

  /**
   * @ru Проверяет, является ли значение простым объектом (не массив, не дата, не буфер и т.д.).
   * @en Checks whether a value is a plain object (not array, date, buffer, etc.).
   * @param value - Value to check.
   * @returns True if the value is a plain object.
   */
  private isPlainObject(value: unknown): value is Record<string, any> {
    if (typeof value !== "object" || value === null) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  /**
   * @ru Устанавливает путь запроса.
   * @en Sets the request path.
   * @param path - New path (normalized).
   * @returns This request instance for chaining.
   */
  setPath(path: string): this {
    this.path = this.normalizePath(path);
    return this;
  }

  /**
   * @ru Устанавливает хост запроса.
   * @en Sets the request host.
   * @param host - Hostname.
   * @returns This request instance for chaining.
   */
  setHost(host: string): this {
    this.host = host;
    return this;
  }

  /**
   * @ru Заменяет все заголовки запроса.
   * @en Replaces all request headers.
   * @param headers - New headers object.
   * @returns This request instance for chaining.
   */
  setHeaders(headers: RequestHeaders): this {
    this._headers = { ...headers };
    return this;
  }

  /**
   * @ru Добавляет заголовки к существующим (мерж).
   * @en Adds headers to existing ones (merge).
   * @param headers - Headers to add.
   * @returns This request instance for chaining.
   */
  addHeaders(headers: RequestHeaders): this {
    this._headers = { ...this._headers, ...headers };
    return this;
  }

  /**
   * @ru Возвращает текущие параметры запроса.
   * @en Returns current query parameters.
   * @returns Query object.
   */
  getQuery(): RequestQuery {
    return this.query;
  }

  /**
   * @ru Заменяет все параметры запроса.
   * @en Replaces all query parameters.
   * @param query - New query object.
   * @returns This request instance for chaining.
   */
  setQuery(query: RequestQuery): this {
    this.query = { ...query };
    return this;
  }

  /**
   * @ru Добавляет параметры запроса (мерж).
   * @en Adds query parameters (merge).
   * @param query - Query parameters to add.
   * @returns This request instance for chaining.
   */
  addQuery(query: RequestQuery): this {
    this.query = { ...this.query, ...query };
    return this;
  }

  /**
   * @ru Возвращает параметры запроса в виде строки с префиксом '?' (если они не пусты).
   * @en Returns query parameters as a string with leading '?' (if non-empty).
   * @returns Query string or empty string.
   */
  getQueryAsString(): string {
    const params = new FormParams();

    for (const [key, value] of Object.entries(this.query)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        value.forEach((item) => {
          if (item != null) params.append(key, String(item));
        });
      } else {
        params.set(key, String(value));
      }
    }

    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  /**
   * @ru Возвращает тело запроса в виде строки (JSON или URL-кодированное, в зависимости от bodyType).
   * @en Returns request body as a string (JSON or URL-encoded, depending on bodyType).
   * @returns String representation of the body.
   */
  getBodyDataString(): string {
    if (this._bodyData == null) return "";

    if (typeof this._bodyData === "string") {
      return this._bodyData;
    }

    if (this.bodyType === "form") {
      return new FormParams(
        this._bodyData as ConstructorParameters<typeof FormParams>[0],
      ).toString();
    }

    return JSON.stringify(this._bodyData);
  }

  /**
   * @ru Преобразует запрос в объект RequestInit для использования с fetch.
   * @en Converts the request to a RequestInit object for use with fetch.
   * @returns Fetch-compatible request init object.
   */
  toFetchInit(): RequestInit {
    const supportsBody = this.method !== "GET" && this.method !== "HEAD";
    const body = supportsBody ? this.getBodyDataString() : "";

    return {
      method: this.method,
      headers: this._headers as Record<string, string>,
      body: body || undefined,
      signal: this._signal,
    };
  }

  /**
   * @ru Устанавливает тело запроса.
   * @en Sets the request body.
   * @param bodyData - Body data.
   * @returns This request instance for chaining.
   */
  setBodyData(bodyData: RequestBodyData): this {
    this._bodyData = this.isPlainObject(bodyData) ? { ...bodyData } : bodyData;
    return this;
  }

  /**
   * @ru Добавляет данные к телу запроса (мерж для объектов, иначе заменяет).
   * @en Adds data to the request body (merges for objects, otherwise replaces).
   * @param bodyData - Body data to add.
   * @returns This request instance for chaining.
   */
  addBodyData(bodyData: RequestBodyData): this {
    if (this.isPlainObject(this._bodyData) && this.isPlainObject(bodyData)) {
      this._bodyData = { ...this._bodyData, ...bodyData };
    } else {
      this._bodyData = bodyData;
    }
    return this;
  }

  /**
   * @ru Устанавливает тип тела запроса ('json' или 'form').
   * @en Sets the request body type ('json' or 'form').
   * @param type - Body type.
   * @returns This request instance for chaining.
   */
  setBodyType(type: "json" | "form"): this {
    this.bodyType = type;
    return this;
  }

  /**
   * @ru Устанавливает метод HTTP.
   * @en Sets the HTTP method.
   * @param method - HTTP method (e.g., 'GET', 'POST').
   * @returns This request instance for chaining.
   */
  setMethod(method: HttpMethod): this {
    this.method = method;
    return this;
  }

  /**
   * @ru Устанавливает сигнал отмены запроса.
   * @en Sets the abort signal for the request.
   * @param signal - AbortSignal instance.
   * @returns This request instance for chaining.
   */
  setSignal(signal: AbortSignal): this {
    this._signal = signal;
    return this;
  }

  /**
   * @ru Возвращает полный URL (алиас для геттера url).
   * @en Returns the full URL (alias for url getter).
   * @returns URL string.
   */
  getURL(): string {
    return this.url;
  }

  /**
   * @ru Возвращает заголовки запроса.
   * @en Returns request headers.
   * @returns Headers object.
   */
  getHeaders(): RequestHeaders {
    return this.headers;
  }

  /**
   * @ru Возвращает тело запроса.
   * @en Returns request body.
   * @returns Body data.
   */
  getBodyData(): RequestBodyData {
    return this.body;
  }

  /**
   * @ru Возвращает сигнал отмены.
   * @en Returns the abort signal.
   * @returns AbortSignal or undefined.
   */
  getSignal(): AbortSignal | undefined {
    return this.signal;
  }

  /**
   * @ru Создаёт глубокую копию текущего запроса.
   * @en Creates a deep copy of the current request.
   * @returns Cloned request.
   */
  private cloneValue<T>(value: T, fallback: T): T {
    try {
      return structuredClone(value);
    } catch {
      return fallback;
    }
  }

  clone(): Request {
    const req = new Request({
      scheme: this.scheme,
      host: this.host,
      port: this.port,
      path: this.path || "",
      headers: this.cloneValue(this._headers, { ...this._headers }),
      query: this.cloneValue(this.query, { ...this.query }),
      bodyData: this.cloneValue(
        this._bodyData,
        this.isPlainObject(this._bodyData) ? { ...this._bodyData } : this._bodyData,
      ),
      meta: this.cloneValue(this._meta, { ...this._meta }),
    })
      .setMethod(this.method)
      .setBodyType(this.bodyType);

    if (this._signal) req.setSignal(this._signal);

    return req;
  }

  /**
   * @ru Создаёт новый запрос на основе текущего, добавляя указанные параметры запроса.
   * @en Creates a new request based on the current one, adding specified query parameters.
   * @param query - Additional query parameters.
   * @returns New request instance.
   */
  withQuery(query: RequestQuery): Request {
    const req = this.clone();
    req.setQuery({ ...req.query, ...structuredClone(query) });
    return req;
  }
}

/**
 * @ru PreparedRequest исправно наследует измененное свойство. Создаёт запрос из базового URL.
 * @en PreparedRequest correctly inherits changed properties. Creates a request from a base URL.
 * @deprecated Use `HyperClient.request()` and `RequestBuilder` for new code.
 */
export class PreparedRequest extends Request {
  /**
   * @ru Создаёт экземпляр PreparedRequest на основе базового URL.
   * @en Creates a PreparedRequest instance from a base URL.
   * @param baseUrl - Base URL string.
   */
  constructor(baseUrl: string) {
    const url = new URL(baseUrl);

    const query: RequestQuery = Object.create(null);
    for (const [key, value] of url.searchParams) {
      const existing = query[key];
      if (existing == null) {
        query[key] = value;
      } else if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        query[key] = [existing, value];
      }
    }

    super({
      scheme: url.protocol.replace(":", ""),
      host: url.hostname,
      port: resolvePort(url),
      path: url.pathname === "/" ? "" : url.pathname,
      query,
    });
  }
}

/**
 * @ru Определяет порт из URL: если порт явно указан, возвращает его число; иначе возвращает 443 для https, 80 для http.
 * @en Determines the port from a URL: if port is explicitly specified, returns its number; otherwise returns 443 for https, 80 for http.
 * @param url - URL object.
 * @returns Port number.
 */
function resolvePort(url: URL): number {
  if (url.port !== "") {
    const n = Number(url.port);
    if (!Number.isNaN(n)) return n;
  }

  return url.protocol === "https:" ? 443 : 80;
}
