#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { main } from "../src/cli/main.ts";

process.exitCode = main(process.argv.slice(2), {
  // File descriptor 0 is standard input.
  read: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
