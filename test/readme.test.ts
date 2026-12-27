import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("the README shows the worked example and its real output, run by plain Node", () => {
  const output = execFileSync(process.execPath, ["examples/timeline.ts"], { cwd: root, encoding: "utf8" });
  const readme = read("README.md");
  expect(readme).toContain("```ts\n" + read("examples/timeline.ts") + "```");
  expect(readme).toContain("```text\n" + output + "```");
});

test("the README shows the real output of the command line check", () => {
  const output = execFileSync(process.execPath, ["bin/cachewalk.ts", "check", "examples/headers.txt"], { cwd: root, encoding: "utf8" });
  expect(read("README.md")).toContain("```sh\nnode bin/cachewalk.ts check examples/headers.txt\n```\n\n```text\n" + output + "```");
});

test("the README counts the warnings and the examples as the code has them", () => {
  const readme = read("README.md");
  const ids = new Set([...read("src/engine/lint.ts").matchAll(/add\([^,]+, "([a-z-]+)",/g)].map((m) => m[1]));
  expect(readme).toContain(`${ids.size} checks`);
  const examples = read("src/web/presets.ts").match(/^  preset\($/gm)!.length;
  expect(examples).toBe(14);
  expect(readme).toContain("**Fourteen examples.**");
  expect(readme).toContain("## Decisions made for the owner to confirm");
});

test("the README lists every test file", () => {
  const readme = read("README.md");
  for (const file of readdirSync(new URL("test/", root)).filter((f) => f.endsWith(".test.ts"))) expect(readme, file).toContain(`| \`test/${file}\` |`);
});
