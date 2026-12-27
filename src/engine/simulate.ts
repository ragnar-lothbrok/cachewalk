import { Cache, type LoadMode, type Request, type Response, type Step, notModified } from "./cache.ts";
import { type HeaderList, formatDate, get, has, only, parseDate, parseMessage, withHeader, without } from "./headers.ts";
import { type Reason } from "./policy.ts";
import { RULES } from "./rules.ts";

export type TimelineEvent =
  | {
      at: number;
      kind: "request";
      visitor: string;
      load: LoadMode;
      headers: string;
      /** The CDN location this request reaches. Each named location has a cache of its own. */
      location?: string;
    }
  | { at: number; kind: "change" | "fail" | "down" | "recover" | "purge" };

/** A file that the page loads, such as a script or a style sheet. */
export interface Asset {
  /** Response headers of the file, as pasted. */
  response: string;
  /** "fixed": the same URL on every release. "hashed": every release gets a new URL. */
  naming: "fixed" | "hashed";
  /** With "hashed": whether files of earlier releases can still be fetched from the origin. */
  keepOld: boolean;
}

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
  /** A second CDN layer between the CDN locations and the origin. Needs cdn. */
  shield?: boolean;
  /** A file that the page loads. Every "change" releases a new page and a new file together. */
  asset?: Asset;
  /** A second set of response headers for the page, for compare(). simulate() ignores it. */
  compareWith?: string;
}

export interface Alert extends Reason {
  severity: "danger" | "info";
}

type OriginCall = { status: number; background: boolean };

export interface AssetResult {
  /** "app.js", or "app.v2.js" when every release gets a new name. */
  name: string;
  steps: Step[];
  origin: OriginCall[];
  seen: { status: number; version?: number; age?: number };
  /** Whether the file belongs to the page version that the visitor got. */
  fits: "match" | "mismatch" | "missing";
}

export interface RequestResult {
  kind: "request";
  at: number;
  /** Position in scenario.events. */
  index: number;
  visitor: string;
  load: LoadMode;
  /** The CDN location, when the event names one and there is a CDN. */
  location?: string;
  /** The visitor's request first, then any background refresh. */
  steps: Step[];
  /** Status codes the origin sent, for the visitor's request and in the background. */
  origin: OriginCall[];
  seen: { status: number; version?: number; madeFor?: string; age?: number; outdated: boolean };
  /** Version the origin would serve at this moment. */
  currentVersion: number;
  alerts: Alert[];
  /** The file the page loaded. Absent when the scenario has no asset or the page did not arrive. */
  asset?: AssetResult;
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

/** What the page and its file have in common: the release they are on and whether the origin works. */
class Site {
  version = 1;
  state: "up" | "fail" | "down" = "up";
  /** When each version was released, counted from the start. */
  private readonly released = [0];

  change(at: number) {
    this.version++;
    this.released.push(at);
  }

  releasedAt(version: number): number {
    return this.released[version - 1] ?? 0;
  }
}

/** One URL on the origin server: turns pasted headers into a live response for any moment. */
class Resource {
  readonly status: number;
  private readonly headers: HeaderList;
  private readonly pastedAge: number;
  private readonly site: Site;
  private readonly base: number;
  private readonly personal: boolean;

  constructor(response: string, site: Site, base: number, personal: boolean) {
    const message = parseMessage(response);
    this.status = message.status ?? 200;
    this.headers = message.headers;
    const age = get(message.headers, "age");
    this.pastedAge = age && /^\d+$/.test(age) ? Number(age) : 0;
    this.site = site;
    this.base = base;
    this.personal = personal;
  }

  /** `version` is the release to answer with, or undefined when that file is gone. */
  respond(req: Request, visitor: string, at: number, version: number | undefined): Response {
    if (this.site.state === "down") return { status: 0, headers: [] };
    const now = this.base + at;
    if (this.site.state === "fail") return { status: 503, headers: [["Date", formatDate(now)]] };
    if (version === undefined) return { status: 404, headers: [["Date", formatDate(now)]] };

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
    if (etag) headers = withHeader(headers, "ETag", this.tag(etag, visitor, version));
    if (version > 1 && has(this.headers, "last-modified")) {
      headers = withHeader(headers, "Last-Modified", formatDate(this.base + this.site.releasedAt(version)));
    }
    if (this.status === 200 && notModified(req.headers, without(headers, "date"))) {
      return { status: 304, headers: only(headers, ...IN_304) };
    }
    return { status: this.status, headers, body: { version, fetchedBy: visitor } };
  }

  private tag(etag: string, visitor: string, version: number): string {
    const suffix = (version > 1 ? `-v${version}` : "") + (this.personal ? `-${encodeURIComponent(visitor)}` : "");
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

/** The name shown for the file. With "hashed" naming, each release has a file of its own. */
export function assetName(asset: Asset, version: number): string {
  return asset.naming === "hashed" ? `app.v${version}.js` : "app.js";
}

export function simulate(scenario: Scenario): Result[] {
  const site = new Site();
  const base = clockStart(scenario);
  const page = new Resource(scenario.response, site, base, scenario.personal);
  const file = scenario.asset && new Resource(scenario.asset.response, site, base, false);
  const options = { heuristicFraction: 0.1, staleWhenDisconnected: scenario.staleWhenDisconnected };
  const shared = { ...options, obeyRequestDirectives: scenario.cdnObeysRequests };
  let visitor = "";
  let location = "";
  let at = 0;
  let calls: OriginCall[] = [];

  /** Asks the origin for a URL. "page" is the page; "file:2" is the file of release 2. */
  const askOrigin = (url: string) => (req: Request, ctx: { background: boolean }): Response => {
    let res: Response;
    if (url === "page" || !file || !scenario.asset) res = page.respond(req, visitor, at, site.version);
    else if (scenario.asset.naming === "fixed") res = file.respond(req, visitor, at, site.version);
    else {
      const wanted = Number(url.slice(5));
      res = file.respond(req, visitor, at, wanted === site.version || scenario.asset.keepOld ? wanted : undefined);
    }
    calls.push({ status: res.status, background: ctx.background });
    return res;
  };

  // Caches keep one URL each, so every URL gets its own cache at every place it passes through.
  const caches = new Map<string, Cache>();
  const cacheAt = (key: string, make: () => Cache): Cache => {
    let cache = caches.get(key);
    if (!cache) caches.set(key, (cache = make()));
    return cache;
  };
  const shieldFor = (url: string) => cacheAt(`shield|${url}`, () => new Cache("shield", shared, askOrigin(url)));
  const edgeFor = (url: string, place: string) =>
    cacheAt(`cdn|${url}|${place}`, () =>
      new Cache("cdn", shared, (req, ctx) => (scenario.shield ? shieldFor(url).handle(req, ctx) : askOrigin(url)(req, ctx))));
  const browserFor = (url: string, name: string) =>
    cacheAt(`browser|${url}|${name}`, () =>
      new Cache("browser", { ...options, obeyRequestDirectives: true }, (req, ctx) =>
        // The location is looked up for each request, because a visitor can move.
        scenario.cdn ? edgeFor(url, location).handle(req, ctx) : askOrigin(url)(req, ctx)));

  const load = (url: string, req: Request) => {
    calls = [];
    const ctx = { now: base + at, background: false, steps: [] as Step[], later: [] as (() => void)[] };
    const res = browserFor(url, visitor).handle(req, ctx);
    // Background refreshes run once the visitor has their answer.
    for (let job = ctx.later.shift(); job; job = ctx.later.shift()) job();
    if (location) for (const step of ctx.steps) if (step.cache === "cdn") step.location = location;
    const age = get(res.headers, "age");
    return { res, steps: ctx.steps, origin: calls, age: age === undefined ? undefined : Number(age) };
  };

  const ordered = scenario.events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index);

  return ordered.map(({ event, index }): Result => {
    at = event.at;
    if (event.kind !== "request") {
      if (event.kind === "change") site.change(at);
      else if (event.kind === "purge") {
        for (const cache of caches.values()) if (cache.name !== "browser") cache.clear();
      } else site.state = event.kind === "recover" ? "up" : event.kind;
      return { kind: event.kind, at, index, currentVersion: site.version };
    }

    visitor = event.visitor;
    location = scenario.cdn ? (event.location ?? "").trim() : "";
    const headers = requestHeaders(event);
    const { res, steps, origin, age } = load("page", { headers, mode: event.load });
    const result: RequestResult = {
      kind: "request",
      at,
      index,
      visitor,
      load: event.load,
      steps,
      origin,
      seen: {
        status: res.status,
        version: res.body?.version,
        madeFor: res.body && scenario.personal ? res.body.fetchedBy : undefined,
        age,
        outdated: res.body !== undefined && res.body.version < site.version,
      },
      currentVersion: site.version,
      alerts: alertsFor(res, visitor, scenario),
    };
    if (location) result.location = location;

    if (scenario.asset && res.body) {
      // The page that arrived decides which file is asked for. Chrome loads the files of a
      // page normally on a reload, and only a hard reload skips the cache for them as well.
      const wanted = res.body.version;
      const url = scenario.asset.naming === "hashed" ? `file:${wanted}` : "file";
      const mode = event.load === "hard" ? "hard" : "normal";
      const got = load(url, { headers: requestHeaders({ ...event, load: mode }), mode });
      const version = got.res.body?.version;
      result.asset = {
        name: assetName(scenario.asset, wanted),
        steps: got.steps,
        origin: got.origin,
        seen: { status: got.res.status, version, age: got.age },
        fits: version === undefined ? "missing" : version === wanted ? "match" : "mismatch",
      };
    }
    return result;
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
