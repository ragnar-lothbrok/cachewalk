import { type Asset, type Scenario, type TimelineEvent } from "./simulate.ts";

/** 5 January 2026, 09:00 UTC. Used when a scenario gives no start time, so results repeat. */
export const DEFAULT_START = 1767603600;
export const MAX_EVENTS = 100;
const MAX_TEXT = 50_000;
const LOADS = ["normal", "reload", "hard"];
const OTHER = ["change", "fail", "down", "recover", "purge"];
const FIELDS = ["response", "personal", "cdn", "cdnObeysRequests", "staleWhenDisconnected", "start", "events", "shield", "asset", "compareWith"];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Checks a scenario that came from outside, such as a JSON file, and fills in what is left out.
 * Throws an Error that says what is wrong. Only `response` is required.
 */
export function readScenario(value: unknown): Scenario {
  if (!isObject(value)) throw new Error("The scenario must be an object.");
  for (const key of Object.keys(value)) if (!FIELDS.includes(key)) throw new Error(`Unknown field: ${key.slice(0, 40)}.`);
  const text = (v: unknown, name: string): string => {
    if (typeof v !== "string") throw new Error(`${name} must be text.`);
    if (v.length > MAX_TEXT) throw new Error(`${name} is too long.`);
    return v;
  };
  const flag = (v: unknown, name: string, fallback: boolean): boolean => {
    if (v === undefined) return fallback;
    if (typeof v !== "boolean") throw new Error(`${name} must be true or false.`);
    return v;
  };
  const time = (v: unknown, name: string, max: number): number => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) throw new Error(`${name} must be a number of seconds from 0 to ${max}.`);
    return v;
  };

  const events = value.events ?? [];
  if (!Array.isArray(events)) throw new Error("events must be a list.");
  if (events.length > MAX_EVENTS) throw new Error(`events can hold at most ${MAX_EVENTS} entries.`);

  const scenario: Scenario = {
    response: text(value.response, "response"),
    personal: flag(value.personal, "personal", false),
    cdn: flag(value.cdn, "cdn", true),
    cdnObeysRequests: flag(value.cdnObeysRequests, "cdnObeysRequests", false),
    staleWhenDisconnected: flag(value.staleWhenDisconnected, "staleWhenDisconnected", false),
    start: value.start === undefined ? DEFAULT_START : time(value.start, "start", 1e11),
    events: events.map((e, i): TimelineEvent => {
      const name = `events[${i}]`;
      if (!isObject(e)) throw new Error(`${name} must be an object.`);
      const at = time(e.at, `${name}.at`, 1e10);
      if (typeof e.kind === "string" && OTHER.includes(e.kind)) return { at, kind: e.kind as "change" };
      if (e.kind !== "request") throw new Error(`${name}.kind must be request, ${OTHER.join(", ")}.`);
      const load = e.load ?? "normal";
      if (typeof load !== "string" || !LOADS.includes(load)) throw new Error(`${name}.load must be ${LOADS.join(", ")}.`);
      const event: TimelineEvent = {
        at,
        kind: "request",
        visitor: text(e.visitor ?? "Visitor", `${name}.visitor`).slice(0, 40),
        load: load as "normal",
        headers: text(e.headers ?? "", `${name}.headers`),
      };
      const location = text(e.location ?? "", `${name}.location`).trim().slice(0, 40);
      if (location) event.location = location;
      return event;
    }),
  };
  if (flag(value.shield, "shield", false)) scenario.shield = true;
  if (value.asset !== undefined) {
    if (!isObject(value.asset)) throw new Error("asset must be an object.");
    const naming = value.asset.naming ?? "fixed";
    if (naming !== "fixed" && naming !== "hashed") throw new Error("asset.naming must be fixed or hashed.");
    const asset: Asset = { response: text(value.asset.response, "asset.response"), naming, keepOld: flag(value.asset.keepOld, "asset.keepOld", true) };
    scenario.asset = asset;
  }
  if (value.compareWith !== undefined) scenario.compareWith = text(value.compareWith, "compareWith");
  return scenario;
}
