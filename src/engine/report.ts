import { type CacheName } from "./cache.ts";
import { compare, sideOf, totals } from "./compare.ts";
import { formatDuration } from "./duration.ts";
import { type Warning, lint, lintAsset } from "./lint.ts";
import { type RequestResult, type Result, type Scenario, simulate } from "./simulate.ts";

const LOADS = { normal: "opens the page", reload: "reloads", hard: "hard reloads" };
const EVENTS = {
  change: "The page changes on the origin",
  fail: "The origin starts returning 503",
  down: "The origin stops answering",
  recover: "The origin works again",
  purge: "The CDN cache is purged",
};
const LEVELS = { danger: "Problem", warning: "Warning", info: "Note" };
const PLACES: Record<CacheName, string> = { browser: "Browser", cdn: "CDN", shield: "Shield" };

/** Keeps pasted text from being read as Markdown or breaking a table. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(/[\\`*_[\]<>|#~]/g, "\\$&");

/** A code block whose fence is longer than any run of backticks inside it. */
function block(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}http\n${text.trim()}\n${fence}`;
}

const yes = (v: boolean | undefined) => (v ? "yes" : "no");
const warningLines = (list: Warning[]) =>
  list.length ? list.map((w) => `- **${LEVELS[w.severity]}:** ${plain(w.title)}. ${plain(w.text)} (${w.rule.label})`) : ["No common mistakes found."];

function why(r: RequestResult): string {
  const main = r.steps.filter((s) => !s.background);
  const parts = main.map((s) => `${PLACES[s.cache]}${s.location ? ` (${plain(s.location)})` : ""}: ${plain(s.text)} (${s.rule.label})`);
  if (r.asset) {
    const file = r.asset.fits === "match" ? "fits the page" : r.asset.fits === "missing" ? `could not be loaded (${r.asset.seen.status || "no answer"})` : `is from release ${r.asset.seen.version}, not ${r.seen.version}`;
    parts.push(`File ${r.asset.name} ${file}`);
  }
  return parts.join("<br>");
}

function timeline(results: Result[]): string[] {
  const rows = ["| Time | What | Result | Why |", "| --- | --- | --- | --- |"];
  for (const r of results) {
    if (r.kind !== "request") {
      rows.push(`| ${formatDuration(r.at)} | ${EVENTS[r.kind]}${r.kind === "change" ? ` (version ${r.currentVersion})` : ""} | | |`);
    } else {
      rows.push(`| ${formatDuration(r.at)} | ${plain(r.visitor || "Someone")} ${LOADS[r.load]} | ${sideOf(r).text} | ${why(r)} |`);
    }
  }
  return rows;
}

function summary(results: Result[]): string {
  const t = totals(results);
  const parts = [`${t.requests} ${t.requests === 1 ? "request" : "requests"}`, `${t.waited} waited for the origin`, `${t.outdated} saw an old version`];
  if (t.leaks) parts.push(`${t.leaks} got another visitor's data`);
  if (t.broken) parts.push(`${t.broken} got a file that did not fit the page`);
  parts.push(`${t.originRequests} ${t.originRequests === 1 ? "request" : "requests"} reached the origin`);
  return `${parts.join(", ")}.`;
}

/** The whole result as Markdown, to paste into a ticket or a pull request. */
export function report(scenario: Scenario): string {
  const results = simulate(scenario);
  const out = ["## Cache walk-through", "", "### Response headers", "", block(scenario.response), ""];
  out.push(
    `- Page is different for each visitor: ${yes(scenario.personal)}`,
    `- CDN in front of the origin: ${yes(scenario.cdn)}${scenario.cdn && scenario.shield ? ", with a second layer (shield)" : ""}`,
    `- CDN obeys Cache-Control from browsers: ${yes(scenario.cdn && scenario.cdnObeysRequests)}`,
    `- Caches may serve stale copies when nothing answers: ${yes(scenario.staleWhenDisconnected)}`,
    "",
    "### Checks",
    "",
    ...warningLines(lint(scenario)),
    "",
  );
  if (scenario.asset) {
    const naming = scenario.asset.naming === "hashed" ? `a new name on every release, old files ${scenario.asset.keepOld ? "kept" : "removed"}` : "the same name on every release";
    out.push("### File the page loads", "", `Naming: ${naming}.`, "", block(scenario.asset.response), "", ...warningLines(lintAsset(scenario)), "");
  }
  out.push("### Timeline", "", summary(results), "", ...timeline(results), "");
  if (scenario.compareWith !== undefined) {
    const c = compare(scenario);
    out.push("### Compared with other headers", "", block(scenario.compareWith), "", ...warningLines(lint({ ...scenario, response: scenario.compareWith })), "", summary(c.b), "",
      "| Time | Who | Headers above | Other headers | |", "| --- | --- | --- | --- | --- |",
      ...c.rows.map((row) => `| ${formatDuration(row.at)} | ${plain(row.visitor || "Someone")} | ${row.a.text} | ${row.b.text} |${row.differs ? " differs" : ""} |`), "");
  }
  out.push("Simulated with cachewalk. It follows RFC 9111, 9110, 5861, 8246 and 9213; a real browser or CDN can behave differently.");
  return out.join("\n") + "\n";
}
