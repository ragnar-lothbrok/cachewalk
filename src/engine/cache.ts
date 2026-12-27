import { formatDuration } from "./duration.ts";
import { type Directives, type HeaderList, etagMatches, get, has, parseCacheControl, parseDate, seconds, withHeader, without } from "./headers.ts";
import { type CacheKind, type Freshness, type Reason, currentAge, freshness, mayStore, policyFor, staleForbidden, varyMismatch, varyNames } from "./policy.ts";
import { RULES } from "./rules.ts";

/** What a response is a copy of, so the simulator can tell who sees what. */
export interface Body {
  version: number;
  /** The visitor whose request made the origin produce this copy. */
  fetchedBy: string;
}

export interface Response {
  /** 0 means that nothing answered. */
  status: number;
  headers: HeaderList;
  /** Absent for 304 and for errors. */
  body?: Body;
}

/** How the page was opened. Only the browser cache sees this; the CDN sees headers. */
export type LoadMode = "normal" | "reload" | "hard";

export interface Request {
  headers: HeaderList;
  mode: LoadMode;
}

export type Outcome = "hit" | "stale" | "revalidated" | "miss" | "bypass" | "error";

/** A browser cache, a CDN cache close to visitors, or a second CDN layer close to the origin. */
export type CacheName = "browser" | "cdn" | "shield";

export interface Step extends Reason {
  cache: CacheName;
  /** For a CDN cache: the location that answered, when the timeline names locations. */
  location?: string;
  outcome: Outcome;
  /** True for a stale-while-revalidate refresh that the visitor did not wait for. */
  background: boolean;
  /** Age and lifetime of the copy that was found, before any refresh. */
  age?: number;
  lifetime?: number;
  /** What happened to the response that came back from upstream. */
  stored?: Reason & {
    kept: boolean;
    lifetime?: Freshness;
    /** no-cache: the lifetime does not matter, because every use needs a check. */
    alwaysCheck?: boolean;
  };
  notes: Reason[];
}

export interface Context {
  now: number;
  background: boolean;
  steps: Step[];
  later: (() => void)[];
}

export interface CacheOptions {
  heuristicFraction: number;
  /** Request directives are advisory (RFC 9111 §5.2.1), so a cache may ignore them. */
  obeyRequestDirectives: boolean;
  /** RFC 9111 §4.2.4 allows, but does not require, serving stale when disconnected. */
  staleWhenDisconnected: boolean;
}

type Upstream = (req: Request, ctx: Context) => Response;

interface Entry {
  status: number;
  headers: HeaderList;
  body: Body;
  requestHeaders: HeaderList;
  vary: string[];
  ageValue: number;
  responseTime: number;
}

type Verdict = Reason & { use: "fresh" | "stale" | "refresh-later" | "validate" };

const CONDITIONAL = ["if-none-match", "if-modified-since"];
/** RFC 5861 §4: the errors that stale-if-error covers. Status 0 is "no answer". */
const isFailure = (status: number) => [0, 500, 502, 503, 504].includes(status);
/** An error answer that carries no copy of anything, such as the 404 for a file that was removed. */
const isGone = (res: Response) => res.status >= 400 && !res.body;

export class Cache {
  private entries: Entry[] = [];

  readonly name: CacheName;
  private readonly options: CacheOptions;
  private readonly upstream: Upstream;

  constructor(name: CacheName, options: CacheOptions, upstream: Upstream) {
    this.name = name;
    this.options = options;
    this.upstream = upstream;
  }

  private get kind(): CacheKind {
    return this.name === "browser" ? "private" : "shared";
  }

  clear() {
    this.entries = [];
  }

  handle(req: Request, ctx: Context): Response {
    const step: Step = {
      cache: this.name,
      outcome: "miss",
      background: ctx.background,
      text: "",
      rule: RULES.reuse,
      notes: [],
    };
    ctx.steps.push(step);
    const asked = this.options.obeyRequestDirectives
      ? parseCacheControl(get(req.headers, "cache-control"))
      : (new Map() as Directives);

    if (this.name === "browser" && req.mode === "hard") {
      step.outcome = "bypass";
      step.text = "A hard reload skips the browser cache and asks for a full copy.";
      step.rule = RULES.reqNoCache;
      const res = this.upstream(req, ctx);
      if (isFailure(res.status)) return this.fail(step, res);
      if (isGone(res)) return this.gone(req, res, step);
      this.keep(req, asked, res, step, ctx.now);
      return res;
    }

    const entry = this.select(req, step);
    if (!entry) return this.fetch(req, asked, undefined, step, ctx);

    step.age = this.ageOf(entry, ctx.now);
    step.lifetime = this.lifetimeOf(entry).seconds;
    const verdict = this.judge(entry, req, asked, ctx.now);
    step.text = verdict.text;
    step.rule = verdict.rule;
    if (verdict.use === "validate") return this.fetch(req, asked, entry, step, ctx);

    step.outcome = verdict.use === "fresh" ? "hit" : "stale";
    const answer = this.answer(req, entry, ctx.now);
    if (verdict.use === "refresh-later") {
      ctx.later.push(() => {
        const background: Step = { ...step, background: true, outcome: "miss", text: "Refreshing the stale copy after answering.", rule: RULES.swr, notes: [] };
        const next: Context = { ...ctx, background: true };
        ctx.steps.push(background);
        this.fetch(req, asked, entry, background, next);
      });
    }
    return answer;
  }

  /** Finds the newest stored response that Vary allows for this request. */
  private select(req: Request, step: Step): Entry | undefined {
    const usable = this.entries.filter((e) => !varyMismatch(e.vary, e.requestHeaders, req.headers));
    const date = (e: Entry) => parseDate(get(e.headers, "date")) ?? e.responseTime;
    // Later entries win ties, because they were received later.
    const best = usable.reduce<Entry | undefined>((a, b) => (a && date(a) > date(b) ? a : b), undefined);
    if (best) return best;
    if (!this.entries.length) {
      step.text = "Nothing is stored yet.";
      return undefined;
    }
    const last = this.entries[this.entries.length - 1];
    const header = varyMismatch(last.vary, last.requestHeaders, req.headers);
    step.rule = RULES.vary;
    step.text =
      header === "*"
        ? "The stored copy has Vary: *, which never matches another request."
        : `A copy is stored, but Vary names ${header} and this request sends a different value.`;
    return undefined;
  }

  private ageOf(entry: Entry, now: number): number {
    return currentAge({
      ageValue: entry.ageValue,
      dateValue: parseDate(get(entry.headers, "date")) ?? entry.responseTime,
      requestTime: entry.responseTime, // the simulated network takes no time
      responseTime: entry.responseTime,
      now,
    });
  }

  private lifetimeOf(entry: Entry): Freshness {
    return freshness(this.kind, entry, entry.responseTime, this.options.heuristicFraction);
  }

  private alwaysCheck(entry: Entry): boolean {
    return policyFor(this.kind, entry.headers).directives.has("no-cache");
  }

  /** RFC 9111 §4: may this stored response be used, and if not, why not? */
  private judge(entry: Entry, req: Request, asked: Directives, now: number): Verdict {
    const { directives } = policyFor(this.kind, entry.headers);
    const age = this.ageOf(entry, now);
    const life = this.lifetimeOf(entry);
    const fresh = life.seconds > age;
    const facts = `the copy is ${formatDuration(age)} old and its lifetime is ${formatDuration(life.seconds)} (${life.text})`;
    const validate = (text: string, rule: Reason["rule"]): Verdict => ({ use: "validate", text, rule });

    if (directives.has("no-cache")) {
      return validate("no-cache: a copy is stored, but it must be checked before every use.", RULES.noCache);
    }
    if (this.name === "browser" && req.mode === "reload") {
      if (fresh && directives.has("immutable")) {
        return { use: "fresh", text: `immutable: a reload does not need to check a copy that is still fresh; ${facts}.`, rule: RULES.immutable };
      }
      return validate("A reload asks for the stored copy to be checked, even if it is fresh.", RULES.reqMaxAge);
    }
    if (asked.has("no-cache")) return validate("The request says no-cache, so the copy must be checked first.", RULES.reqNoCache);
    const maxAge = seconds(asked, "max-age");
    // A copy of age 0 would satisfy max-age=0, but the point of sending it is to check.
    if (maxAge !== undefined && !Number.isNaN(maxAge) && (maxAge === 0 || age > maxAge)) {
      return validate(`The request accepts copies up to ${formatDuration(maxAge)} old, and this one is ${formatDuration(age)} old.`, RULES.reqMaxAge);
    }
    const minFresh = seconds(asked, "min-fresh");
    if (minFresh && life.seconds < age + minFresh) {
      return validate(`The request wants a copy that stays fresh for another ${formatDuration(minFresh)}.`, RULES.reqMinFresh);
    }
    if (fresh) return { use: "fresh", text: `Fresh: ${facts}.`, rule: life.rule };

    const staleFor = age - life.seconds;
    const forbidden = staleForbidden(this.kind, directives);
    const swr = seconds(directives, "stale-while-revalidate");
    if (swr && !forbidden && staleFor <= swr) {
      return {
        use: "refresh-later",
        text: `Stale for ${formatDuration(staleFor)}, and stale-while-revalidate allows ${formatDuration(swr)}. The old copy is served now and refreshed in the background.`,
        rule: RULES.swr,
      };
    }
    const maxStale = asked.get("max-stale");
    if (maxStale !== undefined && !forbidden && (maxStale === true || staleFor <= Number(maxStale))) {
      return { use: "stale", text: `Stale for ${formatDuration(staleFor)}, and the request accepts that with max-stale.`, rule: RULES.reqMaxStale };
    }
    if (swr && forbidden) {
      return validate(`Stale: ${facts}. stale-while-revalidate is not used, because ${forbidden.text} forbids serving stale copies here.`, forbidden.rule);
    }
    if (swr) return validate(`Stale for ${formatDuration(staleFor)}, which is past the ${formatDuration(swr)} of stale-while-revalidate.`, RULES.swr);
    return validate(`Stale: ${facts}.`, life.source === "none" ? RULES.heuristic : RULES.fresh);
  }

  /** Goes upstream, to check `entry` if there is one or to get a new copy. */
  private fetch(req: Request, asked: Directives, entry: Entry | undefined, step: Step, ctx: Context): Response {
    let headers = req.headers;
    const etag = entry && get(entry.headers, "etag");
    const modified = entry && get(entry.headers, "last-modified");
    if (entry) {
      headers = without(headers, ...CONDITIONAL);
      if (etag) headers = withHeader(headers, "If-None-Match", etag);
      if (modified) headers = withHeader(headers, "If-Modified-Since", modified);
    }
    const res = this.upstream({ ...req, headers }, ctx);

    if (isFailure(res.status)) {
      const rescue = entry && this.staleOnError(entry, asked, res, step, ctx.now);
      if (rescue) return this.answer(req, rescue, ctx.now);
      return this.fail(step, res, entry);
    }

    if (res.status === 304 && entry) {
      step.outcome = "revalidated";
      step.text += ` The copy was checked with ${etag ? "its ETag" : "its Last-Modified date"} and is unchanged (304).`;
      this.freshen(entry, res, ctx.now);
      const life = this.lifetimeOf(entry);
      step.stored = { kept: true, text: "The stored headers were updated and the age starts again from the new response.", rule: RULES.freshen, lifetime: life, alwaysCheck: this.alwaysCheck(entry) };
      return this.answer(req, entry, ctx.now);
    }
    if (res.status === 304) {
      // The client's own validator matched. There is no body here to store.
      const allowed = mayStore(this.kind, req.headers, { status: 200, headers: res.headers });
      if (!allowed.store) {
        step.outcome = "bypass";
        step.text = `${allowed.text} The browser's own check was passed on, and its copy is unchanged (304).`;
        step.rule = allowed.rule;
      } else step.text += " The browser's own check was passed on, and its copy is unchanged (304).";
      step.stored = { kept: false, text: "A 304 has no content, so there is nothing to keep.", rule: RULES.receiveValidation };
      return res;
    }

    if (isGone(res)) return this.gone(req, res, step);

    if (entry) {
      step.text += etag || modified
        ? " It no longer matches, so a full new copy came back."
        : " It has no ETag or Last-Modified to check with, so a full copy was fetched.";
    }
    const kept = this.keep(req, asked, res, step, ctx.now);
    if (kept) return this.answer(req, kept, ctx.now);
    step.outcome = "bypass";
    step.text = entry ? `${step.text} ${step.stored!.text}` : step.stored!.text;
    step.rule = step.stored!.rule;
    return res;
  }

  /** Stores a full response if allowed. Returns the new entry. */
  private keep(req: Request, asked: Directives, res: Response, step: Step, now: number): Entry | undefined {
    let decision = mayStore(this.kind, req.headers, res);
    if (asked.has("no-store")) {
      decision = { store: false, text: "The request says no-store, so the response may not be kept.", rule: RULES.reqNoStore };
    }
    const others = this.entries.filter((e) => varyMismatch(e.vary, e.requestHeaders, req.headers) && !e.vary.includes("*"));
    this.entries = others;
    if (!decision.store || !res.body) {
      step.stored = { kept: false, text: decision.text, rule: decision.rule };
      return undefined;
    }
    const entry: Entry = {
      status: res.status,
      headers: without(res.headers, "age"),
      body: res.body,
      requestHeaders: req.headers,
      vary: varyNames(res.headers),
      ageValue: ageHeader(res.headers),
      responseTime: now,
    };
    this.entries.push(entry);
    step.stored = { kept: true, text: decision.text, rule: decision.rule, lifetime: this.lifetimeOf(entry), alwaysCheck: this.alwaysCheck(entry) };
    if (this.entries.length > 1) {
      step.notes.push({ text: `This cache now holds ${this.entries.length} versions of the same URL, one per set of Vary values.`, rule: RULES.vary });
    }
    return entry;
  }

  /** RFC 9111 §3.2 and §4.3.4: replace stored fields with those in the 304. */
  private freshen(entry: Entry, res: Response, now: number) {
    const incoming = without(res.headers, "age", "content-length");
    entry.headers = [...without(entry.headers, ...incoming.map(([n]) => n)), ...incoming];
    entry.vary = varyNames(entry.headers);
    entry.ageValue = ageHeader(res.headers);
    entry.responseTime = now;
  }

  private staleOnError(entry: Entry, asked: Directives, res: Response, step: Step, now: number): Entry | undefined {
    const { directives } = policyFor(this.kind, entry.headers);
    const what = res.status === 0 ? "nothing answered" : `the answer was ${res.status}`;
    const staleFor = this.ageOf(entry, now) - this.lifetimeOf(entry).seconds;
    const forbidden = staleForbidden(this.kind, directives);
    const fromResponse = seconds(directives, "stale-if-error");
    const limit = seconds(asked, "stale-if-error") ?? fromResponse;
    if (forbidden) {
      step.notes.push({ text: `${forbidden.text} forbids falling back to the stale copy${limit ? ", even with stale-if-error" : ""}.`, rule: forbidden.rule });
      return undefined;
    }
    if (staleFor < 0) return undefined; // still fresh: the client insisted on a check
    if (limit && staleFor <= limit) {
      step.outcome = "stale";
      step.text = `The copy was stale for ${formatDuration(staleFor)} and ${what}. stale-if-error allows ${formatDuration(limit)}, so the old copy is served.`;
      step.rule = RULES.sie;
      return entry;
    }
    if (res.status === 0 && this.options.staleWhenDisconnected) {
      step.outcome = "stale";
      step.text = `The copy was stale and ${what}. A cache that cannot reach the server may serve a stale copy.`;
      step.rule = RULES.stale;
      return entry;
    }
    if (limit) {
      step.notes.push({ text: `The copy was stale for ${formatDuration(staleFor)}, which is past the ${formatDuration(limit)} of stale-if-error.`, rule: RULES.sie });
    }
    return undefined;
  }

  private fail(step: Step, res: Response, entry?: Entry): Response {
    step.outcome = "error";
    const what = res.status === 0 ? "Nothing answered" : `The answer was ${res.status}`;
    step.text = entry ? `${step.text} ${what}, and the stale copy may not be used.` : `${step.text} ${what}.`.trim();
    if (res.status !== 0) return res;
    if (this.name !== "browser") {
      step.text += " The CDN reports this as 504.";
      return { status: 504, headers: [] };
    }
    return res;
  }

  /** The origin no longer has this URL. The copy that would have been used is dropped. */
  private gone(req: Request, res: Response, step: Step): Response {
    step.outcome = "error";
    step.text = `${step.text} The answer was ${res.status}.`.trim();
    this.entries = this.entries.filter((e) => varyMismatch(e.vary, e.requestHeaders, req.headers));
    step.stored = { kept: false, text: `The ${res.status} came without a lifetime, so it is not kept and the next request asks again.`, rule: RULES.heuristic };
    return res;
  }

  /** Answers from an entry, with a 304 if the client already has the same copy (§4.3.2). */
  private answer(req: Request, entry: Entry, now: number): Response {
    const headers = withHeader(entry.headers, "Age", String(this.ageOf(entry, now)));
    if (entry.status === 200 && notModified(req.headers, entry.headers)) return { status: 304, headers };
    return { status: entry.status, headers, body: entry.body };
  }
}

function ageHeader(headers: HeaderList): number {
  const v = get(headers, "age")?.split(",")[0].trim();
  return v && /^\d+$/.test(v) ? Math.min(Number(v), 2 ** 31) : 0;
}

/** RFC 9110 §13.2.2: If-None-Match wins, and If-Modified-Since is only used without it. */
export function notModified(request: HeaderList, stored: HeaderList): boolean {
  const none = get(request, "if-none-match");
  if (none !== undefined) return etagMatches(none, get(stored, "etag"));
  if (!has(request, "if-modified-since")) return false;
  const since = parseDate(get(request, "if-modified-since"));
  const modified = parseDate(get(stored, "last-modified")) ?? parseDate(get(stored, "date"));
  return since !== undefined && modified !== undefined && modified <= since;
}
