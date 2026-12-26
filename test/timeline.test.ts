import { describe, expect, test } from "vitest";
import { get, on, path, paths, rule, run, step } from "./helpers.ts";

const E = 'ETag: "a"\n';

describe("freshness over time", () => {
  test("RFC 9111 §4.2: fresh while lifetime > age, stale when they are equal", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0), get(59), get(60)], { cdn: false });
    expect(paths(r)).toEqual(["browser:miss", "browser:hit", "browser:revalidated"]);
    expect(rule(r[1], "browser")).toBe("RFC 9111 §5.2.2.1");
    expect(r[1].seen.age).toBe(59);
    expect(r[1].origin).toEqual([]);
  });
  test("RFC 9111 §4.2.3: age carries over from the CDN to the browser", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0, "A"), get(50, "B"), get(59, "B"), get(60, "B")]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:miss cdn:hit", "browser:hit", "browser:revalidated cdn:revalidated"]);
    expect(r.map((x) => x.seen.age)).toEqual([0, 50, 59, 0]);
  });
  test("RFC 9213 §2.3: a copy that is old when it leaves the CDN reaches the browser stale", () => {
    const r = run(`${E}Cache-Control: max-age=60\nCDN-Cache-Control: max-age=3600`, [get(0, "A"), get(1800, "B"), get(1801, "B")]);
    expect(path(r[2])).toBe("browser:revalidated cdn:hit");
  });
  test("RFC 9111 §5.1: an Age in the pasted headers counts from the start", () => {
    const r = run(`${E}Date: Mon, 05 Jan 2026 09:00:00 GMT\nAge: 50\nCache-Control: max-age=60`, [get(0), get(9), get(10)], { cdn: false });
    expect(r.map((x) => x.seen.age)).toEqual([50, 59, 50]);
    expect(paths(r)).toEqual(["browser:miss", "browser:hit", "browser:revalidated"]);
  });
  test("RFC 9111 §5.3: Expires keeps its distance from Date in later responses", () => {
    const r = run(`${E}Date: Mon, 05 Jan 2026 09:00:00 GMT\nExpires: Mon, 05 Jan 2026 09:01:00 GMT`, [get(0), get(60), get(119), get(120)], { cdn: false });
    expect(paths(r)).toEqual(["browser:miss", "browser:revalidated", "browser:hit", "browser:revalidated"]);
  });
  test("RFC 9111 §4.2.2: heuristic freshness is used in both caches", () => {
    const r = run("Last-Modified: Mon, 05 Jan 2026 08:00:00 GMT", [get(0), get(359), get(359, "B"), get(360)]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:hit", "browser:miss cdn:hit", "browser:revalidated cdn:revalidated"]);
    expect(rule(r[1], "browser")).toBe("RFC 9111 §4.2.2");
  });
});

describe("directives", () => {
  test("RFC 9111 §5.2.2.4: no-cache stores, but checks before every use", () => {
    const r = run(`${E}Cache-Control: no-cache, max-age=600`, [get(0), get(1), on(2, "change"), get(3)]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:revalidated cdn:revalidated", "browser:miss cdn:miss"]);
    expect(rule(r[1], "browser")).toBe("RFC 9111 §5.2.2.4");
    expect(r[1].origin).toEqual([{ status: 304, background: false }]);
    expect(r[2].seen.version).toBe(2);
  });
  test("RFC 9111 §5.2.2.5: no-store is bypassed everywhere, every time", () => {
    const r = run(`${E}Cache-Control: no-store`, [get(0), get(1)]);
    expect(paths(r)).toEqual(["browser:bypass cdn:bypass", "browser:bypass cdn:bypass"]);
    expect(rule(r[1], "cdn")).toBe("RFC 9111 §5.2.2.5");
  });
  test("RFC 9111 §5.2.2.7: private is kept by the browser and not by the CDN", () => {
    const r = run(`${E}Cache-Control: private, max-age=60`, [get(0), get(1), get(2, "B"), get(60)], { personal: true });
    expect(paths(r)).toEqual(["browser:miss cdn:bypass", "browser:hit", "browser:miss cdn:bypass", "browser:revalidated cdn:bypass"]);
    expect(r.flatMap((x) => x.alerts)).toEqual([]);
  });
  test("RFC 9111 §5.2.2.10: s-maxage gives the CDN its own lifetime", () => {
    const r = run(`${E}Cache-Control: max-age=0, s-maxage=60`, [get(0), get(59), get(60)]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:revalidated cdn:hit", "browser:revalidated cdn:revalidated"]);
    expect(rule(r[1], "cdn")).toBe("RFC 9111 §5.2.2.10");
  });
  test("RFC 9111 §3.5: requests with Authorization skip the CDN unless the response opts in", () => {
    const auth = "Authorization: Bearer demo";
    expect(paths(run(`${E}Cache-Control: max-age=60`, [get(0, "A", auth), get(1, "B", auth)]))).toEqual(["browser:miss cdn:bypass", "browser:miss cdn:bypass"]);
    expect(paths(run(`${E}Cache-Control: max-age=60, public`, [get(0, "A", auth), get(1, "B", auth)]))[1]).toBe("browser:miss cdn:hit");
  });
  test("RFC 8246 §2: immutable skips the check on reload, only while fresh, and not on a hard reload", () => {
    const events = [get(0), get(10, "A", "", "reload"), get(20, "A", "", "hard"), get(90, "A", "", "reload")];
    expect(paths(run(`${E}Cache-Control: max-age=60, immutable`, events, { cdn: false }))).toEqual(["browser:miss", "browser:hit", "browser:bypass", "browser:revalidated"]);
    expect(paths(run(`${E}Cache-Control: max-age=60`, events, { cdn: false }))[1]).toBe("browser:revalidated");
  });
});

describe("Vary", () => {
  test("RFC 9111 §4.1: one stored copy per value of the named header", () => {
    const en = "Accept-Language: en", fr = "Accept-Language: fr";
    const r = run(`${E}Cache-Control: max-age=60\nVary: Accept-Language`, [get(0, "A", en), get(1, "B", fr), get(2, "C", en), get(3, "D", fr), get(4, "E")]);
    expect(r.map((x) => step(x, "cdn").outcome)).toEqual(["miss", "miss", "hit", "hit", "miss"]);
    expect(rule(r[1], "cdn")).toBe("RFC 9111 §4.1");
  });
  test("RFC 9111 §4.1: Vary: * never matches", () => {
    const r = run(`${E}Cache-Control: max-age=60\nVary: *`, [get(0), get(1)]);
    expect(path(r[1])).toBe("browser:miss cdn:miss");
  });
});

describe("validation", () => {
  test("RFC 9111 §4.3.1: Last-Modified is used when there is no ETag", () => {
    const r = run("Cache-Control: no-cache\nLast-Modified: Mon, 05 Jan 2026 08:00:00 GMT", [get(0), get(5), on(6, "change"), get(7)], { cdn: false });
    expect(r.map((x) => x.origin[0].status)).toEqual([200, 304, 200]);
  });
  test("RFC 9111 §4.3: without a validator the full response is fetched again", () => {
    const r = run("Cache-Control: no-cache", [get(0), get(5)], { cdn: false });
    expect(path(r[1])).toBe("browser:miss");
    expect(r[1].origin[0].status).toBe(200);
  });
  test("RFC 9111 §4.3.4: a 304 restarts the lifetime", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0), get(100), get(159), get(160)], { cdn: false });
    expect(paths(r)).toEqual(["browser:miss", "browser:revalidated", "browser:hit", "browser:revalidated"]);
  });
  test("RFC 9111 §4.3.2: the CDN answers a browser's check from its own fresh copy", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0), get(10, "A", "", "reload")]);
    expect(path(r[1])).toBe("browser:revalidated cdn:hit");
    expect(r[1].origin).toEqual([]);
  });
  test("RFC 9111 §4.3.2: with an empty CDN the browser's check goes through, and the 304 is not stored", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0), on(5, "purge"), get(10, "A", "", "reload"), get(11, "B")]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:revalidated cdn:miss", "browser:miss cdn:miss"]);
  });
  test("RFC 9111 §5.2.1: request directives reach the CDN's decision only if it obeys them", () => {
    const events = [get(0), get(10, "A", "", "hard")];
    expect(path(run(`${E}Cache-Control: max-age=60`, events)[1])).toBe("browser:bypass cdn:hit");
    expect(path(run(`${E}Cache-Control: max-age=60`, events, { cdnObeysRequests: true })[1])).toBe("browser:bypass cdn:revalidated");
  });
  test("RFC 9111 §5.2.1.1 to §5.2.1.5: request directives in the browser cache", () => {
    const at = (cc: string, t = 30) => path(run(`${E}Cache-Control: max-age=60`, [get(0), get(t, "A", `Cache-Control: ${cc}`)], { cdn: false })[1]);
    expect(at("max-age=30")).toBe("browser:hit");
    expect(at("max-age=29")).toBe("browser:revalidated");
    expect(at("min-fresh=30")).toBe("browser:hit");
    expect(at("min-fresh=31")).toBe("browser:revalidated");
    expect(at("no-cache")).toBe("browser:revalidated");
    expect(at("max-stale=10", 70)).toBe("browser:stale");
    expect(at("max-stale=9", 70)).toBe("browser:revalidated");
    expect(at("max-stale", 7000)).toBe("browser:stale");
    const r = run(`${E}Cache-Control: max-age=60`, [get(0, "A", "Cache-Control: no-store"), get(1)], { cdn: false });
    expect(paths(r)).toEqual(["browser:bypass", "browser:miss"]);
  });
});

describe("stale-while-revalidate", () => {
  const cc = `${E}Cache-Control: max-age=60, stale-while-revalidate=30`;
  test("RFC 5861 §3: serves the old copy, then refreshes in the background", () => {
    const r = run(cc, [get(0), on(10, "change"), get(90), get(91), get(300)], { cdn: false });
    expect(paths(r)).toEqual(["browser:miss", "browser:stale (browser:miss)", "browser:hit", "browser:revalidated"]);
    expect(r[1].seen).toMatchObject({ version: 1, outdated: true, age: 90 });
    expect(r[1].origin).toEqual([{ status: 200, background: true }]);
    expect(r[2].seen.version).toBe(2);
  });
  test("RFC 5861 §3: stops at the end of the window", () => {
    expect(path(run(cc, [get(0), get(91)], { cdn: false })[1])).toBe("browser:revalidated");
  });
  test("RFC 9111 §4.2.4: s-maxage, must-revalidate, proxy-revalidate and no-cache forbid it in the CDN", () => {
    for (const [d, label] of [["s-maxage=60", "§5.2.2.10"], ["must-revalidate", "§5.2.2.2"], ["proxy-revalidate", "§5.2.2.8"], ["no-cache", "§5.2.2.4"]]) {
      const r = run(`${cc}, ${d}`, [get(0), get(70, "B")]);
      expect(path(r[1]), d).toBe("browser:miss cdn:revalidated");
      expect(rule(r[1], "cdn"), d).toBe(`RFC 9111 ${label}`);
    }
  });
  test("RFC 9111 §5.2.2.8: proxy-revalidate does not bind the browser, must-revalidate does", () => {
    expect(path(run(`${cc}, proxy-revalidate`, [get(0), get(70)], { cdn: false })[1])).toMatch(/^browser:stale/);
    expect(path(run(`${cc}, must-revalidate`, [get(0), get(70)], { cdn: false })[1])).toBe("browser:revalidated");
  });
});

describe("failures", () => {
  const cc = `${E}Cache-Control: max-age=60, stale-if-error=100`;
  test("RFC 5861 §4: stale-if-error covers a 5xx and no answer, up to its limit", () => {
    for (const kind of ["fail", "down"] as const) {
      const r = run(cc, [get(0), on(1, kind), get(160, "B"), get(161, "B")]);
      expect(step(r[0 + 1], "cdn").outcome).toBe("stale");
      expect(step(r[2], "cdn").outcome).toBe("error");
      expect(r[2].seen.status).toBe(kind === "fail" ? 503 : 504);
    }
  });
  test("RFC 9111 §5.2.2.2: must-revalidate gives an error and not a stale copy", () => {
    const r = run(`${cc}, must-revalidate`, [get(0), on(1, "down"), get(61, "B")], { staleWhenDisconnected: true });
    expect(r[1].seen).toMatchObject({ status: 504, version: undefined });
  });
  test("RFC 9111 §4.2.4: a disconnected cache may serve stale if it is set up to", () => {
    const events = [get(0), on(1, "down"), get(61, "B")];
    expect(run(`${E}Cache-Control: max-age=60`, events)[1].seen.status).toBe(504);
    expect(run(`${E}Cache-Control: max-age=60`, events, { staleWhenDisconnected: true })[1].seen.version).toBe(1);
  });
  test("a fresh copy hides an outage, and an error does not evict the stored copy", () => {
    const r = run(`${E}Cache-Control: max-age=60`, [get(0), on(1, "fail"), get(59), get(61), on(62, "recover"), get(63)], { cdn: false });
    expect(paths(r)).toEqual(["browser:miss", "browser:hit", "browser:error", "browser:revalidated"]);
  });
  test("nothing stored and nothing answering", () => {
    expect(run("", [on(0, "down"), get(1)], { cdn: false })[0].seen.status).toBe(0);
  });
});

describe("who sees what", () => {
  test("RFC 9111 §7.3: Set-Cookie does not stop caching, so both page and cookie leak", () => {
    const r = run("Cache-Control: max-age=60\nSet-Cookie: sid=1", [get(0, "A", "Cookie: sid=1"), get(1, "B", "Cookie: sid=2")], { personal: true });
    expect(path(r[1])).toBe("browser:miss cdn:hit");
    expect(r[1].seen.madeFor).toBe("A");
    expect(r[1].alerts).toHaveLength(2);
    expect(r[0].alerts).toEqual([]);
  });
  test("RFC 9111 §4.3.1: a personal page checked only by Last-Modified can be confirmed for the wrong visitor", () => {
    const r = run("Cache-Control: no-cache\nLast-Modified: Mon, 05 Jan 2026 08:00:00 GMT", [get(0, "A"), get(1, "B")], { personal: true });
    expect(r[1].alerts).toHaveLength(1);
    const tagged = run(`Cache-Control: no-cache\n${E}`, [get(0, "A"), get(1, "B")], { personal: true });
    expect(tagged[1].alerts).toEqual([]);
  });
  test("purging the CDN does not reach the browser", () => {
    const r = run(`${E}Cache-Control: max-age=600`, [get(0), on(1, "change"), on(1, "purge"), get(2, "B"), get(3)]);
    expect(r.map((x) => x.seen.version)).toEqual([1, 2, 1]);
    expect(r[2].seen.outdated).toBe(true);
  });
  test("events are played in time order and keep their original index", () => {
    const r = run("Cache-Control: max-age=60", [get(30), get(0)], { cdn: false });
    expect(r.map((x) => [x.index, path(x)])).toEqual([[1, "browser:miss"], [0, "browser:hit"]]);
  });
});
