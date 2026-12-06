import assert from "node:assert/strict";
import Request, { PreparedRequest } from "../src/Hyperttp/Request.js";
import UrlExtractor from "../src/Hyperttp/UrlExtractor.js";
import { appendQueryToUrl, type RequestQuery } from "../src/Hyperttp/Utils/query.js";
import type { UrlPattern } from "../src/Types/url-extractor.js";

interface RequestCase {
  name: string;
  run: () => unknown;
  check: (value: any) => void;
  dispose?: () => unknown;
  iterations?: number;
}

/**
 * @ru Создаёт независимые синхронные сценарии измерений публичных Request, UrlExtractor и query API.
 * @en Creates independent synchronous benchmark cases for the public Request, UrlExtractor and query APIs.
 * @returns Cases with reusable fixed-size fixtures. Call check outside timed loops; consume each run result.
 */
export function requestCases(): RequestCase[] {
  const cases: RequestCase[] = [];
  const add = <T>(name: string, run: () => T, check: (value: T) => void, iterations?: number) => {
    cases.push({ name, run, check, ...(iterations === undefined ? {} : { iterations }) });
  };
  const equal = <T>(name: string, run: () => T, expected: T) => {
    add(name, run, (value) => assert.deepStrictEqual(value, expected));
  };
  // Expected exceptions are results, not assertions in the measured path.
  const errorCase = (name: string, run: () => unknown, message: RegExp) => {
    add(
      name,
      () => {
        try {
          return run();
        } catch (error) {
          return error;
        }
      },
      (value) => {
        assert.ok(value instanceof Error);
        assert.match(value.message, message);
      },
      1_000,
    );
  };
  const base = { scheme: "https", host: "example.com" };
  const headers = { "Content-Type": "application/json", "X-Trace": "bench" };
  const body = { hello: "world", nested: { count: 2 }, tags: ["a", "b"] };
  const query: RequestQuery = {
    q: "тест & space",
    tag: ["a", null, undefined, "b"],
    zero: 0,
    flag: false,
    empty: "",
    missing: undefined,
    nil: null,
  };
  const expectedQuery = [
    ["q", "тест & space"],
    ["tag", "a"],
    ["tag", "b"],
    ["zero", "0"],
    ["flag", "false"],
    ["empty", ""],
  ];
  const signal = new AbortController().signal;

  add(
    "Request.constructor/defaults",
    () => new Request(base),
    (value) => {
      assert.equal(value.url, "https://example.com/");
      assert.equal(value.method, "GET");
      assert.deepEqual(value.headers, {});
      assert.deepEqual(value.query, {});
      assert.deepEqual(value.meta, {});
      assert.equal(value.body, undefined);
      assert.equal(value.signal, undefined);
    },
  );
  const fullConfig = {
    ...base,
    port: 8443,
    path: "/search",
    headers,
    query,
    bodyData: body,
    meta: { trace: "bench" },
  };
  add(
    "Request.constructor/full",
    () => new Request(fullConfig),
    (value) => {
      assert.equal(new URL(value.url).port, "8443");
      assert.equal(new URL(value.url).pathname, "/search");
      assert.deepEqual([...new URL(value.url).searchParams], expectedQuery);
      assert.equal(value.headers, headers);
      assert.equal(value.body, body);
      assert.equal(value.query, query);
      assert.equal(value.meta, fullConfig.meta);
    },
  );

  const urlFixtures = [
    { label: "https-default", config: base, expected: "https://example.com/" },
    {
      label: "http-default",
      config: { scheme: "http", host: "example.com" },
      expected: "http://example.com/",
    },
    {
      label: "custom-port",
      config: { ...base, port: 8080, path: "api" },
      expected: "https://example.com:8080/api",
    },
    {
      label: "host-scheme-prefix",
      config: { ...base, host: "https://example.com/prefix/", path: "/api" },
      expected: "https://example.com/prefix/api",
    },
    {
      label: "repeated-slashes",
      config: { ...base, host: "example.com/prefix//v1/", path: "/a//b" },
      expected: "https://example.com/prefix//v1/a//b",
    },
    {
      label: "ipv6",
      config: { ...base, host: "[::1]", port: 8443, path: "/api" },
      expected: "https://[::1]:8443/api",
    },
  ];
  for (const fixture of urlFixtures) {
    const request = new Request(fixture.config);
    equal(`Request.url/${fixture.label}`, () => request.url, fixture.expected);
  }
  const queryRequest = new Request({ ...base, query });
  add(
    "Request.getURL/mixed-query",
    () => queryRequest.getURL(),
    (value) => {
      assert.deepEqual([...new URL(value).searchParams], expectedQuery);
    },
  );
  add(
    "Request.getQueryAsString/mixed-query",
    () => queryRequest.getQueryAsString(),
    (value) => {
      assert.ok(value.startsWith("?"));
      assert.deepEqual([...new URLSearchParams(value)], expectedQuery);
    },
  );
  const emptyRequest = new Request(base);
  equal("Request.getQueryAsString/empty", () => emptyRequest.getQueryAsString(), "");
  const nullQueryRequest = new Request({
    ...base,
    query: { nil: null, missing: undefined, tags: [null, undefined] },
  });
  equal("Request.getQueryAsString/nullish-only", () => nullQueryRequest.getQueryAsString(), "");

  for (const path of ["", "/", "no-leading-slash", "/a//b"]) {
    const request = new Request(base);
    add(
      `Request.setPath/${path || "empty"}`,
      () => request.setPath(path),
      (value) => {
        assert.equal(value, request);
        assert.equal(
          new URL(value.url).pathname,
          path === "" || path === "/" ? "/" : `/${path.replace(/^\//, "")}`,
        );
      },
    );
  }
  const hostRequest = new Request(base);
  add(
    "Request.setHost",
    () => hostRequest.setHost("api.example.com"),
    (value) => {
      assert.equal(value, hostRequest);
      assert.equal(value.url, "https://api.example.com/");
    },
  );
  const setHeadersRequest = new Request(base);
  add(
    "Request.setHeaders",
    () => setHeadersRequest.setHeaders(headers),
    (value) => {
      assert.equal(value, setHeadersRequest);
      assert.deepEqual(value.headers, headers);
      assert.notEqual(value.headers, headers);
    },
  );
  // Each merge overwrites the same keys: repeated runs never grow the fixture.
  const addHeadersRequest = new Request({ ...base, headers: { Accept: "application/json" } });
  add(
    "Request.addHeaders/fixed-keys",
    () => addHeadersRequest.addHeaders(headers),
    (value) => {
      assert.equal(value, addHeadersRequest);
      assert.deepEqual(value.headers, { Accept: "application/json", ...headers });
    },
  );
  const setQueryRequest = new Request(base);
  add(
    "Request.setQuery",
    () => setQueryRequest.setQuery(query),
    (value) => {
      assert.equal(value, setQueryRequest);
      assert.deepEqual(value.query, query);
      assert.notEqual(value.query, query);
    },
  );
  const addQueryRequest = new Request({ ...base, query: { existing: "yes" } });
  add(
    "Request.addQuery/fixed-keys",
    () => addQueryRequest.addQuery(query),
    (value) => {
      assert.equal(value, addQueryRequest);
      assert.deepEqual(value.query, { existing: "yes", ...query });
    },
  );
  const nullPrototypeBody = Object.assign(Object.create(null), { hello: "world" });
  const date = new Date("2026-01-01T00:00:00Z");
  for (const [label, input] of [
    ["plain-object", body],
    ["null-prototype", nullPrototypeBody],
    ["array", body.tags],
    ["string", "raw body"],
    ["null", null],
    ["date", date],
  ] as const) {
    const request = new Request(base);
    add(
      `Request.setBodyData/${label}`,
      () => request.setBodyData(input),
      (value) => {
        assert.equal(value, request);
        if (label === "plain-object" || label === "null-prototype") {
          assert.notEqual(value.body, input);
          assert.deepEqual(value.body, { ...(input as object) });
        } else {
          assert.equal(value.body, input);
        }
      },
    );
  }
  const mergeBodyRequest = new Request({ ...base, bodyData: { existing: true, hello: "old" } });
  add(
    "Request.addBodyData/merge-fixed-keys",
    () => mergeBodyRequest.addBodyData(body),
    (value) => {
      assert.equal(value, mergeBodyRequest);
      assert.deepEqual(value.body, { existing: true, ...body });
    },
  );
  const replaceBodyRequest = new Request({ ...base, bodyData: "old" });
  add(
    "Request.addBodyData/replace",
    () => replaceBodyRequest.addBodyData(body.tags),
    (value) => {
      assert.equal(value, replaceBodyRequest);
      assert.equal(value.body, body.tags);
    },
  );
  const controlsRequest = new Request({
    ...base,
    headers,
    query,
    bodyData: body,
    meta: { trace: "bench" },
  });
  add(
    "Request.setMethod+setBodyType+setSignal",
    () => controlsRequest.setMethod("POST").setBodyType("form").setSignal(signal),
    (value) => {
      assert.equal(value, controlsRequest);
      assert.equal(value.method, "POST");
      assert.equal(value.signal, signal);
      assert.equal(
        value.getBodyDataString(),
        new URLSearchParams({ hello: "world", nested: "[object Object]", tags: "a,b" }).toString(),
      );
    },
  );
  add(
    "Request.getters/grouped",
    () => [
      controlsRequest.headers,
      controlsRequest.getHeaders(),
      controlsRequest.body,
      controlsRequest.getBodyData(),
      controlsRequest.signal,
      controlsRequest.getSignal(),
      controlsRequest.query,
      controlsRequest.getQuery(),
      controlsRequest.meta,
    ],
    (value) => {
      assert.deepEqual(value, [
        headers,
        headers,
        body,
        body,
        controlsRequest.signal,
        controlsRequest.signal,
        query,
        query,
        { trace: "bench" },
      ]);
    },
  );

  for (const [label, input, type, expected] of [
    ["json-object", body, "json", JSON.stringify(body)],
    ["json-array", body.tags, "json", '["a","b"]'],
    ["json-number", 42, "json", "42"],
    ["json-false", false, "json", "false"],
    ["string", "raw body", "json", "raw body"],
    ["empty-string", "", "json", ""],
    ["undefined", undefined, "json", ""],
    ["null", null, "json", ""],
    ["form", { foo: "bar", baz: "qux" }, "form", "foo=bar&baz=qux"],
    ["form-string", "foo=bar", "form", "foo=bar"],
  ] as const) {
    const request = new Request({ ...base, bodyData: input }).setBodyType(type);
    equal(`Request.getBodyDataString/${label}`, () => request.getBodyDataString(), expected);
  }
  for (const method of ["GET", "HEAD", "POST", "PUT"] as const) {
    const request = new Request({ ...base, bodyData: body, headers })
      .setMethod(method)
      .setSignal(signal);
    add(
      `Request.toFetchInit/${method}`,
      () => request.toFetchInit(),
      (value) => {
        assert.equal(value.method, method);
        assert.equal(value.headers, headers);
        assert.equal(value.signal, signal);
        assert.equal(
          value.body,
          method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body),
        );
      },
    );
  }
  const formRequest = new Request({ ...base, bodyData: { foo: "bar" } })
    .setMethod("POST")
    .setBodyType("form");
  add(
    "Request.toFetchInit/form",
    () => formRequest.toFetchInit(),
    (value) => assert.equal(value.body, "foo=bar"),
  );
  const emptyPost = new Request(base).setMethod("POST");
  add(
    "Request.toFetchInit/empty-post",
    () => emptyPost.toFetchInit(),
    (value) => assert.equal(value.body, undefined),
  );
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  const cyclicRequest = new Request({ ...base, bodyData: cyclic });
  errorCase(
    "Request.getBodyDataString/cyclic-error",
    () => cyclicRequest.getBodyDataString(),
    /circular|cyclic/i,
  );

  const cloneSource = new Request({ ...fullConfig, meta: { nested: { trace: "bench" } } })
    .setMethod("POST")
    .setBodyType("json")
    .setSignal(signal);
  add(
    "Request.clone/structured",
    () => cloneSource.clone(),
    (value) => {
      assert.notEqual(value, cloneSource);
      assert.equal(value.url, cloneSource.url);
      assert.equal(value.method, "POST");
      assert.equal(value.signal, signal);
      assert.equal(value.getBodyDataString(), cloneSource.getBodyDataString());
      for (const key of ["headers", "query", "body", "meta"] as const) {
        assert.deepEqual(value[key], cloneSource[key]);
        assert.notEqual(value[key], cloneSource[key]);
      }
      assert.notEqual(value.query.tag, cloneSource.query.tag);
      assert.notEqual((value.body as typeof body).nested, body.nested);
      assert.notEqual(value.meta.nested, cloneSource.meta.nested);
    },
  );
  const callback = () => undefined;
  const fallbackSource = new Request({ ...base, bodyData: { callback }, meta: { callback } });
  add(
    "Request.clone/uncloneable-fallback",
    () => fallbackSource.clone(),
    (value) => {
      assert.notEqual(value, fallbackSource);
      assert.notEqual(value.meta, fallbackSource.meta);
      assert.equal(value.meta.callback, callback);
      assert.notEqual(value.body, fallbackSource.body);
      assert.deepEqual(value.body, { callback });
    },
    1_000,
  );
  const extraQuery: RequestQuery = { tag: ["replacement"], page: 2 };
  add(
    "Request.withQuery/merge-deep-copy",
    () => cloneSource.withQuery(extraQuery),
    (value) => {
      assert.notEqual(value, cloneSource);
      assert.deepEqual(value.query, { ...query, ...extraQuery });
      assert.notEqual(value.query.tag, extraQuery.tag);
      assert.deepEqual(cloneSource.query, query);
      assert.equal(value.signal, signal);
      assert.notEqual(value.body, cloneSource.body);
    },
  );

  for (const url of [
    "https://example.com/",
    "http://example.com/other",
    "https://example.com:8080/v2/users?active=true",
    "https://example.com/a//b?tag=a&tag=b&tag=c",
    "https://example.com/?constructor=a&constructor=b&toString=c&__proto__=d&__proto__=e",
    "https://[::1]:8443/api?q=hello%20world",
  ]) {
    add(
      `PreparedRequest.constructor/${url}`,
      () => new PreparedRequest(url),
      (value) => {
        const expected = new URL(url);
        const actual = new URL(value.url);
        assert.equal(actual.origin, expected.origin);
        assert.equal(actual.pathname, expected.pathname);
        assert.deepEqual([...actual.searchParams], [...expected.searchParams]);
        assert.equal(Object.getPrototypeOf(value.query), null);
      },
    );
  }
  errorCase(
    "PreparedRequest.constructor/invalid-url",
    () => new PreparedRequest("not-a-valid-url"),
    /invalid url/i,
  );

  const patterns: UrlPattern[] = [
    { entity: "track", regex: /music\.yandex\.ru\/track\/(?<id>\d+)/, groupNames: ["id"] },
    { entity: "album", regex: /music\.yandex\.ru\/album\/(?<id>\d+)/, groupNames: ["id"] },
    { entity: "artist", regex: /music\.yandex\.ru\/artist\/(?<id>\d+)/, groupNames: ["id"] },
    {
      entity: "playlist",
      regex: /music\.yandex\.ru\/users\/(?<user>[\w.-]+)\/playlists\/(?<id>\d+)/,
      groupNames: ["id", "user"],
    },
    {
      entity: "playlist",
      regex: /music\.yandex\.ru\/playlists?\/(?<uid>(?:ar\.)?[A-Za-z0-9-]+)/,
      groupNames: ["uid"],
    },
  ];
  add(
    "UrlExtractor.constructor",
    () => new UrlExtractor(),
    (value) => {
      assert.ok(value instanceof UrlExtractor);
      assert.throws(
        () => value.extractId("https://example.com/", "track", "missing"),
        /No patterns registered/,
      );
    },
  );
  const registration = new UrlExtractor();
  add(
    "UrlExtractor.registerPlatform/fixed-platform",
    () => {
      registration.registerPlatform("yandex", patterns);
      return registration;
    },
    (value) =>
      assert.deepEqual(value.extractId("https://music.yandex.ru/track/123", "track", "yandex"), {
        id: "123",
      }),
  );
  const extractor = new UrlExtractor();
  extractor.registerPlatform("yandex", patterns);
  for (const [label, url, entity, cast, expected] of [
    ["track-string", "https://music.yandex.ru/track/25063569", "track", false, { id: "25063569" }],
    ["track-number", "https://music.yandex.ru/track/25063569", "track", true, { id: 25063569 }],
    ["album", "https://music.yandex.ru/album/123456", "album", false, { id: "123456" }],
    ["artist", "https://music.yandex.ru/artist/789", "artist", false, { id: "789" }],
    [
      "multiple-groups",
      "https://music.yandex.ru/users/dirold2/playlists/42",
      "playlist",
      false,
      { id: "42", user: "dirold2" },
    ],
    [
      "second-pattern",
      "https://music.yandex.ru/playlists/ar123456",
      "playlist",
      false,
      { uid: "ar123456" },
    ],
    ["leading-zero", "https://music.yandex.ru/track/00123", "track", true, { id: "00123" }],
    [
      "unsafe-integer",
      "https://music.yandex.ru/track/9007199254740993",
      "track",
      true,
      { id: "9007199254740993" },
    ],
  ] as const) {
    equal(
      `UrlExtractor.extractId/${label}`,
      () => extractor.extractId(url, entity, "yandex", cast),
      expected,
    );
  }
  equal(
    "UrlExtractor.extractId/default-cast",
    () => extractor.extractId("https://music.yandex.ru/track/123", "track", "yandex"),
    { id: "123" },
  );
  for (const [label, regex] of [
    ["global", /https:\/\/example\.com\/track\/(?<id>\d+)/g],
    ["sticky", /https:\/\/example\.com\/track\/(?<id>\d+)/y],
  ] as const) {
    const statefulExtractor = new UrlExtractor();
    statefulExtractor.registerPlatform("example", [{ entity: "track", regex, groupNames: ["id"] }]);
    equal(
      `UrlExtractor.extractId/${label}-repeated`,
      () => statefulExtractor.extractId("https://example.com/track/123", "track", "example"),
      { id: "123" },
    );
  }
  const decimalExtractor = new UrlExtractor();
  decimalExtractor.registerPlatform("example", [
    { entity: "value", regex: /example\.com\/(?<id>[^/]+)$/, groupNames: ["id"] },
  ]);
  for (const [input, expected] of [
    ["-12.5", -12.5],
    ["0", 0],
    ["1e3", "1e3"],
    ["Infinity", "Infinity"],
  ] as const) {
    equal(
      `UrlExtractor.extractId/cast-${input}`,
      () => decimalExtractor.extractId(`https://example.com/${input}`, "value", "example", true),
      { id: expected },
    );
  }
  errorCase(
    "UrlExtractor.extractId/unknown-platform",
    () => extractor.extractId("https://example.com/", "track", "missing"),
    /No patterns registered/,
  );
  errorCase(
    "UrlExtractor.extractId/unknown-entity",
    () => extractor.extractId("https://music.yandex.ru/track/123", "missing", "yandex"),
    /No patterns registered/,
  );
  errorCase(
    "UrlExtractor.extractId/no-match",
    () => extractor.extractId("https://music.yandex.ru/unknown/123", "track", "yandex"),
    /Invalid track URL/,
  );
  const malformed = new UrlExtractor();
  malformed.registerPlatform("example", [
    { entity: "track", regex: /example\.com\/track\/(?<id>\d+)/, groupNames: ["missing"] },
  ]);
  errorCase(
    "UrlExtractor.extractId/missing-group",
    () => malformed.extractId("https://example.com/track/123", "track", "example"),
    /Missing "missing"/,
  );

  const appendCase = (label: string, url: string, input: RequestQuery, expected: string) => {
    equal(`appendQueryToUrl/${label}`, () => appendQueryToUrl(url, input), expected);
  };
  appendCase(
    "scalars",
    "http://example.com/api",
    { foo: "bar", num: 42, flag: true },
    "http://example.com/api?foo=bar&num=42&flag=true",
  );
  appendCase("empty", "http://example.com/api", {}, "http://example.com/api");
  appendCase("empty-normalizes-url", "https://EXAMPLE.com:443", {}, "https://example.com/");
  appendCase(
    "existing-scalar-overwrite",
    "https://example.com/api?foo=old&foo=older&keep=yes",
    { foo: "new" },
    "https://example.com/api?foo=new&keep=yes",
  );
  appendCase(
    "array-appends-existing",
    "https://example.com/api?tag=old",
    { tag: ["a", null, "b", undefined] },
    "https://example.com/api?tag=old&tag=a&tag=b",
  );
  appendCase(
    "nullish-only-preserves",
    "https://example.com/api?a=old",
    { a: null, b: undefined, c: [null, undefined], d: [] },
    "https://example.com/api?a=old",
  );
  appendCase(
    "falsy-values",
    "https://example.com/api",
    { items: [0, false, ""], zero: 0, flag: false },
    "https://example.com/api?items=0&items=false&items=&zero=0&flag=false",
  );
  appendCase(
    "unicode-encoding-hash",
    "https://example.com/a#section",
    { q: "тест & space", "a+b": "x/y?" },
    "https://example.com/a?q=%D1%82%D0%B5%D1%81%D1%82+%26+space&a%2Bb=x%2Fy%3F#section",
  );
  appendCase("invalid-url", "not-a-valid-url", { foo: "bar" }, "not-a-valid-url");
  appendCase("relative-url", "/api?keep=yes#part", { foo: "bar" }, "/api?keep=yes#part");
  const inherited: RequestQuery = Object.assign(Object.create({ inherited: "skip" }), {
    own: "keep",
  });
  appendCase(
    "ignores-inherited-keys",
    "https://example.com/",
    inherited,
    "https://example.com/?own=keep",
  );
  const special: RequestQuery = Object.assign(Object.create(null), {
    constructor: "a",
    toString: "b",
  });
  special.__proto__ = "c";
  appendCase(
    "null-prototype-special-keys",
    "https://example.com/",
    special,
    "https://example.com/?constructor=a&toString=b&__proto__=c",
  );

  return cases;
}
