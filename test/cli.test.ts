/** The command line and the scenario files it reads. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { USAGE, main } from "../src/cli/main.ts";
import { DEFAULT_START, readScenario, report, simulate } from "../src/engine/index.ts";

const file = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

function cli(args: string[], files: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(args, {
    read: (path) => {
      if (!(path in files)) throw new Error("missing");
      return files[path];
    },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const LONG_HTML = "Content-Type: text/html\nCache-Control: max-age=86400\nETag: \"a\"";
const LEAKY = "Cache-Control: max-age=300\nSet-Cookie: sid=demo";
const GOOD = 'Content-Type: text/html\nCache-Control: no-cache\nETag: "a"';

describe("check", () => {
  test("prints the findings and passes when none reaches the level", () => {
    const r = cli(["check", "h.txt"], { "h.txt": LONG_HTML });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Warning: HTML stays in browsers for 1 d");
    expect(r.out).toContain("0 problems, 1 warnings, 0 notes.");
    expect(r.err).toBe("");
  });
  test("fails with exit code 1 on a problem", () => {
    const r = cli(["check", "h.txt"], { "h.txt": LEAKY });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Problem: Set-Cookie on a response the CDN may store");
  });
  test("--fail-on moves the level, and never always passes", () => {
    const files = { "h.txt": LONG_HTML, "bad.txt": LEAKY, "good.txt": GOOD };
    expect(cli(["check", "h.txt", "--fail-on", "warning"], files).code).toBe(1);
    expect(cli(["check", "good.txt", "--fail-on", "warning"], files).code).toBe(0);
    expect(cli(["check", "good.txt", "--fail-on", "info"], files).code).toBe(1);
    expect(cli(["check", "bad.txt", "--fail-on", "never"], files).code).toBe(0);
  });
  test("--personal and --no-cdn change what is checked", () => {
    const files = { "h.txt": "Cache-Control: max-age=60" };
    expect(cli(["check", "h.txt"], files).code).toBe(0);
    const personal = cli(["check", "h.txt", "--personal"], files);
    expect(personal.code).toBe(1);
    expect(personal.out).toContain("Personal page may be shared between visitors");
    const swr = { "h.txt": "Cache-Control: s-maxage=60, stale-while-revalidate=30" };
    expect(cli(["check", "h.txt"], swr).out).toContain("stops the CDN serving stale copies");
    expect(cli(["check", "h.txt", "--no-cdn"], swr).out).not.toContain("stops the CDN serving stale copies");
  });
  test("--format json gives the same findings as data", () => {
    const r = cli(["check", "h.txt", "--format", "json"], { "h.txt": LEAKY });
    const data = JSON.parse(r.out);
    expect(data.failed).toBe(true);
    expect(data.warnings[0]).toEqual(expect.objectContaining({ id: "set-cookie", severity: "danger", rule: "RFC 9111 §7.3", url: expect.stringMatching(/^https:\/\/www\.rfc-editor\.org\//) }));
  });
  test("reads standard input when the file is -", () => {
    expect(cli(["check", "-"], { "-": GOOD }).out).toContain("no-cache still stores the response");
  });
  test("says so when there is nothing wrong", () => {
    expect(cli(["check", "h.txt"], { "h.txt": 'Cache-Control: no-store' })).toMatchObject({ code: 0, out: "No common mistakes found." });
  });
});

describe("run", () => {
  const scenario = { response: "Cache-Control: max-age=300", personal: true, events: [{ at: 0, kind: "request", visitor: "Asha" }, { at: 60, kind: "request", visitor: "Ben" }] };
  test("prints the Markdown report of the scenario", () => {
    const safe = { ...scenario, personal: false };
    const r = cli(["run", "s.json"], { "s.json": JSON.stringify(safe) });
    expect(r.code).toBe(0);
    expect(r.out + "\n").toBe(report(readScenario(safe)));
  });
  test("fails when a visitor gets another visitor's data, unless the level is never", () => {
    const files = { "s.json": JSON.stringify({ ...scenario, response: "Cache-Control: max-age=300\nVary: Cookie" }) };
    // Only a warning from the checks here, so it is the leak in the timeline that fails the run.
    expect(cli(["run", "s.json"], files).code).toBe(1);
    expect(cli(["run", "s.json", "--fail-on", "never"], files).code).toBe(0);
  });
  test("counts the checks for the file the page loads", () => {
    const withFile = { response: GOOD, asset: { response: "Cache-Control: max-age=86400", naming: "fixed" } };
    expect(cli(["run", "s.json"], { "s.json": JSON.stringify(withFile) }).code).toBe(0);
    expect(cli(["run", "s.json", "--fail-on", "warning"], { "s.json": JSON.stringify(withFile) }).code).toBe(1);
  });
  test("--format json holds totals, findings and every step", () => {
    const data = JSON.parse(cli(["run", "s.json", "--format", "json"], { "s.json": JSON.stringify(scenario) }).out);
    expect(data).toMatchObject({ failed: true, totals: { requests: 2, leaks: 1 }, fileWarnings: [] });
    expect(data.results).toEqual(JSON.parse(JSON.stringify(simulate(readScenario(scenario)))));
  });
});

describe("refusals", () => {
  const refused = (args: string[], files: Record<string, string> = {}) => {
    const r = cli(args, files);
    expect(r.code, args.join(" ")).toBe(2);
    expect(r.out, args.join(" ")).toBe("");
    expect(r.err).toContain("Usage:");
    return r.err.split("\n")[0];
  };
  test("bad commands and options end with exit code 2 and the usage text", () => {
    const files = { "h.txt": GOOD, "s.json": "{}" };
    expect(refused([])).toBe("No command given.");
    expect(refused(["lint", "h.txt"], files)).toBe("Unknown command: lint");
    expect(refused(["check"], files)).toBe("check needs exactly one file.");
    expect(refused(["check", "h.txt", "h.txt"], files)).toBe("check needs exactly one file.");
    expect(refused(["check", "h.txt", "--loud"], files)).toBe("Unknown option: --loud");
    expect(refused(["check", "h.txt", "--fail-on"], files)).toBe("--fail-on needs a value.");
    expect(refused(["check", "h.txt", "--fail-on", "sometimes"], files)).toMatch(/^--fail-on must be one of/);
    expect(refused(["check", "h.txt", "--format", "markdown"], files)).toBe("--format markdown is not available for check.");
    expect(refused(["run", "s.json", "--format", "text"], files)).toBe("--format text is not available for run.");
    expect(refused(["run", "s.json", "--personal"], files)).toMatch(/belong to check/);
  });
  test("input that cannot be used ends with exit code 2", () => {
    expect(refused(["check", "nope.txt"])).toBe("Could not read the file.");
    expect(refused(["check", "-"])).toBe("Could not read standard input.");
    expect(refused(["check", "h.txt"], { "h.txt": " \n" })).toBe("The file has no headers in it.");
    expect(refused(["run", "s.json"], { "s.json": "{not json" })).toBe("The scenario file is not valid JSON.");
    expect(refused(["run", "s.json"], { "s.json": "{}" })).toBe("response must be text.");
    expect(refused(["run", "s.json"], { "s.json": '{"response":"","evnts":[]}' })).toBe("Unknown field: evnts.");
  });
  test("--help prints the usage and passes", () => {
    expect(cli(["--help"])).toEqual({ code: 0, out: USAGE, err: "" });
    expect(cli(["check", "--help"]).code).toBe(0);
  });
});

describe("scenario files", () => {
  test("only response is needed, and the rest gets the documented defaults", () => {
    expect(readScenario({ response: "Cache-Control: no-store" })).toEqual({
      response: "Cache-Control: no-store", personal: false, cdn: true, cdnObeysRequests: false, staleWhenDisconnected: false, start: DEFAULT_START, events: [],
    });
    expect(readScenario({ response: "", events: [{ at: 5, kind: "request" }], asset: { response: "" } })).toMatchObject({
      events: [{ at: 5, kind: "request", visitor: "Visitor", load: "normal", headers: "" }], asset: { naming: "fixed", keepOld: true },
    });
  });
  test("every field is kept when it is given", () => {
    const full = {
      response: "A: b", personal: true, cdn: true, cdnObeysRequests: true, staleWhenDisconnected: true, start: 100, shield: true, compareWith: "C: d",
      asset: { response: "E: f", naming: "hashed" as const, keepOld: false },
      events: [{ at: 1, kind: "request" as const, visitor: "Asha", load: "hard" as const, headers: "G: h", location: "Mumbai" }, { at: 2, kind: "purge" as const }],
    };
    expect(readScenario(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });
  test("wrong values are refused with a message that names the field", () => {
    const bad: [unknown, RegExp][] = [
      [null, /must be an object/], [[], /must be an object/], [{ response: "", cdn: "yes" }, /^cdn must be true or false/],
      [{ response: "", start: -1 }, /^start must be a number/], [{ response: "", events: {} }, /^events must be a list/],
      [{ response: "", events: Array(101).fill({ at: 0, kind: "purge" }) }, /at most 100/], [{ response: "", events: [7] }, /^events\[0\] must be an object/],
      [{ response: "", events: [{ at: 0, kind: "explode" }] }, /^events\[0\]\.kind must be/], [{ response: "", events: [{ kind: "purge" }] }, /^events\[0\]\.at must be a number/],
      [{ response: "", events: [{ at: 0, kind: "request", load: "warp" }] }, /^events\[0\]\.load must be/], [{ response: "", events: [{ at: 0, kind: "request", visitor: 3 }] }, /^events\[0\]\.visitor must be text/],
      [{ response: "", asset: "app.js" }, /^asset must be an object/], [{ response: "", asset: { response: "", naming: "random" } }, /^asset\.naming must be/],
      [{ response: "", asset: {} }, /^asset\.response must be text/], [{ response: "", compareWith: 1 }, /^compareWith must be text/], [{ response: "x".repeat(50_001) }, /^response is too long/],
    ];
    for (const [value, message] of bad) expect(() => readScenario(value), String(message)).toThrow(message);
  });
});

describe("the real program", () => {
  const node = (args: string[], input?: string) => spawnSync(process.execPath, [file("bin/cachewalk.ts"), ...args], { encoding: "utf8", input, timeout: 20_000 });
  test("checks the example headers file and sets the exit code", () => {
    const pass = node(["check", file("examples/headers.txt")]);
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain("Warning: HTML stays in browsers for 1 d");
    expect(node(["check", file("examples/headers.txt"), "--fail-on", "warning"]).status).toBe(1);
  });
  test("plays the example scenario, also from standard input", () => {
    const text = readFileSync(file("examples/scenario.json"), "utf8");
    const fromFile = node(["run", file("examples/scenario.json")]);
    expect(fromFile.status).toBe(0);
    expect(fromFile.stdout).toBe(report(readScenario(JSON.parse(text))));
    expect(node(["run", "-"], text).stdout).toBe(fromFile.stdout);
  });
  test("writes mistakes to standard error with exit code 2", () => {
    const r = node(["check", file("examples/missing.txt")]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Could not read the file.");
  });
});
