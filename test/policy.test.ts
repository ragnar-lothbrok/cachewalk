import { describe, expect, test } from "vitest";
import { type CacheKind, currentAge, freshness, mayStore, parseMessage } from "../src/engine/index.ts";
import { START } from "./helpers.ts";

const DATE = "Date: Mon, 05 Jan 2026 09:00:00 GMT";
const life = (kind: CacheKind, text: string, status = 200) => {
  const f = freshness(kind, { status, headers: parseMessage(text).headers }, START);
  return [f.seconds, f.source];
};
const store = (kind: CacheKind, text: string, status = 200, request = "") => {
  const d = mayStore(kind, parseMessage(request).headers, { status, headers: parseMessage(text).headers });
  return [d.store, d.rule.label];
};

describe("freshness lifetime", () => {
  test("RFC 9111 §5.2.2.10: s-maxage wins, but only in a shared cache", () => {
    expect(life("shared", "Cache-Control: max-age=10, s-maxage=99")).toEqual([99, "s-maxage"]);
    expect(life("private", "Cache-Control: max-age=10, s-maxage=99")).toEqual([10, "max-age"]);
  });
  test("RFC 9111 §5.3: Expires counts from Date, and max-age beats it", () => {
    const expires = `${DATE}\nExpires: Mon, 05 Jan 2026 09:05:00 GMT`;
    expect(life("private", expires)).toEqual([300, "expires"]);
    expect(life("private", `${expires}\nCache-Control: max-age=7`)).toEqual([7, "max-age"]);
    expect(life("private", "Expires: Mon, 05 Jan 2026 09:01:00 GMT")).toEqual([60, "expires"]); // no Date: time received
  });
  test("RFC 9111 §5.3: an invalid or past Expires means already expired", () => {
    expect(life("private", "Expires: 0\nLast-Modified: Mon, 01 Jan 2024 00:00:00 GMT")).toEqual([0, "expires"]);
    expect(life("private", `${DATE}\nExpires: Mon, 05 Jan 2026 08:00:00 GMT`)).toEqual([0, "expires"]);
  });
  test("RFC 9111 §4.2.1: an unusable max-age counts as stale", () => {
    expect(life("private", "Cache-Control: max-age=ten")).toEqual([0, "max-age"]);
  });
  test("RFC 9111 §4.2.2: the guess is 10% of the time since Last-Modified", () => {
    const lm = `${DATE}\nLast-Modified: Mon, 05 Jan 2026 08:00:00 GMT`;
    expect(life("private", lm)).toEqual([360, "heuristic"]);
    expect(life("private", lm, 500)).toEqual([0, "none"]);
    expect(life("private", `${lm}\nCache-Control: public`, 500)).toEqual([360, "heuristic"]);
    expect(life("private", DATE)).toEqual([0, "none"]);
  });
  test("RFC 9213 §2.2: a CDN with CDN-Cache-Control ignores Cache-Control and Expires", () => {
    const both = `${DATE}\nCache-Control: max-age=10\nExpires: Mon, 05 Jan 2026 10:00:00 GMT\n`;
    expect(life("shared", `${both}CDN-Cache-Control: max-age=600`)).toEqual([600, "max-age"]);
    expect(life("private", `${both}CDN-Cache-Control: max-age=600`)).toEqual([10, "max-age"]);
    expect(life("shared", `${both}CDN-Cache-Control: must-revalidate`)).toEqual([0, "none"]);
    expect(life("shared", `${both}CDN-Cache-Control: Max-Age=600`)).toEqual([10, "max-age"]); // invalid, so ignored
  });
});

describe("storing", () => {
  test("RFC 9111 §5.2.2.5: no-store stops every cache", () => {
    for (const kind of ["private", "shared"] as const) expect(store(kind, "Cache-Control: no-store, max-age=60, public")).toEqual([false, "RFC 9111 §5.2.2.5"]);
  });
  test("RFC 9111 §5.2.2.7: private stops only shared caches", () => {
    expect(store("shared", "Cache-Control: private, max-age=60")).toEqual([false, "RFC 9111 §5.2.2.7"]);
    expect(store("private", "Cache-Control: private", 500)[0]).toBe(true);
  });
  test("RFC 9111 §3.5: Authorization needs public, s-maxage or must-revalidate in a shared cache", () => {
    const auth = "Authorization: Bearer demo";
    expect(store("shared", "Cache-Control: max-age=60", 200, auth)).toEqual([false, "RFC 9111 §3.5"]);
    expect(store("shared", "Cache-Control: max-age=60, proxy-revalidate", 200, auth)[0]).toBe(false);
    expect(store("private", "Cache-Control: max-age=60", 200, auth)[0]).toBe(true);
    for (const d of ["public", "s-maxage=5", "must-revalidate"]) expect(store("shared", `Cache-Control: max-age=60, ${d}`, 200, auth)[0], d).toBe(true);
  });
  test("RFC 9111 §3: other statuses need explicit caching headers", () => {
    expect(store("private", "", 302)[0]).toBe(false);
    expect(store("private", "Cache-Control: max-age=5", 302)[0]).toBe(true);
    expect(store("private", "Expires: 0", 302)[0]).toBe(true);
    expect(store("private", "Cache-Control: s-maxage=5", 302)[0]).toBe(false);
    expect(store("shared", "Cache-Control: s-maxage=5", 302)[0]).toBe(true);
    expect(store("private", "Cache-Control: public", 500)[0]).toBe(true);
    for (const s of [200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501]) expect(store("shared", "", s)[0], String(s)).toBe(true);
  });
  test("RFC 9213 §2.2: CDN-Cache-Control decides for the CDN alone", () => {
    const h = "Cache-Control: no-store\nCDN-Cache-Control: max-age=60";
    expect(store("shared", h)[0]).toBe(true);
    expect(store("private", h)[0]).toBe(false);
    expect(store("shared", "Cache-Control: max-age=60\nCDN-Cache-Control: no-store")[0]).toBe(false);
  });
});

describe("RFC 9111 §4.2.3: age", () => {
  const base = { ageValue: 0, dateValue: 1000, requestTime: 1000, responseTime: 1000, now: 1000 };
  test("grows with time in the cache", () => expect(currentAge({ ...base, now: 1060 })).toBe(60));
  test("starts from the Age header plus the response delay", () =>
    expect(currentAge({ ...base, ageValue: 30, dateValue: 1004, responseTime: 1004, now: 1010 })).toBe(40));
  test("uses Date when that gives a larger value", () => expect(currentAge({ ...base, dateValue: 900, ageValue: 30 })).toBe(100));
  test("a Date in the future does not make it negative", () => expect(currentAge({ ...base, dateValue: 5000 })).toBe(0));
});
