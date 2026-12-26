import { describe, expect, test } from "vitest";
import { etagMatches, formatDuration, parseCacheControl, parseDate, parseDuration, parseMessage, parseTargeted, seconds, varyMismatch } from "../src/engine/index.ts";

describe("pasted text", () => {
  test("reads a status line, curl -v prefixes and repeated fields", () => {
    const m = parseMessage("< HTTP/2 404\r\n< cache-control: max-age=5\r\nVary: a\nVary: b\n\nnot a header");
    expect(m.status).toBe(404);
    expect(m.headers).toEqual([["cache-control", "max-age=5"], ["Vary", "a"], ["Vary", "b"]]);
    expect(m.problems).toHaveLength(1);
  });
});

describe("Cache-Control", () => {
  test("RFC 9111 §5.2: names ignore case, and arguments may be tokens or quoted", () => {
    const d = parseCacheControl('Max-Age="60", NO-CACHE="Set-Cookie, X-A", public');
    expect([...d]).toEqual([["max-age", "60"], ["no-cache", "Set-Cookie, X-A"], ["public", true]]);
  });
  test("RFC 9111 §4.2.1: the first of a repeated directive is used", () => {
    expect(seconds(parseCacheControl("max-age=1, max-age=100"), "max-age")).toBe(1);
  });
  test("RFC 9111 §1.2.2: only whole seconds are valid, and huge values are capped", () => {
    for (const bad of ["max-age=1.5", "max-age=-1", "max-age=abc", "max-age", "max-age=", "max-age=60; public"]) {
      expect(seconds(parseCacheControl(bad), "max-age"), bad).toBeNaN();
    }
    expect(seconds(parseCacheControl("max-age=99999999999999"), "max-age")).toBe(2 ** 31);
  });
});

describe("CDN-Cache-Control", () => {
  test("RFC 9213 §2.1: a valid Dictionary, with parameters ignored", () => {
    expect([...parseTargeted('max-age=60;x=1, no-cache="a, b" ,\tprivate')!]).toEqual([["max-age", "60"], ["no-cache", "a, b"], ["private", true]]);
  });
  test("RFC 9213 §2.1: an empty or malformed field is ignored as a whole", () => {
    for (const bad of ["", "  ", "Max-Age=60", "max-age=60,", "max-age=60; public", "max-age = 60", "max-age=60 public", 'a="open', "a=(1 2", "a=1.2.3"]) {
      const parsed = parseTargeted(bad);
      if (bad === "max-age=60; public") expect(parsed?.has("public")).toBe(false); // read as a parameter
      else expect(parsed, bad).toBeUndefined();
    }
  });
  test("RFC 9213 §2.1: values of the wrong type are not turned into numbers", () => {
    expect(seconds(parseTargeted("max-age=60.0")!, "max-age")).toBeNaN();
    expect(seconds(parseTargeted('max-age="60"')!, "max-age")).toBeNaN();
    expect(parseTargeted("no-store=?0")!.has("no-store")).toBe(false);
  });
  test("RFC 8941 §3.2: the last of a repeated key is used", () => {
    expect(parseTargeted("max-age=1, max-age=2")!.get("max-age")).toBe("2");
  });
});

test("RFC 9110 §5.6.7: all three date formats, and nothing else", () => {
  const t = Date.UTC(1994, 10, 6, 8, 49, 37) / 1000;
  expect(parseDate("Sun, 06 Nov 1994 08:49:37 GMT")).toBe(t);
  expect(parseDate("Sunday, 06-Nov-94 08:49:37 GMT")).toBe(t);
  expect(parseDate("Sun Nov  6 08:49:37 1994")).toBe(t);
  for (const bad of ["0", "-1", "", "Sun, 06 Nov 1994 08:49:37 PST", "Sun, 31 Feb 2026 08:00:00 GMT", "2026-01-05T09:00:00Z"]) expect(parseDate(bad), bad).toBeUndefined();
});

test("RFC 9110 §13.1.2: If-None-Match uses weak comparison", () => {
  expect(etagMatches('"x", W/"a"', '"a"')).toBe(true);
  expect(etagMatches('"a"', 'W/"a"')).toBe(true);
  expect(etagMatches("*", '"a"')).toBe(true);
  expect(etagMatches('"b"', '"a"')).toBe(false);
  expect(etagMatches('"a"', undefined)).toBe(false);
});

test("RFC 9111 §4.1: Vary compares nominated headers, ignoring list whitespace", () => {
  expect(varyMismatch(["accept"], [["Accept", "a,b"]], [["accept", "a ,  b"]])).toBeUndefined();
  expect(varyMismatch(["accept"], [["Accept", "a"]], [])).toBe("accept");
  expect(varyMismatch(["accept"], [], [])).toBeUndefined();
  expect(varyMismatch(["*"], [], [])).toBe("*");
});

test("durations", () => {
  expect(parseDuration("1h 30m")).toBe(5400);
  expect(parseDuration("90")).toBe(90);
  expect(parseDuration("2 days")).toBe(172800);
  for (const bad of ["", "soon", "5 parsecs", "-5s"]) expect(parseDuration(bad), bad).toBeUndefined();
  expect(formatDuration(90061)).toBe("1 d 1 h 1 min 1 s");
  expect(formatDuration(0)).toBe("0 s");
});
