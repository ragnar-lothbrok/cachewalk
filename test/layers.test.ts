/** CDN locations and a second CDN layer (shield). */
import { describe, expect, test } from "vitest";
import { type TimelineEvent, simulate } from "../src/engine/index.ts";
import { get, on, paths, run, scenario } from "./helpers.ts";

const at = (location: string, time: number, visitor: string): TimelineEvent => ({ at: time, kind: "request", visitor, load: "normal", headers: "", location });
const CDN_10_MIN = 'Cache-Control: no-cache\nCDN-Cache-Control: max-age=600\nETag: "a"';

describe("CDN locations", () => {
  test("each location has a cache of its own, so a copy in one does not help the other", () => {
    const r = run("Cache-Control: max-age=600", [at("Mumbai", 0, "A"), at("Frankfurt", 60, "B"), at("Mumbai", 120, "C")]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:miss cdn:miss", "browser:miss cdn:hit"]);
    expect(r.map((x) => x.origin.length)).toEqual([1, 1, 0]);
  });
  test("steps and results name the location that answered", () => {
    const [r] = run("Cache-Control: max-age=600", [at(" Mumbai ", 0, "A")]);
    expect(r.location).toBe("Mumbai");
    expect(r.steps.map((s) => s.location)).toEqual([undefined, "Mumbai"]);
  });
  test("requests without a location share one cache, as before", () => {
    const r = run("Cache-Control: max-age=600", [get(0, "A"), get(60, "B")]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:miss cdn:hit"]);
    expect(r[0].location).toBeUndefined();
    expect(r[1].steps[1].location).toBeUndefined();
  });
  test("a change reaches each location when its own copy runs out (RFC 9111 §4.2, RFC 9213 §2.2)", () => {
    const r = run(CDN_10_MIN, [at("Mumbai", 0, "A"), at("Frankfurt", 480, "B"), on(540, "change"), at("Mumbai", 660, "A"), at("Frankfurt", 660, "B"), at("Frankfurt", 1140, "B")]);
    expect(r.map((x) => x.seen.version)).toEqual([1, 1, 2, 1, 2]);
    expect(r.map((x) => x.seen.outdated)).toEqual([false, false, false, true, false]);
  });
  test("a purge empties every location", () => {
    const r = run("Cache-Control: max-age=600", [at("Mumbai", 0, "A"), at("Frankfurt", 0, "B"), on(60, "purge"), at("Mumbai", 120, "C"), at("Frankfurt", 120, "D")]);
    expect(paths(r).slice(2)).toEqual(["browser:miss cdn:miss", "browser:miss cdn:miss"]);
  });
  test("a visitor who moves keeps their browser copy and reaches the new location", () => {
    const r = run(CDN_10_MIN, [at("Mumbai", 0, "A"), at("Frankfurt", 60, "A")]);
    expect(paths(r)).toEqual(["browser:miss cdn:miss", "browser:revalidated cdn:miss"]);
    expect(r[1].steps[1].location).toBe("Frankfurt");
  });
  test("locations mean nothing without a CDN", () => {
    const [r] = run("Cache-Control: max-age=600", [at("Mumbai", 0, "A")], { cdn: false });
    expect(r.location).toBeUndefined();
    expect(paths([r])).toEqual(["browser:miss"]);
  });
});

describe("shield", () => {
  const shield = { shield: true };
  test("the shield answers a location that has no copy, so the origin is asked once", () => {
    const r = run("Cache-Control: max-age=600", [at("Mumbai", 0, "A"), at("Frankfurt", 60, "B")], shield);
    expect(paths(r)).toEqual(["browser:miss cdn:miss shield:miss", "browser:miss cdn:miss shield:hit"]);
    expect(r.map((x) => x.origin.length)).toEqual([1, 0]);
  });
  test("a copy from the shield arrives with its Age, so it does not live longer downstream (RFC 9111 §4.2.3)", () => {
    const r = run("Cache-Control: max-age=600", [at("Mumbai", 0, "A"), at("Frankfurt", 240, "B"), at("Frankfurt", 540, "C"), at("Frankfurt", 660, "D")], shield);
    expect(r[1].seen.age).toBe(240);
    expect(r[2].steps[1]).toMatchObject({ cache: "cdn", outcome: "hit", age: 540, lifetime: 600 });
    // At 11 minutes every layer is past the 10 minutes that started at the origin.
    expect(paths([r[3]])).toEqual(["browser:miss cdn:miss shield:miss"]);
  });
  test("the shield is a shared cache: it does not keep private responses (RFC 9111 §5.2.2.7)", () => {
    const r = run("Cache-Control: private, max-age=600", [get(0, "A"), get(60, "B")], shield);
    expect(paths(r)).toEqual(["browser:miss cdn:bypass shield:bypass", "browser:miss cdn:bypass shield:bypass"]);
  });
  test("the shield follows CDN-Cache-Control like the other CDN layer (RFC 9213 §2.2)", () => {
    const r = run("Cache-Control: no-store\nCDN-Cache-Control: max-age=600", [at("Mumbai", 0, "A"), at("Frankfurt", 60, "B")], shield);
    expect(paths(r)).toEqual(["browser:bypass cdn:miss shield:miss", "browser:bypass cdn:miss shield:hit"]);
  });
  test("a purge empties the shield as well", () => {
    const r = run("Cache-Control: max-age=600", [get(0, "A"), on(60, "purge"), get(120, "B")], shield);
    expect(paths(r)[1]).toBe("browser:miss cdn:miss shield:miss");
  });
  test("when nothing answers, the shield reports 504 and stale-if-error still works above it (RFC 5861 §4)", () => {
    const r = run("Cache-Control: max-age=60, stale-if-error=600", [get(0, "A"), on(30, "down"), get(120, "B"), get(1200, "C")], shield);
    expect(r[1].seen).toMatchObject({ status: 200, version: 1 });
    expect(r[2].seen.status).toBe(504);
  });
  test("without a CDN the shield setting does nothing", () => {
    const r = simulate(scenario("Cache-Control: max-age=600", [get(0, "A")], { cdn: false, shield: true }));
    expect(r[0].kind === "request" && r[0].steps.map((s) => s.cache)).toEqual(["browser"]);
  });
});
