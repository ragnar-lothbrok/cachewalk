/** Two sets of headers on one timeline, the totals, and the Markdown report. */
import { describe, expect, test } from "vitest";
import { compare, report, sideOf, simulate, totals } from "../src/engine/index.ts";
import { get, on, run, scenario } from "./helpers.ts";

const LONG = 'Cache-Control: max-age=86400\nETag: "a"';
const CHECKED = 'Cache-Control: no-cache\nETag: "a"';
const events = [get(0, "Asha"), on(60, "change"), get(120, "Asha"), get(180, "Ben")];

describe("compare", () => {
  const c = compare(scenario(LONG, events), CHECKED);
  test("lines up every request and marks the ones that go differently", () => {
    expect(c.rows.map((r) => [r.at, r.visitor, r.differs])).toEqual([[0, "Asha", false], [120, "Asha", true], [180, "Ben", true]]);
    expect(c.rows[1].a).toMatchObject({ answeredBy: "browser", version: 1, outdated: true, text: "Browser copy, version 1 (old)" });
    expect(c.rows[1].b).toMatchObject({ answeredBy: "origin", version: 2, outdated: false, text: "Origin, 200, version 2" });
    expect(c.rows[2].a.text).toBe("CDN copy, version 1 (old)");
  });
  test("each side is the plain simulation of its own headers", () => {
    expect(c.a).toEqual(simulate(scenario(LONG, events)));
    expect(c.b).toEqual(simulate(scenario(CHECKED, events)));
  });
  test("totals show the cost of each choice", () => {
    expect(c.totals.a).toEqual({ requests: 3, waited: 1, outdated: 2, leaks: 0, broken: 0, originRequests: 1 });
    expect(c.totals.b).toEqual({ requests: 3, waited: 3, outdated: 0, leaks: 0, broken: 0, originRequests: 3 });
  });
  test("the other headers default to compareWith, and equal headers never differ", () => {
    expect(compare(scenario(LONG, events, { compareWith: CHECKED })).rows).toEqual(c.rows);
    expect(compare(scenario(LONG, events, { compareWith: LONG })).rows.some((r) => r.differs)).toBe(false);
  });
  test("simulate ignores compareWith", () => {
    expect(simulate(scenario(LONG, events, { compareWith: CHECKED }))).toEqual(simulate(scenario(LONG, events)));
  });
  test("a leak and a missing file show up in the words for a side", () => {
    const leak = run("Cache-Control: max-age=300", [get(0, "A"), get(60, "B")], { personal: true });
    expect(sideOf(leak[1])).toMatchObject({ leak: true, text: "CDN copy, version 1, another visitor's data" });
    const gone = run("Cache-Control: max-age=600", [get(0), on(60, "change"), get(120)], { asset: { response: 'ETag: "f"', naming: "hashed", keepOld: false } });
    expect(sideOf(gone[1])).toMatchObject({ file: "missing", text: "Browser copy, version 1 (old), file missing" });
    expect(totals(simulate(scenario("Cache-Control: max-age=600", [get(0), on(60, "change"), get(120)], { asset: { response: 'ETag: "f"', naming: "hashed", keepOld: false } })))).toMatchObject({ broken: 1, originRequests: 3 });
  });
  test("errors and background refreshes are worded and counted", () => {
    const down = run("Cache-Control: no-store", [on(0, "down"), get(10)], { cdn: false });
    expect(sideOf(down[0]).text).toBe("Origin, no answer, connection error");
    const swr = simulate(scenario("Cache-Control: max-age=60, stale-while-revalidate=600", [get(0), get(120)], { cdn: false }));
    expect(sideOf(swr[1] as never).text).toBe("Browser stale copy, version 1");
    expect(totals(swr)).toMatchObject({ waited: 1, originRequests: 2 });
  });
});

describe("report", () => {
  const text = report(scenario(LONG, events));
  test("holds the headers, the checks, the summary and one table row per timeline step", () => {
    expect(text).toContain("## Cache walk-through");
    expect(text).toContain('```http\nCache-Control: max-age=86400\nETag: "a"\n```');
    expect(text).toContain("3 requests, 1 waited for the origin, 2 saw an old version, 1 request reached the origin.");
    expect(text).toContain("| 1 min | The page changes on the origin (version 2) | | |");
    expect(text).toContain("| 2 min | Asha opens the page | Browser copy, version 1 (old) | Browser: Fresh:");
    expect(text).toContain("(RFC 9111 §5.2.2.1)");
    expect(text.split("\n").filter((l) => l.startsWith("| ")).length).toBe(2 + events.length);
    expect(text).not.toContain("Compared with");
    expect(text).not.toContain("File the page loads");
  });
  test("is the same every time for the same scenario", () => expect(report(scenario(LONG, events))).toBe(text));
  test("adds the comparison when there are other headers", () => {
    const both = report(scenario(LONG, events, { compareWith: CHECKED }));
    expect(both).toContain("### Compared with other headers");
    expect(both).toContain("| 2 min | Asha | Browser copy, version 1 (old) | Origin, 200, version 2 | differs |");
    expect(both).toContain("| 0 s | Asha | Origin, 200, version 1 | Origin, 200, version 1 | |");
  });
  test("adds the file, its checks, locations and the shield", () => {
    const s = scenario(CHECKED, [{ at: 0, kind: "request", visitor: "Asha", load: "normal", headers: "", location: "Mumbai" }, on(60, "change"), get(120, "Asha")], {
      shield: true, asset: { response: "Cache-Control: max-age=86400", naming: "fixed", keepOld: true },
    });
    const full = report(s);
    expect(full).toContain("- CDN in front of the origin: yes, with a second layer (shield)");
    expect(full).toContain("Naming: the same name on every release.");
    expect(full).toContain("**Warning:** The file keeps its name");
    expect(full).toContain("CDN (Mumbai): Nothing is stored yet.");
    expect(full).toContain("Shield: Nothing is stored yet.");
    expect(full).toContain("File app.js is from release 1, not 2");
    expect(full).toContain("1 got a file that did not fit the page");
  });
  test("pasted text cannot break the table or start Markdown of its own", () => {
    const hostile = report(scenario("Cache-Control: max-age=60\nX-Note: ```` four", [get(0, "A|B <img src=x> *bold* [l](u)\nnext")]));
    expect(hostile).toContain("`````http\n");
    expect(hostile).toContain("A\\|B \\<img src=x\\> \\*bold\\* \\[l\\](u) next opens the page");
    const row = hostile.split("\n").find((l) => l.includes("opens the page"))!;
    expect(row.replace(/\\\|/g, "").split("|").length).toBe(6);
  });
});
