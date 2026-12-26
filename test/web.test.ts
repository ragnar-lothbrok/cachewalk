import { describe, expect, test } from "vitest";
import { simulate } from "../src/engine/index.ts";
import { PRESETS } from "../src/web/presets.ts";
import { decode, encode, findSecrets, redact } from "../src/web/share.ts";
import { get, scenario } from "./helpers.ts";

describe("share links", () => {
  test("every preset survives a round trip", () => {
    for (const p of PRESETS) expect(decode("#" + encode(p.scenario)), p.name).toEqual(p.scenario);
  });
  test("text outside ASCII survives", () => {
    const s = scenario("X-Note: नमस्ते ✓", [get(0, "José")]);
    expect(decode(encode(s))).toEqual(s);
  });
  test("damaged or hostile links are refused", () => {
    const raw = (v: unknown) => "s=" + btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    for (const bad of ["", "#", "#s=", "#s=%%%", "#s=abcd", raw(null), raw([1]), raw([2, "", "0000", 0, []]), raw([1, "", "0000", 0, [[-1, "purge"]]]),
      raw([1, "", "0000", 0, [[0, "explode"]]]), raw([1, "", "0000", 0, [[0, "A", "warp", ""]]]), raw([1, "", "0000", null, []]), raw([1, "", "0000", 0, Array(101).fill([0, "purge"])])]) {
      expect(decode(bad), bad).toBeUndefined();
    }
  });
});

describe("private values", () => {
  const s = scenario("Cache-Control: max-age=60\nVary: Cookie\nSet-Cookie: sid=one\nLocation: https://example.com/?token=abcdef", [
    get(0, "A", "Cookie: sid=one"), get(1, "B", "Cookie: sid=two\nX-Api-Key: k1"), get(2, "C", "Cookie: sid=one"), get(3, "D", "X-Custom: Bearer abcdefgh"),
  ]);
  test("are found by header name and by shape", () => {
    expect(findSecrets(s)).toEqual(["cookie", "location", "set-cookie", "x-api-key", "x-custom"]);
    expect(findSecrets(scenario("Cache-Control: max-age=60\nETag: \"abc\"", [get(0, "A", "Accept-Language: en")]))).toEqual([]);
  });
  test("are gone after redaction, and the timeline plays out the same", () => {
    const clean = redact(s);
    expect(JSON.stringify(clean)).not.toMatch(/one|two|k1|abcdef/);
    expect(findSecrets(clean)).toEqual([]);
    const shape = (x: typeof s) => simulate(x).map((r) => (r.kind === "request" ? r.steps.map((t) => [t.cache, t.outcome]) : r.kind));
    expect(shape(clean)).toEqual(shape(s));
  });
});

describe("presets tell the story their text promises", () => {
  const play = (name: string) => simulate(PRESETS.find((p) => p.name.startsWith(name))!.scenario).filter((r) => r.kind === "request");
  test("the shared logged-in page leaks to Ben", () => expect(play("Logged-in page in a shared")[1].alerts).toHaveLength(2));
  test("the safe logged-in page never leaks", () => expect(play("Logged-in page").flatMap((r) => r.alerts)).toEqual([]));
  test("the long HTML page leaves Asha on the old version after a purge", () => expect(play("HTML with a long")[3].seen.outdated).toBe(true));
  test("the API answers during the outage", () => expect(play("API")[4].seen.status).toBe(200));
  test("the unmarked page is reused for two days", () => expect(play("No caching")[1].steps[0].lifetime).toBe(172800));
});
