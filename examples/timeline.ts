import { type Scenario, formatDuration, lint, simulate } from "../src/engine/index.ts";

const MINUTE = 60;
const HOUR = 3600;

const visit = (at: number, visitor: string) =>
  ({ at, kind: "request", visitor, load: "normal", headers: "" }) as const;

const scenario: Scenario = {
  response: [
    "Content-Type: text/html",
    "Cache-Control: max-age=3600, stale-if-error=86400",
    'ETag: "home"',
  ].join("\n"),
  personal: false, // is the page different for each visitor?
  cdn: true, // is there a CDN in front of the origin?
  cdnObeysRequests: false, // does the CDN act on Cache-Control from browsers?
  staleWhenDisconnected: false, // may caches serve stale copies when nothing answers?
  start: 1767603600, // clock at time 0, used when the headers have no Date
  events: [
    visit(0, "Asha"),
    { at: 10 * MINUTE, kind: "change" }, // the page becomes version 2
    visit(20 * MINUTE, "Ben"),
    { at: 30 * MINUTE, kind: "purge" }, // the CDN drops its copies
    visit(40 * MINUTE, "Asha"),
    { at: 2 * HOUR, kind: "fail" }, // the origin answers 503
    visit(2 * HOUR + 10 * MINUTE, "Asha"),
    { at: 3 * HOUR, kind: "down" }, // the origin does not answer at all
    visit(3 * HOUR + 10 * MINUTE, "Chen"),
    { at: 4 * HOUR, kind: "recover" }, // the origin works again
    visit(4 * HOUR + 10 * MINUTE, "Asha"),
  ],
};

for (const w of lint(scenario)) console.log(`${w.severity}: ${w.title} (${w.rule.label})`);

for (const r of simulate(scenario)) {
  if (r.kind !== "request") {
    console.log(`\n${formatDuration(r.at)}: ${r.kind}`);
    continue;
  }
  const saw = r.seen.version ? `version ${r.seen.version}` : `error ${r.seen.status}`;
  console.log(`\n${formatDuration(r.at)}: ${r.visitor} saw ${saw}${r.seen.outdated ? " (out of date)" : ""}`);
  for (const s of r.steps) console.log(`  ${s.cache} ${s.outcome}: ${s.text} [${s.rule.label}]`);
}
