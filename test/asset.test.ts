/** A page together with the file it loads, across releases. */
import { describe, expect, test } from "vitest";
import { type Asset, lintAsset } from "../src/engine/index.ts";
import { get, on, paths, run, scenario } from "./helpers.ts";

const PAGE = 'Cache-Control: no-cache\nETag: "p"';
const fixed = (response: string): { asset: Asset } => ({ asset: { response, naming: "fixed", keepOld: true } });
const hashed = (response: string, keepOld = true): { asset: Asset } => ({ asset: { response, naming: "hashed", keepOld } });
const fits = (r: ReturnType<typeof run>) => r.map((x) => x.asset?.fits);
const ids = (extra: { asset: Asset }) => lintAsset(scenario(PAGE, [], extra)).map((w) => w.id);

describe("a file that keeps its name", () => {
  test("without a file nothing changes in the result", () => {
    const [r] = run(PAGE, [get(0)]);
    expect(r.asset).toBeUndefined();
    expect(lintAsset(scenario(PAGE, []))).toEqual([]);
  });
  test("the browser serves the old file to the new page while the file is fresh (RFC 9111 §4.2)", () => {
    const r = run(PAGE, [get(0), on(60, "change"), get(120), get(86_500)], fixed('Cache-Control: max-age=86400\nETag: "f"'));
    expect(r.map((x) => x.seen.version)).toEqual([1, 2, 2]);
    expect(r.map((x) => x.asset?.seen.version)).toEqual([1, 1, 2]);
    expect(fits(r)).toEqual(["match", "mismatch", "match"]);
    expect(r[1].asset).toMatchObject({ name: "app.js", origin: [] });
    expect(paths([{ ...r[1], steps: r[1].asset!.steps }])).toEqual(["browser:hit"]);
  });
  test("a new visitor gets the old file from the CDN", () => {
    const r = run(PAGE, [get(0, "A"), on(60, "change"), get(120, "B")], fixed("Cache-Control: max-age=86400"));
    expect(r[1].seen.version).toBe(2);
    expect(r[1].asset).toMatchObject({ fits: "mismatch", seen: { status: 200, version: 1, age: 120 } });
  });
  test("a hard reload skips the browser copy of the file too, but not the copy in the CDN (RFC 9111 §5.2.1)", () => {
    const file = fixed("Cache-Control: max-age=86400");
    const events = [get(0), on(60, "change"), get(120, "A", "", "hard")];
    expect(fits(run(PAGE, events, { ...file, cdn: false }))).toEqual(["match", "match"]);
    expect(fits(run(PAGE, events, file))).toEqual(["match", "mismatch"]);
    expect(fits(run(PAGE, events, { ...file, cdnObeysRequests: true }))).toEqual(["match", "match"]);
  });
  test("a plain reload checks the page but loads the file normally", () => {
    const r = run(PAGE, [get(0), on(60, "change"), get(120, "A", "", "reload")], fixed("Cache-Control: max-age=86400"));
    expect(r[1].asset!.steps.map((s) => s.outcome)).toEqual(["hit"]);
    expect(fits(r)).toEqual(["match", "mismatch"]);
  });
  test("with no-cache the file is checked on each visit and always fits (RFC 9111 §5.2.2.4)", () => {
    const r = run(PAGE, [get(0), on(60, "change"), get(120)], fixed('Cache-Control: no-cache\nETag: "f"'));
    expect(fits(r)).toEqual(["match", "match"]);
  });
  test("a purge empties the CDN copy of the file as well", () => {
    const r = run(PAGE, [get(0, "A"), on(60, "change"), on(60, "purge"), get(120, "B")], fixed("Cache-Control: max-age=86400"));
    expect(fits(r)).toEqual(["match", "match"]);
  });
  test("the file is not loaded when the page did not arrive", () => {
    const r = run(PAGE, [on(0, "fail"), get(10)], fixed("Cache-Control: max-age=60"));
    expect(r[0].seen.status).toBe(503);
    expect(r[0].asset).toBeUndefined();
  });
  test("the file is never treated as personal: visitors share the CDN copy and no alert is raised", () => {
    const r = run("Cache-Control: private, no-cache", [get(0, "A"), get(60, "B")], { ...fixed('Cache-Control: max-age=600\nETag: "f"'), personal: true });
    expect(r[1].asset!.steps.map((s) => `${s.cache}:${s.outcome}`)).toEqual(["browser:miss", "cdn:hit"]);
    expect(r[1].alerts).toEqual([]);
  });
});

describe("a file with a new name on every release", () => {
  const YEAR = "Cache-Control: max-age=31536000, immutable";
  test("an old page asks for its own file and gets it, from a cache or from the origin", () => {
    const r = run("Cache-Control: max-age=600", [get(0, "A"), on(60, "change"), get(120, "A"), get(120, "B"), get(700, "A")], hashed(YEAR));
    expect(r.map((x) => [x.seen.version, x.asset?.name, x.asset?.fits])).toEqual([
      [1, "app.v1.js", "match"], [1, "app.v1.js", "match"], [1, "app.v1.js", "match"], [2, "app.v2.js", "match"],
    ]);
  });
  test("each file name has a cache entry of its own", () => {
    const r = run(PAGE, [get(0), on(60, "change"), get(120)], hashed(YEAR));
    expect(r[1].asset!.steps.map((s) => `${s.cache}:${s.outcome}`)).toEqual(["browser:miss", "cdn:miss"]);
    expect(r[1].asset!.origin).toEqual([{ status: 200, background: false }]);
  });
  test("when old files are removed, an old page that must fetch its file gets a 404", () => {
    const r = run("Cache-Control: max-age=600", [get(0), on(60, "change"), get(120), get(180)], hashed('ETag: "f"', false));
    expect(r[1].seen).toMatchObject({ version: 1, outdated: true });
    expect(r[1].asset).toMatchObject({ name: "app.v1.js", fits: "missing", seen: { status: 404 } });
    expect(r[1].asset!.steps.at(-1)).toMatchObject({ outcome: "error", stored: { kept: false } });
    // The 404 is not kept, so the next visit asks the origin again.
    expect(r[2].asset!.origin).toEqual([{ status: 404, background: false }]);
  });
  test("when old files are kept, the same timeline works", () => {
    const r = run("Cache-Control: max-age=600", [get(0), on(60, "change"), get(120)], hashed('ETag: "f"', true));
    expect(r[1].asset).toMatchObject({ fits: "match", seen: { status: 200, version: 1 } });
  });
  test("a long-lived file hides the removal for visitors who already have it", () => {
    const r = run("Cache-Control: max-age=600", [get(0), on(60, "change"), get(120)], hashed(YEAR, false));
    expect(fits(r)).toEqual(["match", "match"]);
    expect(r[1].asset!.origin).toEqual([]);
  });
  test("the file of the current release can always be fetched", () => {
    const r = run(PAGE, [get(0), on(60, "change"), get(120)], hashed('ETag: "f"', false));
    expect(r[1].asset).toMatchObject({ name: "app.v2.js", fits: "match" });
  });
  test("an origin failure makes the file missing, unless a copy may be used (RFC 5861 §4)", () => {
    const events = [get(0), on(10, "fail"), get(120)];
    expect(fits(run("Cache-Control: max-age=600", events, hashed("Cache-Control: max-age=60")))).toEqual(["match", "missing"]);
    expect(fits(run("Cache-Control: max-age=600", events, hashed("Cache-Control: max-age=60, stale-if-error=600")))).toEqual(["match", "match"]);
  });
});

describe("checks for the file", () => {
  test("a fixed name with a long lifetime is a warning", () => {
    expect(ids(fixed("Cache-Control: max-age=86400\nETag: \"f\""))).toContain("asset-fixed-long");
    expect(ids(fixed("Cache-Control: max-age=60\nETag: \"f\""))).not.toContain("asset-fixed-long");
    expect(ids(fixed("Cache-Control: no-cache, max-age=86400\nETag: \"f\""))).not.toContain("asset-fixed-long");
    expect(ids(hashed("Cache-Control: max-age=86400"))).not.toContain("asset-fixed-long");
  });
  test("removing old files is a warning only with a new name per release", () => {
    expect(ids(hashed("Cache-Control: max-age=31536000", false))).toContain("asset-old-removed");
    expect(ids(hashed("Cache-Control: max-age=31536000", true))).not.toContain("asset-old-removed");
    expect(ids({ asset: { response: "Cache-Control: no-cache", naming: "fixed", keepOld: false } })).not.toContain("asset-old-removed");
  });
  test("a short lifetime on a file with a new name per release is a note", () => {
    expect(ids(hashed('ETag: "f"'))).toContain("asset-hashed-short");
    expect(ids(hashed("Cache-Control: no-store"))).toContain("asset-hashed-short");
    expect(ids(hashed("Cache-Control: max-age=31536000, immutable"))).not.toContain("asset-hashed-short");
  });
  test("the usual header checks run on the file, without the personal-page ones", () => {
    const list = lintAsset(scenario("Cache-Control: private", [], { personal: true, asset: { response: "Cache-Control: max-age=60\nSet-Cookie: a=b", naming: "fixed", keepOld: true } }));
    expect(list.map((w) => w.id)).toContain("set-cookie");
    expect(list.map((w) => w.id)).not.toContain("personal-shared");
    expect(list[0].severity).toBe("danger");
  });
});
