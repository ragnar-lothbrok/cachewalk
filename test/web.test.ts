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

describe("share links for the newer set-up", () => {
  const full = scenario("Cache-Control: max-age=60", [{ at: 0, kind: "request", visitor: "Asha", load: "normal", headers: "", location: "Mumbai" }, get(60, "Ben"), { at: 90, kind: "purge" }], {
    shield: true, compareWith: "Cache-Control: no-cache", asset: { response: 'ETag: "f"', naming: "hashed", keepOld: false },
  });
  const raw = (v: unknown) => "s=" + btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unpack = (fragment: string) => JSON.parse(atob(fragment.slice(2).replace(/-/g, "+").replace(/_/g, "/")));
  test("locations, the shield, the file and the other headers survive a round trip", () => {
    expect(decode("#" + encode(full))).toEqual(full);
    for (const part of [{ shield: true }, { compareWith: "" }, { asset: { response: "", naming: "fixed" as const, keepOld: true } }]) {
      const s = scenario("Cache-Control: max-age=60", [get(0)], part);
      expect(decode(encode(s)), JSON.stringify(part)).toEqual(s);
    }
    const located = scenario("", [{ at: 0, kind: "request", visitor: "A", load: "normal", headers: "", location: "Mumbai" }]);
    expect(decode(encode(located))).toEqual(located);
  });
  test("a scenario without them still gets the first link format, so old links stay valid", () => {
    expect(unpack(encode(scenario("Cache-Control: max-age=60", [get(0)])))[0]).toBe(1);
    expect(unpack(encode(scenario("Cache-Control: max-age=60", [get(0)], { shield: false })))[0]).toBe(1);
    expect(unpack(encode(full))[0]).toBe(2);
  });
  test("damaged links in the second format are refused", () => {
    const ok = [2, "", "00000", 0, [], 0, 0];
    expect(decode(raw(ok))).toBeDefined();
    const bad = [
      [2, "", "0000", 0, [], 0, 0], [2, "", "00000", 0, []], [2, "", "00000", 0, [], 0, 0, 0], [3, "", "00000", 0, [], 0, 0], [1, "", "00000", 0, []],
      [2, "", "00000", 0, [], "app.js", 0], [2, "", "00000", 0, [], ["", 2, 0], 0], [2, "", "00000", 0, [], [1, 0, 0], 0], [2, "", "00000", 0, [], ["", 0], 0],
      [2, "", "00000", 0, [], 0, 7], [2, "", "00000", 0, [], 0, null], [2, "", "00000", 0, [[0, "A", "normal", "", 5]], 0, 0], [2, "", "00000", 0, [[0, "A", "normal", "", ""]], 0, 0],
      [1, "", "0000", 0, [[0, "A", "normal", "", "Mumbai"]]],
    ];
    for (const value of bad) expect(decode(raw(value)), JSON.stringify(value)).toBeUndefined();
  });
  test("a long location name is cut like a visitor name", () => {
    const s = decode(raw([2, "", "00000", 0, [[0, "A", "normal", "", "x".repeat(60)]], 0, 0]))!;
    expect(s.events[0]).toMatchObject({ location: "x".repeat(40) });
  });
  test("private values in the file's headers and the other headers are found and removed", () => {
    const s = scenario("Cache-Control: max-age=60", [get(0)], { compareWith: "Set-Cookie: sid=one", asset: { response: "X-Api-Key: k1\nETag: \"f\"", naming: "fixed", keepOld: true } });
    expect(findSecrets(s)).toEqual(["set-cookie", "x-api-key"]);
    const clean = redact(s);
    expect(JSON.stringify(clean)).not.toMatch(/sid=one|k1/);
    expect(findSecrets(clean)).toEqual([]);
    expect(clean.asset).toMatchObject({ naming: "fixed", keepOld: true });
    expect(redact(scenario("A: b", []))).toEqual(scenario("A: b", []));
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
  test("the fixed file name breaks the release for both visitors", () => expect(play("Release with a file that keeps")[1].asset?.fits).toBe("mismatch"));
  test("a new file name each time never breaks", () => expect(play("Release with a new file name").map((r) => r.asset?.fits)).toEqual(["match", "match", "match", "match"]));
  test("removing old files breaks Asha's old page", () => expect(play("Old files removed").map((r) => r.asset?.fits)).toEqual(["match", "match", "missing", "match"]));
  test("Frankfurt gets the change eight minutes after Mumbai", () => expect(play("Two CDN locations").map((r) => [r.location, r.seen.version])).toEqual([["Mumbai", 1], ["Frankfurt", 1], ["Mumbai", 2], ["Frankfurt", 1], ["Frankfurt", 2]]));
  test("with a shield the origin is asked once for both locations", () => expect(play("CDN with a shield").map((r) => r.origin.length)).toEqual([1, 0, 0, 1]));
  test("no example raises a problem its text does not announce", () => {
    for (const p of PRESETS) {
      const leaks = simulate(p.scenario).some((r) => r.kind === "request" && r.alerts.length > 0);
      expect(leaks, p.name).toBe(p.name === "Logged-in page in a shared cache (mistake)");
    }
  });
});
