/**
 * Compares the engine with http-cache-semantics (BSD-2-Clause) over a grid of responses.
 * Each known disagreement is listed with the reason. The test fails if a new one appears,
 * and also if a listed one stops happening.
 */
import CachePolicy from "http-cache-semantics";
import { expect, test } from "vitest";
import { type CacheKind, type HeaderList, currentAge, freshness, mayStore, policyFor, seconds, staleForbidden } from "../src/engine/index.ts";
import { START } from "./helpers.ts";

const CACHE_CONTROL = [
  "", "max-age=100", "s-maxage=50", "max-age=100, s-maxage=50", "no-cache", "no-cache, max-age=100", "no-store, max-age=100",
  "private", "private, max-age=100", "public", "public, max-age=100", "must-revalidate", "must-revalidate, max-age=100",
  "proxy-revalidate, max-age=100", "immutable", "max-age=100, immutable", "max-age=x", "max-age=100, stale-while-revalidate=50",
  "s-maxage=100, stale-while-revalidate=50", "must-revalidate, max-age=100, stale-while-revalidate=50",
];
const OTHER: Record<string, string>[] = [
  {}, { expires: "Mon, 05 Jan 2026 09:01:20 GMT" }, { expires: "0" }, { "last-modified": "Mon, 05 Jan 2026 08:00:00 GMT" },
  { "set-cookie": "a=1" }, { vary: "*" }, { age: "30" },
];
const AGES = [0, 49, 50, 79, 80, 100, 120, 149, 150, 151, 359, 360];

const EXPLAINED = {
  "status 500": "The library never stores a 500. RFC 9111 §3 allows it when the response carries explicit caching headers.",
  "private as opt-in": "RFC 9111 §3 lets a private cache store any final status marked private. The library does not count private as permission.",
  "set-cookie": "The library gives a shared cache a zero lifetime when Set-Cookie is present without public or immutable. RFC 9111 §7.3 says Set-Cookie does not inhibit caching.",
  "proxy-revalidate": "The library treats proxy-revalidate in a shared cache as a zero lifetime. RFC 9111 §5.2.2.8 only applies once the response is stale.",
  "immutable alone": "The library gives immutable without a lifetime 24 hours by default. RFC 8246 §2 only covers the lifetime that other headers give.",
  "stale serving forbidden": "The library allows stale-while-revalidate next to must-revalidate and s-maxage. RFC 9111 §4.2.4 forbids it.",
  "last second of the window": "RFC 5861 §3 allows stale responses up to the given number of seconds. The library stops just before that.",
} as const;

test("RFC 9111 §3, §4.2 and RFC 5861 §3 agree with http-cache-semantics, apart from explained differences", () => {
  const found = new Set<string>();
  const unexplained: string[] = [];
  let compared = 0;

  for (const status of [200, 302, 404, 410, 414, 500, 501])
    for (const cc of CACHE_CONTROL)
      for (const other of OTHER)
        for (const auth of [false, true])
          for (const kind of ["private", "shared"] as CacheKind[]) {
            const headers: Record<string, string> = { date: "Mon, 05 Jan 2026 09:00:00 GMT", ...other, ...(cc && { "cache-control": cc }) };
            const request: Record<string, string> = auth ? { authorization: "demo" } : {};
            let clock = START;
            class Library extends CachePolicy {
              // Present in the library but missing from its type definitions.
              declare useStaleWhileRevalidate: () => boolean;
              now() {
                return clock * 1000;
              }
            }
            const lib = new Library({ method: "GET", url: "/", headers: request }, { status, headers }, { shared: kind === "shared" });
            const list = Object.entries(headers) as HeaderList;
            const { directives } = policyFor(kind, list);
            const shared = kind === "shared";

            const check = (what: string, mine: unknown, theirs: unknown, reasons: Partial<Record<keyof typeof EXPLAINED, boolean>>) => {
              compared++;
              if (mine === theirs) return;
              const reason = Object.entries(reasons).find(([, applies]) => applies)?.[0];
              if (reason) found.add(reason);
              else unexplained.push(`${what} at ${clock - START}s: ${status} [${cc}] ${JSON.stringify(other)} auth=${auth} ${kind}: ${mine} vs ${theirs}`);
            };

            const mine = mayStore(kind, Object.entries(request), { status, headers: list }).store;
            const theirs = lib.storable();
            check("store", mine, theirs, { "status 500": status === 500, "private as opt-in": !shared && directives.has("private") });
            if (!mine || !theirs) continue;

            // The library folds no-cache and Vary: * into the lifetime. The engine handles them when a copy is looked up.
            const never = directives.has("no-cache") || other.vary === "*";
            const lifetime = never ? 0 : freshness(kind, { status, headers: list }, START).seconds;
            const zeroed = {
              "set-cookie": shared && "set-cookie" in other,
              "proxy-revalidate": shared && directives.has("proxy-revalidate"),
              "immutable alone": directives.has("immutable") && !directives.has("max-age"),
            };
            for (const seconds_ of AGES) {
              clock = START + seconds_;
              const age = currentAge({ ageValue: Number(other.age ?? 0), dateValue: START, requestTime: START, responseTime: START, now: clock });
              check("age", age, lib.age(), {});
              check("fresh", lifetime > age, !lib.stale(), zeroed);
              const window = seconds(directives, "stale-while-revalidate") ?? 0;
              if (never || !window || lifetime > age) continue;
              const forbidden = staleForbidden(kind, directives) !== undefined;
              check("stale-while-revalidate", !forbidden && age - lifetime <= window, lib.useStaleWhileRevalidate(), {
                "stale serving forbidden": forbidden,
                "set-cookie": zeroed["set-cookie"],
                "last second of the window": age - lifetime === window,
              });
            }
          }

  expect(unexplained).toEqual([]);
  expect([...found].sort()).toEqual(Object.keys(EXPLAINED).sort());
  expect(compared).toBeGreaterThan(50_000);
});
