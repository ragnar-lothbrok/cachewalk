import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("the README shows the worked example and its real output, run by plain Node", () => {
  const output = execFileSync(process.execPath, ["examples/timeline.ts"], { cwd: root, encoding: "utf8" });
  const readme = read("README.md");
  expect(readme).toContain("```ts\n" + read("examples/timeline.ts") + "```");
  expect(readme).toContain("```text\n" + output + "```");
});
