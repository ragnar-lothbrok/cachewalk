/** Keeps the docs pages and the README in step with the code. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { USAGE, main } from "../src/cli/main.ts";
import * as engine from "../src/engine/index.ts";
import { PRESETS } from "../src/web/presets.ts";
import { decode } from "../src/web/share.ts";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const pages = readdirSync(new URL("docs/", root)).filter((f) => f.endsWith(".html"));
const reference = read("docs/engine.html");
const inCode = (text: string) => new Set([...text.matchAll(/<code>([\w-]+)<\/code>/g)].map((m) => m[1]));

test("the engine reference lists every warning that lint can raise, and no others", () => {
  const raised = new Set([...read("src/engine/lint.ts").matchAll(/add\([^,]+, "([a-z-]+)",/g)].map((m) => m[1]));
  expect([...raised].filter((id) => id.startsWith("asset-"))).toHaveLength(3);
  const documented = new Set([...reference.matchAll(/<tr id="warn-([a-z-]+)"><td><code>\1<\/code>/g)].map((m) => m[1]));
  expect(raised.size).toBeGreaterThan(15);
  expect([...documented].sort()).toEqual([...raised].sort());
});

test("the engine reference names every scenario field, event kind, load and outcome", () => {
  const scenario = { ...PRESETS[0].scenario, shield: true, compareWith: "", asset: { response: "", naming: "fixed", keepOld: true }, fits: "", location: "", name: "", hashed: "", match: "", mismatch: "", missing: "" };
  const named = inCode(reference);
  expect(engine.readScenario({ response: "", shield: true, compareWith: "", asset: { response: "" } })).toHaveProperty("asset.keepOld");
  for (const field of Object.keys(engine.totals([]))) expect(named, field).toContain(field);
  for (const field of Object.keys(engine.sideOf(engine.simulate(PRESETS[5].scenario)[1] as never))) expect(named, field).toContain(field);
  const kinds = [...read("src/engine/simulate.ts").matchAll(/kind: ((?:"\w+"(?: \| )?)+)/g)].flatMap((m) => m[1].match(/\w+/g)!);
  const types = read("src/engine/cache.ts");
  const loads = /type LoadMode = (.*);/.exec(types)![1].match(/\w+/g)!;
  const outcomes = /type Outcome = (.*);/.exec(types)![1].match(/\w+/g)!;
  expect(kinds).toContain("purge");
  expect(outcomes).toHaveLength(6);
  for (const name of [...Object.keys(scenario), ...Object.keys(scenario.asset), ...Object.keys(scenario.events[0]), ...kinds, ...loads, ...outcomes, "shield"]) {
    expect(named, name).toContain(name);
  }
});

test("every function the engine reference names is exported by the engine", () => {
  const table = reference.slice(reference.indexOf('id="other"'));
  const names = ["simulate", "lint", "lintAsset", "compare", "report", "readScenario", ...[...table.matchAll(/<tr><td>(.*?)<\/td>/g)].flatMap((m) => [...inCode(m[1])])];
  expect(names.length).toBeGreaterThan(8);
  for (const name of names) expect(engine, name).toHaveProperty(name);
});

test("the share link in the engine reference opens as the scenario it describes", () => {
  const fragment = /<code id="share-example">(#s=[\w-]+)<\/code>/.exec(reference)![1];
  expect(decode(fragment)).toEqual({
    response: "Cache-Control: max-age=60",
    personal: false,
    cdn: true,
    cdnObeysRequests: false,
    staleWhenDisconnected: false,
    start: 1767603600,
    events: [
      { at: 0, kind: "request", visitor: "Asha", load: "normal", headers: "" },
      { at: 90, kind: "request", visitor: "Asha", load: "reload", headers: "" },
    ],
  });
});

test("the second share link in the engine reference opens as the scenario it describes", () => {
  const fragment = /<code id="share-example-2">(#s=[\w-]+)<\/code>/.exec(reference)![1];
  const scenario = decode(fragment)!;
  expect(scenario).toMatchObject({ response: "Cache-Control: no-cache", shield: true, compareWith: "Cache-Control: max-age=60", asset: { response: "Cache-Control: max-age=86400", naming: "fixed", keepOld: true } });
  expect(scenario.events).toEqual([
    { at: 0, kind: "request", visitor: "Asha", load: "normal", headers: "", location: "Mumbai" },
    { at: 60, kind: "change" },
    { at: 120, kind: "request", visitor: "Asha", load: "normal", headers: "", location: "Mumbai" },
  ]);
  expect(reference).toContain("[2, response, flags, start, events, asset, compareWith]");
});

test("the defaults in the engine reference are the ones readScenario uses", () => {
  const filled = engine.readScenario({ response: "", events: [{ at: 0, kind: "request" }], asset: { response: "" } });
  expect(filled).toMatchObject({ personal: false, cdn: true, cdnObeysRequests: false, staleWhenDisconnected: false, start: 1767603600, asset: { naming: "fixed", keepOld: true } });
  expect(filled.events[0]).toMatchObject({ visitor: "Visitor", load: "normal", headers: "" });
  expect(reference).toContain("<td>1767603600, which is 5 January 2026 at 09:00 UTC");
  expect(new Date(engine.DEFAULT_START * 1000).toISOString()).toBe("2026-01-05T09:00:00.000Z");
  expect(reference).toContain(`at most ${engine.MAX_EVENTS} events`);
});

test("the command line page shows the real options, output and example files", () => {
  const page = read("docs/cli.html");
  const named = inCode(page);
  for (const option of USAGE.match(/--[a-z-]+/g)!) expect(named, option).toContain(option);
  for (const word of ["check", "run", "danger", "warning", "info", "never", "text", "json", "markdown", "failed", "totals", "warnings", "fileWarnings", "results"]) expect(named, word).toContain(word);
  const out: string[] = [];
  const io = { read: (path: string) => read(path), out: (t: string) => out.push(t), err: () => {} };
  expect(main(["check", "examples/headers.txt"], io)).toBe(0);
  const shown = /<code id="check-output">([\s\S]*?)<\/code>/.exec(page)![1];
  expect(shown).toBe(out.join("\n"));
  expect(main(["run", "examples/scenario.json"], io)).toBe(0);
  for (const [, path] of page.matchAll(/node bin\/cachewalk\.ts \w+ (examples\/[\w.]+)/g)) expect(existsSync(new URL(path, root)), path).toBe(true);
});

test("docs pages load nothing from outside and their local links exist", () => {
  expect(pages.sort()).toEqual(["cli.html", "engine.html", "index.html"]);
  for (const page of pages) {
    const html = read(`docs/${page}`);
    expect(html, page).not.toMatch(/<script|<iframe|@import|style=/i);
    for (const [, url] of html.matchAll(/<(?:link|img)[^>]+(?:href|src)="([^"]+)"/g)) expect(url, page).toMatch(/^\.\.?\//);
    for (const [, url] of html.matchAll(/(?:href|src)="(\.[^"#]*)/g)) {
      // "../" is the app, and "../icon.svg" comes from public/ when the site is built.
      const file = url === "../" ? "index.html" : url.startsWith("../") ? `public/${url.slice(3)}` : `docs/${url.slice(2)}`;
      expect(existsSync(new URL(file, root)), `${page} links to ${url}`).toBe(true);
    }
    for (const [, id] of html.matchAll(/href="(?:\.\/engine\.html)?#([\w-]+)"/g)) {
      if (page === "engine.html" || html.includes(`engine.html#${id}`)) expect(reference, id).toContain(`id="${id}"`);
    }
  }
});

test("links to files in the README and the contribution guide exist", () => {
  for (const doc of ["README.md", "CONTRIBUTING.md"]) {
    const links = [...read(doc).matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map((m) => m[1]);
    for (const link of links) expect(existsSync(new URL(link, root)), `${doc} links to ${link}`).toBe(true);
  }
  expect(read("README.md")).toContain("(CONTRIBUTING.md)");
});
