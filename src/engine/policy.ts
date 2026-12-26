import { type Directives, type HeaderList, get, has, parseCacheControl, parseDate, parseTargeted, seconds, splitList } from "./headers.ts";
import { type Rule, RULES } from "./rules.ts";

export type CacheKind = "private" | "shared";

export interface Reason {
  text: string;
  rule: Rule;
}

export interface Policy {
  /** The response field that this cache takes its instructions from. */
  field: "Cache-Control" | "CDN-Cache-Control";
  directives: Directives;
}

/**
 * RFC 9213 §2.2: a CDN uses a valid CDN-Cache-Control field and then ignores both
 * Cache-Control and Expires. A browser never looks at it.
 */
export function policyFor(kind: CacheKind, headers: HeaderList): Policy {
  const targeted = kind === "shared" ? parseTargeted(get(headers, "cdn-cache-control")) : undefined;
  return targeted
    ? { field: "CDN-Cache-Control", directives: targeted }
    : { field: "Cache-Control", directives: parseCacheControl(get(headers, "cache-control")) };
}

/** RFC 9110 §15.1 */
const HEURISTIC_STATUS = new Set([200, 203, 204, 206, 300, 301, 308, 404, 405, 410, 414, 501]);

export interface Freshness extends Reason {
  seconds: number;
  source: "s-maxage" | "max-age" | "expires" | "heuristic" | "none";
}

export interface ResponseHead {
  status: number;
  headers: HeaderList;
}

/** How long the response stays fresh, RFC 9111 §4.2.1. First match wins. */
export function freshness(
  kind: CacheKind,
  res: ResponseHead,
  receivedAt: number,
  heuristicFraction = 0.1,
): Freshness {
  const { field, directives } = policyFor(kind, res.headers);
  const from = field === "CDN-Cache-Control" ? " from CDN-Cache-Control" : "";
  for (const name of ["s-maxage", "max-age"] as const) {
    if (name === "s-maxage" && kind !== "shared") continue;
    const n = seconds(directives, name);
    if (n === undefined) continue;
    const rule = name === "s-maxage" ? RULES.sMaxage : RULES.maxAge;
    return Number.isNaN(n)
      ? { seconds: 0, source: name, rule: RULES.lifetime, text: `${name}${from} is not a whole number of seconds, so the response counts as already stale` }
      : { seconds: n, source: name, rule, text: `${name}=${n}${from}` };
  }
  const date = parseDate(get(res.headers, "date")) ?? receivedAt;
  if (field === "Cache-Control" && has(res.headers, "expires")) {
    const expires = parseDate(get(res.headers, "expires"));
    return expires === undefined
      ? { seconds: 0, source: "expires", rule: RULES.expires, text: "Expires is not a valid date, which means already expired" }
      : { seconds: Math.max(0, expires - date), source: "expires", rule: RULES.expires, text: "Expires minus Date" };
  }
  const allowed =
    HEURISTIC_STATUS.has(res.status) ||
    directives.has("public") ||
    (kind === "private" && directives.has("private"));
  const modified = parseDate(get(res.headers, "last-modified"));
  if (allowed && modified !== undefined && modified < date) {
    return {
      seconds: Math.floor((date - modified) * heuristicFraction),
      source: "heuristic",
      rule: RULES.heuristic,
      text: `no lifetime was sent, so the cache guesses ${Math.round(heuristicFraction * 100)}% of the time since Last-Modified`,
    };
  }
  return {
    seconds: 0,
    source: "none",
    rule: RULES.heuristic,
    text: "no lifetime was sent and there is no usable Last-Modified date to guess from",
  };
}

export interface StoreDecision extends Reason {
  store: boolean;
}

/** Whether a cache may keep the response to a GET request, RFC 9111 §3. */
export function mayStore(kind: CacheKind, requestHeaders: HeaderList, res: ResponseHead): StoreDecision {
  const { field, directives: d } = policyFor(kind, res.headers);
  const no = (text: string, rule: Rule): StoreDecision => ({ store: false, text, rule });
  const yes = (text: string, rule: Rule = RULES.store): StoreDecision => ({ store: true, text, rule });

  if (res.status < 200 || res.status === 206 || res.status === 304) {
    return no(`Status ${res.status} is not a complete response, and this simulator does not combine partial ones.`, RULES.store);
  }
  if (d.has("no-store")) return no(`${field} says no-store, so no cache may keep a copy.`, RULES.noStore);
  if (kind === "shared" && d.has("private")) {
    return no(`${field} says private, so a shared cache may not keep a copy.`, RULES.private);
  }
  const optIn = ["public", "s-maxage", "must-revalidate"].filter((n) => d.has(n));
  if (kind === "shared" && has(requestHeaders, "authorization") && !optIn.length) {
    return no(
      "The request had an Authorization header and the response has no public, s-maxage or must-revalidate, so a shared cache may not keep it.",
      RULES.authorization,
    );
  }
  if (d.has("public")) return yes("public marks the response as cacheable.", RULES.public);
  if (kind === "private" && d.has("private")) return yes("private lets the browser keep a copy.", RULES.private);
  if (kind === "shared" && d.has("s-maxage")) return yes("s-maxage lets a shared cache keep a copy.", RULES.sMaxage);
  if (d.has("max-age")) return yes("max-age makes the response storable.");
  if (field === "Cache-Control" && has(res.headers, "expires")) return yes("Expires makes the response storable.");
  if (HEURISTIC_STATUS.has(res.status)) {
    return yes(`Nothing forbids it, and status ${res.status} may be stored by default.`, RULES.statusCodes);
  }
  return no(`Status ${res.status} is only storable with explicit caching headers, and there are none.`, RULES.store);
}

export interface AgeInput {
  /** Value of the Age header, or 0. */
  ageValue: number;
  /** Value of the Date header. */
  dateValue: number;
  requestTime: number;
  responseTime: number;
  now: number;
}

/** RFC 9111 §4.2.3, using the conservative form of corrected_initial_age. */
export function currentAge({ ageValue, dateValue, requestTime, responseTime, now }: AgeInput): number {
  const apparentAge = Math.max(0, responseTime - dateValue);
  const correctedAgeValue = ageValue + (responseTime - requestTime);
  return Math.max(apparentAge, correctedAgeValue) + (now - responseTime);
}

/** Why a stale copy may never be reused without asking, RFC 9111 §4.2.4. */
export function staleForbidden(kind: CacheKind, d: Directives): Reason | undefined {
  if (d.has("no-cache")) return { text: "no-cache", rule: RULES.noCache };
  if (d.has("must-revalidate")) return { text: "must-revalidate", rule: RULES.mustRevalidate };
  if (kind === "shared" && d.has("proxy-revalidate")) return { text: "proxy-revalidate", rule: RULES.proxyRevalidate };
  if (kind === "shared" && d.has("s-maxage")) return { text: "s-maxage", rule: RULES.sMaxage };
  return undefined;
}

export const varyNames = (headers: HeaderList): string[] => [
  ...new Set(splitList(get(headers, "vary") ?? "").map((n) => n.toLowerCase())),
];

/** Whitespace around commas is not significant when comparing (RFC 9111 §4.1). */
const normalise = (v: string | undefined) => (v === undefined ? undefined : splitList(v).join(","));

/** The first header that stops a stored response matching a new request, if any. */
export function varyMismatch(vary: string[], original: HeaderList, presented: HeaderList): string | undefined {
  if (vary.includes("*")) return "*";
  return vary.find((n) => normalise(get(original, n)) !== normalise(get(presented, n)));
}
