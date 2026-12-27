import { type Asset, type LoadMode, type Scenario, type TimelineEvent, MAX_EVENTS, parseMessage } from "../engine/index.ts";

export { MAX_EVENTS };
const LIMIT = 50_000;
const LOADS = ["normal", "reload", "hard"];
const KINDS = ["change", "fail", "down", "recover", "purge"];

/**
 * Scenario to URL fragment. Fragments are not sent to the server.
 * Format 1 holds the basic fields. Format 2 adds CDN locations, the shield, the file and the
 * headers to compare with, and is only used when a scenario has one of them, so older links
 * and links to simple scenarios stay the same.
 */
export function encode(s: Scenario): string {
  const located = s.events.some((e) => e.kind === "request" && e.location);
  const extended = Boolean(s.shield || s.asset || s.compareWith !== undefined || located);
  const flags = [s.personal, s.cdn, s.cdnObeysRequests, s.staleWhenDisconnected, ...(extended ? [Boolean(s.shield)] : [])].map(Number).join("");
  const events = s.events.map((e) =>
    e.kind !== "request" ? [e.at, e.kind] : e.location ? [e.at, e.visitor, e.load, e.headers, e.location] : [e.at, e.visitor, e.load, e.headers]);
  const data: unknown[] = [extended ? 2 : 1, s.response, flags, s.start, events];
  if (extended) {
    data.push(s.asset ? [s.asset.response, s.asset.naming === "hashed" ? 1 : 0, s.asset.keepOld ? 1 : 0] : 0, s.compareWith ?? 0);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return "s=" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Reads a fragment. Links can come from anyone, so everything is checked. */
export function decode(fragment: string): Scenario | undefined {
  const m = /^#?s=([\w-]+)$/.exec(fragment);
  if (!m || m[1].length > LIMIT) return undefined;
  try {
    const binary = atob(m[1].replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    const data: unknown = JSON.parse(json);
    if (!Array.isArray(data)) return undefined;
    const [version, response, flags, start, events, asset, compareWith] = data;
    if ((version !== 1 && version !== 2) || data.length !== (version === 1 ? 5 : 7)) return undefined;
    if (typeof response !== "string" || typeof flags !== "string" || !isTime(start, 1e11)) return undefined;
    if (!(version === 1 ? /^[01]{4}$/ : /^[01]{5}$/).test(flags)) return undefined;
    if (!Array.isArray(events) || events.length > MAX_EVENTS) return undefined;
    const [personal, cdn, cdnObeysRequests, staleWhenDisconnected, shield] = [...flags].map((f) => f === "1");
    const scenario: Scenario = { response, personal, cdn, cdnObeysRequests, staleWhenDisconnected, start, events: events.map((e) => readEvent(e, version === 2)) };
    if (shield) scenario.shield = true;
    if (version === 2 && asset !== 0) scenario.asset = readAsset(asset);
    if (version === 2 && compareWith !== 0) {
      if (typeof compareWith !== "string") return undefined;
      scenario.compareWith = compareWith;
    }
    return scenario;
  } catch {
    return undefined;
  }
}

const isTime = (n: unknown, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
const isBit = (n: unknown): n is 0 | 1 => n === 0 || n === 1;

function readAsset(a: unknown): Asset {
  if (!Array.isArray(a) || a.length !== 3 || typeof a[0] !== "string" || !isBit(a[1]) || !isBit(a[2])) throw new Error("bad asset");
  return { response: a[0], naming: a[1] ? "hashed" : "fixed", keepOld: a[2] === 1 };
}

function readEvent(e: unknown, located: boolean): TimelineEvent {
  if (!Array.isArray(e) || !isTime(e[0], 1e10)) throw new Error("bad event");
  if (e.length === 2 && KINDS.includes(e[1])) return { at: e[0], kind: e[1] };
  const withPlace = located && e.length === 5 && typeof e[4] === "string" && e[4].trim() !== "";
  if ((e.length === 4 || withPlace) && typeof e[1] === "string" && LOADS.includes(e[2]) && typeof e[3] === "string") {
    const event: TimelineEvent = { at: e[0], kind: "request", visitor: e[1].slice(0, 40), load: e[2] as LoadMode, headers: e[3] };
    if (withPlace) event.location = e[4].trim().slice(0, 40);
    return event;
  }
  throw new Error("bad event");
}

const SECRET_NAME = /^(cookie|set-cookie|authorization|proxy-authorization)$|token|secret|session|api-?key|password|credential|signature|csrf|xsrf|jwt/i;
const SECRET_VALUE = /\beyJ[\w-]{8,}\.[\w-]+\.[\w-]*|\b(bearer|basic)\s+\S{6,}|\b(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|AIza)[\w-]{10,}|[?&;](x-amz-signature|x-amz-credential|x-amz-security-token|signature|sig|token|access_token|api_?key|key)=[^&\s"]+/i;

const isSecret = (name: string, value: string) => value !== "" && (SECRET_NAME.test(name) || SECRET_VALUE.test(value));

const texts = (s: Scenario) => [s.response, s.asset?.response ?? "", s.compareWith ?? "", ...s.events.flatMap((e) => (e.kind === "request" ? [e.headers] : []))];

/** Names of pasted headers that look private. */
export function findSecrets(s: Scenario): string[] {
  const names = texts(s).flatMap((t) => parseMessage(t).headers).filter(([n, v]) => isSecret(n, v) && !isPlaceholder(v)).map(([n]) => n.toLowerCase());
  return [...new Set(names)].sort();
}

const isPlaceholder = (v: string) => /^removed-\d+$/.test(v);

/**
 * Replaces private values. Equal values get the same placeholder and different values
 * different ones, so Vary behaves the same in the shared copy.
 */
export function redact(s: Scenario): Scenario {
  const seen = new Map<string, string>();
  const clean = (text: string) =>
    text.split(/\r?\n/).map((line) => {
      const { headers } = parseMessage(line);
      if (!headers.length) return SECRET_VALUE.test(line) ? "" : line;
      const [name, value] = headers[0];
      if (!isSecret(name, value) || isPlaceholder(value)) return line;
      if (!seen.has(value)) seen.set(value, `removed-${seen.size + 1}`);
      return `${name}: ${seen.get(value)}`;
    }).join("\n");
  const out: Scenario = {
    ...s,
    response: clean(s.response),
    events: s.events.map((e) => (e.kind === "request" ? { ...e, headers: clean(e.headers) } : e)),
  };
  if (s.asset) out.asset = { ...s.asset, response: clean(s.asset.response) };
  if (s.compareWith !== undefined) out.compareWith = clean(s.compareWith);
  return out;
}
