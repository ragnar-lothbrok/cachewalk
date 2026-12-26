import { expect, test } from "vitest";
import { type Scenario, lint } from "../src/engine/index.ts";
import { get, scenario } from "./helpers.ts";

const ids = (response: string, extra: Partial<Scenario> = {}, events = [get(0)]) => lint(scenario(response, events, extra)).map((w) => `${w.severity}:${w.id}`);
const HTML = "Content-Type: text/html\nETag: \"a\"\n";

test("personal page that a shared cache may store (RFC 9111 §5.2.2.7)", () => {
  expect(ids(`${HTML}Cache-Control: max-age=60`, { personal: true })).toContain("danger:personal-shared");
  expect(ids(`${HTML}Cache-Control: max-age=60\nVary: Cookie`, { personal: true })).toContain("warning:personal-shared");
  expect(ids(`${HTML}Cache-Control: private, max-age=60`, { personal: true })).toEqual([]);
});
test("Set-Cookie on a cacheable response (RFC 9111 §7.3)", () => {
  expect(ids(`${HTML}Cache-Control: max-age=60\nSet-Cookie: a=1`)).toContain("danger:set-cookie");
  expect(ids(`${HTML}Cache-Control: private, max-age=60\nSet-Cookie: a=1`)).toEqual([]);
  expect(ids(`${HTML}Cache-Control: private\nCDN-Cache-Control: max-age=9\nSet-Cookie: a=1`)).toContain("danger:set-cookie");
});
test("Vary that splits the cache too much (RFC 9111 §4.1)", () => {
  expect(ids(`${HTML}Cache-Control: max-age=60\nVary: Accept-Encoding, User-Agent`)).toEqual(["warning:vary-wide"]);
  expect(ids(`${HTML}Cache-Control: max-age=60\nVary: Accept-Encoding`)).toEqual([]);
  expect(ids(`${HTML}Cache-Control: max-age=60\nVary: *`)).toContain("warning:vary-star");
});
test("no-cache mistaken for no-store (RFC 9111 §5.2.2.4)", () => {
  expect(ids(`${HTML}Cache-Control: no-cache`)).toEqual(["info:no-cache"]);
  expect(ids(`${HTML}Cache-Control: no-cache`, { personal: true })).toContain("warning:no-cache");
  expect(ids(`${HTML}Cache-Control: no-cache, no-store`)).toEqual([]);
});
test("long max-age on HTML (RFC 9111 §5.2.2.1)", () => {
  expect(ids(`${HTML}Cache-Control: max-age=3600`)).toEqual(["warning:long-html"]);
  expect(ids(`${HTML}Cache-Control: max-age=60, s-maxage=86400`)).toEqual(["info:age-penalty"]);
  expect(ids("Content-Type: text/css\nETag: \"a\"\nCache-Control: max-age=3600")).toEqual([]);
});
test("directives that cancel each other", () => {
  expect(ids("Cache-Control: no-store, max-age=60")).toContain("warning:no-store-conflict");
  expect(ids(`${HTML}Cache-Control: private, s-maxage=60`)).toContain("warning:private-conflict");
  expect(ids(`${HTML}Cache-Control: s-maxage=60, stale-while-revalidate=60`)).toContain("warning:stale-blocked");
  expect(ids(`${HTML}Cache-Control: immutable`)).toContain("info:immutable-alone");
});
test("values that caches ignore", () => {
  expect(ids(`${HTML}Cache-Control: max-age=60; public`)).toContain("warning:bad-number");
  expect(ids(`${HTML}Cache-Control: maxage=60`)).toContain("info:unknown-directive");
  expect(ids(`${HTML}Cache-Control: max-age=60\nCDN-Cache-Control: Max-Age=60`)).toContain("warning:bad-cdn-field");
  expect(ids("ETag: abc\nCache-Control: max-age=60")).toContain("warning:bad-etag");
  expect(ids("Pragma: no-cache")).toContain("warning:pragma");
  expect(ids("???")).toContain("warning:unreadable");
});
test("CDN-Cache-Control that undoes private (RFC 9213 §2.2)", () => {
  expect(ids(`${HTML}Cache-Control: private\nCDN-Cache-Control: max-age=60`)).toContain("info:cdn-override");
  expect(ids(`${HTML}Cache-Control: private\nCDN-Cache-Control: private`)).not.toContain("info:cdn-override");
});
test("things worth knowing", () => {
  expect(ids("Last-Modified: Mon, 05 Jan 2026 08:00:00 GMT")).toContain("warning:heuristic");
  expect(ids("Cache-Control: max-age=60")).toEqual(["info:no-validator"]);
  expect(ids(`${HTML}Cache-Control: max-age=60\nAge: 5`)).toContain("info:age-present");
  expect(ids(`${HTML}Cache-Control: max-age=60`, {}, [get(0, "A", "Cookie: a=1")])).toContain("info:cookie-request");
});
