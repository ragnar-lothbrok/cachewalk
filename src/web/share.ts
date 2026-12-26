import { type LoadMode, type Scenario, type TimelineEvent, parseMessage } from "../engine/index.ts";

const LIMIT = 50_000;
export const MAX_EVENTS = 100;
const LOADS = ["normal", "reload", "hard"];
const KINDS = ["change", "fail", "down", "recover", "purge"];

/** Scenario to URL fragment. Fragments are not sent to the server. */
export function encode(s: Scenario): string {
  const flags = [s.personal, s.cdn, s.cdnObeysRequests, s.staleWhenDisconnected].map(Number).join("");
  const events = s.events.map((e) => (e.kind === "request" ? [e.at, e.visitor, e.load, e.headers] : [e.at, e.kind]));
  const bytes = new TextEncoder().encode(JSON.stringify([1, s.response, flags, s.start, events]));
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
    const [version, response, flags, start, events] = JSON.parse(json);
    if (version !== 1 || typeof response !== "string" || !/^[01]{4}$/.test(flags) || !isTime(start, 1e11)) return undefined;
    if (!Array.isArray(events) || events.length > MAX_EVENTS) return undefined;
    const [personal, cdn, cdnObeysRequests, staleWhenDisconnected] = [...flags].map((f) => f === "1");
    return { response, personal, cdn, cdnObeysRequests, staleWhenDisconnected, start, events: events.map(readEvent) };
  } catch {
    return undefined;
  }
}

const isTime = (n: unknown, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;

function readEvent(e: unknown): TimelineEvent {
  if (!Array.isArray(e) || !isTime(e[0], 1e10)) throw new Error("bad event");
  if (e.length === 2 && KINDS.includes(e[1])) return { at: e[0], kind: e[1] };
  if (e.length === 4 && typeof e[1] === "string" && LOADS.includes(e[2]) && typeof e[3] === "string") {
    return { at: e[0], kind: "request", visitor: e[1].slice(0, 40), load: e[2] as LoadMode, headers: e[3] };
  }
  throw new Error("bad event");
}

const SECRET_NAME = /^(cookie|set-cookie|authorization|proxy-authorization)$|token|secret|session|api-?key|password|credential|signature|csrf|xsrf|jwt/i;
const SECRET_VALUE = /\beyJ[\w-]{8,}\.[\w-]+\.[\w-]*|\b(bearer|basic)\s+\S{6,}|\b(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|AIza)[\w-]{10,}|[?&;](x-amz-signature|x-amz-credential|x-amz-security-token|signature|sig|token|access_token|api_?key|key)=[^&\s"]+/i;

const isSecret = (name: string, value: string) => value !== "" && (SECRET_NAME.test(name) || SECRET_VALUE.test(value));

const texts = (s: Scenario) => [s.response, ...s.events.flatMap((e) => (e.kind === "request" ? [e.headers] : []))];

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
  return {
    ...s,
    response: clean(s.response),
    events: s.events.map((e) => (e.kind === "request" ? { ...e, headers: clean(e.headers) } : e)),
  };
}
