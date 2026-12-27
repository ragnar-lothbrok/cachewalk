import { type CacheName } from "./cache.ts";
import { type RequestResult, type Result, type Scenario, simulate } from "./simulate.ts";

/** Counts over a whole timeline. */
export interface Totals {
  requests: number;
  /** Page requests where the visitor waited for the origin. */
  waited: number;
  /** Page requests that showed an older version than the origin had. */
  outdated: number;
  /** Requests that got a page or a cookie meant for another visitor. */
  leaks: number;
  /** Requests where the file was missing or from another release than the page. */
  broken: number;
  /** Every request that reached the origin, for the page and the file, waited for or not. */
  originRequests: number;
}

export function totals(results: Result[]): Totals {
  const requests = results.filter((r): r is RequestResult => r.kind === "request");
  return {
    requests: requests.length,
    waited: requests.filter((r) => r.origin.some((o) => !o.background)).length,
    outdated: requests.filter((r) => r.seen.outdated).length,
    leaks: requests.filter((r) => r.alerts.length > 0).length,
    broken: requests.filter((r) => r.asset && r.asset.fits !== "match").length,
    originRequests: requests.reduce((n, r) => n + r.origin.length + (r.asset?.origin.length ?? 0), 0),
  };
}

/** One request, as it went with one of the two sets of headers. */
export interface Side {
  /** Where the page came from: the last cache that answered, or the origin. */
  answeredBy: CacheName | "origin";
  status: number;
  version?: number;
  outdated: boolean;
  leak: boolean;
  /** How the file fitted the page, when the scenario has a file. */
  file?: "match" | "mismatch" | "missing";
  /** The same in words, for example "CDN copy, version 1 (old)". */
  text: string;
}

export interface CompareRow {
  /** Position in scenario.events. */
  index: number;
  at: number;
  visitor: string;
  a: Side;
  b: Side;
  differs: boolean;
}

export interface Comparison {
  /** Results with scenario.response. */
  a: Result[];
  /** Results with the other headers. */
  b: Result[];
  rows: CompareRow[];
  totals: { a: Totals; b: Totals };
}

const PLACES = { browser: "Browser", cdn: "CDN", shield: "Shield", origin: "Origin" };

export function sideOf(r: RequestResult): Side {
  const direct = r.origin.filter((o) => !o.background).at(-1);
  const main = r.steps.filter((s) => !s.background);
  const last = main.at(-1);
  const answeredBy = direct || !last ? "origin" : last.cache;
  let from: string;
  if (direct) from = direct.status === 304 ? "Origin, unchanged (304)" : direct.status === 0 ? "Origin, no answer" : `Origin, ${direct.status}`;
  else from = `${PLACES[answeredBy]}${last?.outcome === "stale" ? " stale copy" : " copy"}`;
  const leak = r.alerts.length > 0;
  const saw = r.seen.version === undefined
    ? r.seen.status === 0 ? "connection error" : `error ${r.seen.status}`
    : `version ${r.seen.version}${r.seen.outdated ? " (old)" : ""}`;
  const file = r.asset?.fits;
  const text = [from, saw, leak && "another visitor's data", file === "missing" && "file missing", file === "mismatch" && `file from release ${r.asset?.seen.version}`]
    .filter(Boolean).join(", ");
  const side: Side = { answeredBy, status: r.seen.status, outdated: r.seen.outdated, leak, text };
  if (r.seen.version !== undefined) side.version = r.seen.version;
  if (file) side.file = file;
  return side;
}

/** Plays the same timeline with two sets of page headers and lines the requests up. */
export function compare(scenario: Scenario, other: string = scenario.compareWith ?? ""): Comparison {
  const a = simulate(scenario);
  const b = simulate({ ...scenario, response: other });
  const rows: CompareRow[] = [];
  a.forEach((ra, i) => {
    const rb = b[i];
    if (ra.kind !== "request" || rb?.kind !== "request") return;
    const sa = sideOf(ra);
    const sb = sideOf(rb);
    rows.push({ index: ra.index, at: ra.at, visitor: ra.visitor, a: sa, b: sb, differs: sa.text !== sb.text });
  });
  return { a, b, rows, totals: { a: totals(a), b: totals(b) } };
}
