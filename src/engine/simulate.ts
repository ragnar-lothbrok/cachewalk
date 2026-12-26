import { Cache, type LoadMode, type Request, type Response, type Step, notModified } from "./cache.ts";
import { type HeaderList, formatDate, get, has, only, parseDate, parseMessage, withHeader, without } from "./headers.ts";
import { type Reason } from "./policy.ts";
import { RULES } from "./rules.ts";

export type TimelineEvent =
  | { at: number; kind: "request"; visitor: string; load: LoadMode; headers: string }
  | { at: number; kind: "change" | "fail" | "down" | "recover" | "purge" };

export interface Scenario {
  /** Response headers as pasted, with an optional status line. */
  response: string;
  /** The origin produces a different page for each visitor. */
  personal: boolean;
  /** Whether there is a shared CDN cache between the browsers and the origin. */
  cdn: boolean;
  /** Whether the CDN acts on Cache-Control sent by the browser, for example on reload. */
  cdnObeysRequests: boolean;
  /** Whether caches fall back to a stale copy when nothing answers. */
  staleWhenDisconnected: boolean;
  /** Clock at the start, in epoch seconds. Used when the pasted headers have no Date. */
  start: number;
  events: TimelineEvent[];
}

export interface Alert extends Reason {
  severity: "danger" | "info";
}

export interface RequestResult {
  kind: "request";
  at: number;
  /** Position in scenario.events. */
  index: number;
  visitor: string;
  load: LoadMode;
  /** The visitor's request first, then any background refresh. */
  steps: Step[];
  /** Status codes the origin sent, for the visitor's request and in the background. */
  origin: { status: number; background: boolean }[];
  seen: { status: number; version?: number; madeFor?: string; age?: number; outdated: boolean };
  /** Version the origin would serve at this moment. */
  currentVersion: number;
  alerts: Alert[];
}

export interface OtherResult {
  kind: "change" | "fail" | "down" | "recover" | "purge";
  at: number;
  index: number;
  currentVersion: number;
}

export type Result = RequestResult | OtherResult;

/** Fields that a 304 repeats, RFC 9110 §15.4.5. */
const IN_304 = ["cache-control", "cdn-cache-control", "content-location", "date", "etag", "expires", "vary", "last-modified", "age"];

/** The origin server: turns the pasted headers into a live response for any moment. */
class Origin {
  version = 1;
  state: "up" | "fail" | "down" = "up";
  private changedAt = 0;
  readonly status: number;
  private readonly headers: HeaderList;
  private readonly base: number;
  private readonly pastedAge: number;

  private readonly scenario: Scenario;

  constructor(scenario: Scenario) {
    this.scenario = scenario;
    const message = parseMessage(scenario.response);
    this.status = message.status ?? 200;
    this.headers = message.headers;
    const age = get(message.headers, "age");
    this.pastedAge = age && /^\d+$/.test(age) ? Number(age) : 0;
    this.base = clockStart(scenario);
  }

  change(at: number) {
    this.version++;
    this.changedAt = at;
  }

  respond(req: Request, visitor: string, at: number): Response {
    if (this.state === "down") return { status: 0, headers: [] };
    const now = this.base + at;
    if (this.state === "fail") return { status: 503, headers: [["Date", formatDate(now)]] };

    // If the paste has an Age, it came through a cache, so its Date lies that far back.
    const date = now - this.pastedAge;
    let headers = withHeader(this.headers, "Date", formatDate(date));
    const pastedDate = parseDate(get(this.headers, "date"));
    const expires = parseDate(get(this.headers, "expires"));
    if (expires !== undefined && pastedDate !== undefined) {
      // Servers that send Expires usually compute it per response, so keep its distance from Date.
      headers = withHeader(headers, "Expires", formatDate(date + expires - pastedDate));
    }
    const etag = get(this.headers, "etag");
    if (etag) headers = withHeader(headers, "ETag", this.tag(etag, visitor));
    if (this.version > 1 && has(this.headers, "last-modified")) {
      headers = withHeader(headers, "Last-Modified", formatDate(this.base + this.changedAt));
    }
    if (this.status === 200 && notModified(req.headers, without(headers, "date"))) {
      return { status: 304, headers: only(headers, ...IN_304) };
    }
    return { status: this.status, headers, body: { version: this.version, fetchedBy: visitor } };
  }

  private tag(etag: string, visitor: string): string {
    const suffix = (this.version > 1 ? `-v${this.version}` : "") + (this.scenario.personal ? `-${encodeURIComponent(visitor)}` : "");
    return etag.endsWith('"') ? `${etag.slice(0, -1)}${suffix}"` : etag + suffix;
  }
}

/** Epoch seconds at time 0 of the timeline. */
export function clockStart(scenario: Scenario): number {
  const { headers } = parseMessage(scenario.response);
  const date = parseDate(get(headers, "date"));
  const age = get(headers, "age");
  return date === undefined ? scenario.start : date + (age && /^\d+$/.test(age) ? Number(age) : 0);
}

export function simulate(scenario: Scenario): Result[] {
  const origin = new Origin(scenario);
  const base = clockStart(scenario);
  const options = { heuristicFraction: 0.1, staleWhenDisconnected: scenario.staleWhenDisconnected };
  let visitor = "";
  let at = 0;
  let originCalls: RequestResult["origin"] = [];

  const askOrigin = (req: Request, ctx: { background: boolean }): Response => {
    const res = origin.respond(req, visitor, at);
    originCalls.push({ status: res.status, background: ctx.background });
    return res;
  };
  const cdn = new Cache("cdn", { ...options, obeyRequestDirectives: scenario.cdnObeysRequests }, askOrigin);
  const browsers = new Map<string, Cache>();
  const browserOf = (name: string): Cache => {
    let cache = browsers.get(name);
    if (!cache) {
      cache = new Cache("browser", { ...options, obeyRequestDirectives: true }, (req, ctx) =>
        scenario.cdn ? cdn.handle(req, ctx) : askOrigin(req, ctx));
      browsers.set(name, cache);
    }
    return cache;
  };

  const ordered = scenario.events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index);

  return ordered.map(({ event, index }): Result => {
    at = event.at;
    if (event.kind !== "request") {
      if (event.kind === "change") origin.change(at);
      else if (event.kind === "purge") cdn.clear();
      else origin.state = event.kind === "recover" ? "up" : event.kind;
      return { kind: event.kind, at, index, currentVersion: origin.version };
    }

    visitor = event.visitor;
    originCalls = [];
    const ctx = { now: base + at, background: false, steps: [] as Step[], later: [] as (() => void)[] };
    const res = browserOf(visitor).handle({ headers: requestHeaders(event), mode: event.load }, ctx);
    // Background refreshes run once the visitor has their answer.
    for (let job = ctx.later.shift(); job; job = ctx.later.shift()) job();

    const age = get(res.headers, "age");
    return {
      kind: "request",
      at,
      index,
      visitor,
      load: event.load,
      steps: ctx.steps,
      origin: originCalls,
      seen: {
        status: res.status,
        version: res.body?.version,
        madeFor: res.body && scenario.personal ? res.body.fetchedBy : undefined,
        age: age === undefined ? undefined : Number(age),
        outdated: res.body !== undefined && res.body.version < origin.version,
      },
      currentVersion: origin.version,
      alerts: alertsFor(res, visitor, scenario),
    };
  });
}

/** The headers the browser sends, including those that a reload adds (Fetch standard). */
function requestHeaders(event: Extract<TimelineEvent, { kind: "request" }>): HeaderList {
  let headers = without(
    parseMessage(event.headers).headers,
    "if-none-match", "if-modified-since", "if-match", "if-unmodified-since", "if-range", "range",
  );
  if (event.load === "reload" && !has(headers, "cache-control")) headers = withHeader(headers, "Cache-Control", "max-age=0");
  if (event.load === "hard") {
    headers = withHeader(withHeader(headers, "Cache-Control", "no-cache"), "Pragma", "no-cache");
  }
  return headers;
}

function alertsFor(res: Response, visitor: string, scenario: Scenario): Alert[] {
  const from = res.body?.fetchedBy;
  if (from === undefined || from === visitor) return [];
  const alerts: Alert[] = [];
  if (scenario.personal) {
    alerts.push({ severity: "danger", text: `${visitor} was shown the page made for ${from}.`, rule: RULES.private });
  }
  if (has(res.headers, "set-cookie")) {
    alerts.push({ severity: "danger", text: `${visitor} received the Set-Cookie header that was issued to ${from}.`, rule: RULES.setCookie });
  }
  return alerts;
}
