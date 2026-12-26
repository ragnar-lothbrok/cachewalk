import { type RequestResult, type Scenario, type TimelineEvent, simulate } from "../src/engine/index.ts";

export const START = Date.UTC(2026, 0, 5, 9, 0, 0) / 1000;

export const get = (at: number, visitor = "A", headers = "", load: "normal" | "reload" | "hard" = "normal"): TimelineEvent => ({ at, kind: "request", visitor, headers, load });
export const on = (at: number, kind: "change" | "fail" | "down" | "recover" | "purge"): TimelineEvent => ({ at, kind });

export const scenario = (response: string, events: TimelineEvent[], extra: Partial<Scenario> = {}): Scenario => ({
  response, events, personal: false, cdn: true, cdnObeysRequests: false, staleWhenDisconnected: false, start: START, ...extra,
});

/** Runs a timeline and returns only the requests. */
export const run = (response: string, events: TimelineEvent[], extra: Partial<Scenario> = {}): RequestResult[] =>
  simulate(scenario(response, events, extra)).filter((r): r is RequestResult => r.kind === "request");

/** "browser:miss cdn:hit", with background steps in brackets. */
export const path = (r: RequestResult) =>
  r.steps.map((s) => (s.background ? `(${s.cache}:${s.outcome})` : `${s.cache}:${s.outcome}`)).join(" ");

export const paths = (results: RequestResult[]) => results.map(path);
export const step = (r: RequestResult, cache: "browser" | "cdn", background = false) =>
  r.steps.find((s) => s.cache === cache && s.background === background)!;
export const rule = (r: RequestResult, cache: "browser" | "cdn") => step(r, cache).rule.label;
