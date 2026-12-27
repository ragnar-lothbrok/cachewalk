/** Keeps the docs pages and the README in step with the code. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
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
  const documented = new Set([...reference.matchAll(/<tr id="warn-([a-z-]+)"><td><code>\1<\/code>/g)].map((m) => m[1]));
  expect(raised.size).toBeGreaterThan(15);
  expect([...documented].sort()).toEqual([...raised].sort());
});

test("the engine reference names every scenario field, event kind, load and outcome", () => {
  const scenario = PRESETS[0].scenario;
  const named = inCode(reference);
  const kinds = [...read("src/engine/simulate.ts").matchAll(/kind: ((?:"\w+"(?: \| )?)+)/g)].flatMap((m) => m[1].match(/\w+/g)!);
  const types = read("src/engine/cache.ts");
  const loads = /type LoadMode = (.*);/.exec(types)![1].match(/\w+/g)!;
  const outcomes = /type Outcome = (.*);/.exec(types)![1].match(/\w+/g)!;
  expect(kinds).toContain("purge");
  expect(outcomes).toHaveLength(6);
  for (const name of [...Object.keys(scenario), ...Object.keys(scenario.events[0]), ...kinds, ...loads, ...outcomes]) {
    expect(named, name).toContain(name);
  }
});

test("every function the engine reference names is exported by the engine", () => {
  const table = reference.slice(reference.indexOf('id="other"'));
  const names = ["simulate", "lint", ...[...table.matchAll(/<tr><td>(.*?)<\/td>/g)].flatMap((m) => [...inCode(m[1])])];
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

test("docs pages load nothing from outside and their local links exist", () => {
  expect(pages.sort()).toEqual(["engine.html", "index.html"]);
  for (const page of pages) {
    const html = read(`docs/${page}`);
    expect(html, page).not.toMatch(/<script|<iframe|@import|style=/i);
    for (const [, url] of html.matchAll(/<(?:link|img)[^>]+(?:href|src)="([^"]+)"/g)) expect(url, page).toMatch(/^\.\.?\//);
    for (const [, url] of html.matchAll(/(?:href|src)="(\.[^"#]*)/g)) {
      // "../" is the app, and "../icon.svg" comes from public/ when the site is built.
      const file = url === "../" ? "index.html" : url.startsWith("../") ? `public/${url.slice(3)}` : `docs/${url.slice(2)}`;
      expect(existsSync(new URL(file, root)), `${page} links to ${url}`).toBe(true);
    }
    for (const [, id] of html.matchAll(/href="\.\/engine\.html#([\w-]+)"/g)) expect(reference, id).toContain(`id="${id}"`);
  }
});

test("links to files in the README and the contribution guide exist", () => {
  for (const doc of ["README.md", "CONTRIBUTING.md"]) {
    const links = [...read(doc).matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map((m) => m[1]);
    for (const link of links) expect(existsSync(new URL(link, root)), `${doc} links to ${link}`).toBe(true);
  }
  expect(read("README.md")).toContain("(CONTRIBUTING.md)");
});
