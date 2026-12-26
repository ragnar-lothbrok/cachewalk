export type HeaderList = [name: string, value: string][];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const has = (h: HeaderList, name: string) => h.some(([n]) => same(n, name));

/** All values of a field joined with ", " (RFC 9110 §5.2), or undefined when absent. */
export function get(h: HeaderList, name: string): string | undefined {
  const values = h.filter(([n]) => same(n, name)).map(([, v]) => v);
  return values.length ? values.join(", ") : undefined;
}

export const without = (h: HeaderList, ...names: string[]): HeaderList =>
  h.filter(([n]) => !names.some((x) => same(n, x)));

export const only = (h: HeaderList, ...names: string[]): HeaderList =>
  h.filter(([n]) => names.some((x) => same(n, x)));

export const withHeader = (h: HeaderList, name: string, value: string): HeaderList => [
  ...without(h, name),
  [name, value],
];

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export interface ParsedMessage {
  status?: number;
  headers: HeaderList;
  problems: string[];
}

/** Reads headers pasted from curl, dev tools or a config file. A status line is optional. */
export function parseMessage(text: string): ParsedMessage {
  const headers: HeaderList = [];
  const problems: string[] = [];
  let status: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    // `curl -v` prefixes response lines with "< ".
    const line = raw.replace(/^<\s/, "");
    if (!line.trim()) continue;
    const start = /^\s*HTTP\/[\d.]+\s+(\d{3})\b/i.exec(line);
    if (start) {
      status = Number(start[1]);
      continue;
    }
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim();
    if (colon < 1 || !TOKEN.test(name)) {
      problems.push(`Could not read this line, so it was skipped: ${line.trim().slice(0, 80)}`);
      continue;
    }
    headers.push([name, line.slice(colon + 1).trim()]);
  }
  return { status, headers, problems };
}

/** Splits on commas that are not inside a quoted string. */
export function splitList(value: string): string[] {
  const out: string[] = [];
  let part = "";
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted && c === "\\") {
      part += c + (value[++i] ?? "");
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (c === "," && !quoted) {
      out.push(part);
      part = "";
    } else part += c;
  }
  out.push(part);
  return out.map((p) => p.trim()).filter(Boolean);
}

/** A directive's value: a string, or true when it has no argument. */
export type Directives = Map<string, string | true>;

/** Cache-Control, RFC 9111 §5.2. The first of any repeated directive wins (§4.2.1). */
export function parseCacheControl(value: string | undefined): Directives {
  const out: Directives = new Map();
  for (const part of splitList(value ?? "")) {
    const eq = part.indexOf("=");
    const name = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    if (!name || out.has(name)) continue;
    let arg = eq < 0 ? "" : part.slice(eq + 1).trim();
    if (/^".*"$/.test(arg)) arg = arg.slice(1, -1).replace(/\\(.)/g, "$1");
    out.set(name, eq < 0 ? true : arg);
  }
  return out;
}

/**
 * A targeted field such as CDN-Cache-Control, which is a Structured Fields Dictionary
 * (RFC 9213 §2.1). Returns undefined when it is empty or malformed, because the whole
 * field must then be ignored. Inner lists and byte sequences have no meaning for any
 * cache directive, so a member that uses one is dropped by `asDirective`.
 */
export function parseTargeted(value: string | undefined): Directives | undefined {
  if (value === undefined) return undefined;
  let rest = value.replace(/^ +| +$/g, "");
  if (!rest) return undefined;
  const out: Directives = new Map();
  const take = (re: RegExp): string | undefined => {
    const m = re.exec(rest);
    if (!m) return undefined;
    rest = rest.slice(m[0].length);
    return m[0];
  };
  const KEY = /^[a-z*][a-z0-9_\-.*]*/;
  const item = (): { kind: string; text: string } | undefined => {
    let t: string | undefined;
    if ((t = take(/^"(?:[ !#-[\]-~]|\\["\\])*"/))) {
      return { kind: "string", text: t.slice(1, -1).replace(/\\(.)/g, "$1") };
    }
    if ((t = take(/^-?\d{1,12}\.\d{1,3}(?![\d.])/))) return { kind: "decimal", text: t };
    if ((t = take(/^-?\d{1,15}(?![\d.])/))) return { kind: "integer", text: t };
    if ((t = take(/^\?[01]/))) return { kind: "boolean", text: t };
    if ((t = take(/^:[A-Za-z0-9+/=]*:/))) return { kind: "bytes", text: t };
    if ((t = take(/^[A-Za-z*][!#$%&'*+\-.^_`|~0-9A-Za-z:/]*/))) return { kind: "token", text: t };
    return undefined;
  };
  const params = (): boolean => {
    while (take(/^;/)) {
      take(/^ +/);
      if (!take(KEY)) return false;
      if (take(/^=/) && !item()) return false;
    }
    return true;
  };
  const innerList = (): boolean => {
    for (;;) {
      take(/^ +/);
      if (take(/^\)/)) return true;
      if (!item() || !params() || !/^[ )]/.test(rest)) return false;
    }
  };
  for (;;) {
    const key = take(KEY);
    if (!key) return undefined;
    let member: { kind: string; text: string } | undefined = { kind: "boolean", text: "?1" };
    if (take(/^=/)) {
      if (take(/^\(/)) {
        if (!innerList()) return undefined;
        member = { kind: "list", text: "" };
      } else member = item();
    }
    if (!member || !params()) return undefined;
    out.delete(key); // the last of any repeated key wins in a Dictionary
    const directive = asDirective(key, member.kind, member.text);
    if (directive !== undefined) out.set(key, directive);
    take(/^[ \t]+/);
    if (!rest) return out;
    if (!take(/^,/)) return undefined;
    take(/^[ \t]+/);
    if (!rest) return undefined; // trailing comma
  }
}

const SECONDS = new Set(["max-age", "s-maxage", "stale-while-revalidate", "stale-if-error"]);

function asDirective(key: string, kind: string, text: string): string | true | undefined {
  if (kind === "boolean") return text === "?1" ? true : undefined;
  if (kind === "bytes" || kind === "list") return undefined;
  // A wrongly typed number is kept as an invalid value, so that freshness treats it as stale.
  if (SECONDS.has(key) && kind !== "integer") return `invalid ${kind}`;
  return text;
}

/** delta-seconds, RFC 9111 §1.2.2. undefined: absent. NaN: present but not usable. */
export function seconds(d: Directives, name: string): number | undefined {
  const v = d.get(name);
  if (v === undefined) return undefined;
  return v !== true && /^\d+$/.test(v) ? Math.min(Number(v), 2 ** 31) : NaN;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** HTTP-date in any of the three formats of RFC 9110 §5.6.7, as epoch seconds. */
export function parseDate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  let y: string, mon: string, d: string, time: string;
  let m: RegExpExecArray | null;
  if ((m = /^[a-z]{3}, (\d{2}) ([a-z]{3}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/i.exec(v))) {
    [, d, mon, y, time] = m;
  } else if ((m = /^[a-z]{6,9}, (\d{2})-([a-z]{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/i.exec(v))) {
    [, d, mon, y, time] = m;
    y = String(Number(y) + (Number(y) < 70 ? 2000 : 1900));
  } else if ((m = /^[a-z]{3} ([a-z]{3}) ([ \d]\d) (\d{2}:\d{2}:\d{2}) (\d{4})$/i.exec(v))) {
    [, mon, d, time, y] = m;
  } else return undefined;
  const month = MONTHS.indexOf(mon.toLowerCase());
  const [hh, mm, ss] = time.split(":").map(Number);
  if (month < 0 || hh > 23 || mm > 59 || ss > 60) return undefined;
  const ms = Date.UTC(Number(y), month, Number(d), hh, mm, ss);
  return new Date(ms).getUTCDate() === Number(d) || ss === 60 ? ms / 1000 : undefined;
}

export const formatDate = (epochSeconds: number) => new Date(epochSeconds * 1000).toUTCString();

/** Entity tags from an ETag or If-None-Match value, with any weak prefix removed. */
const opaque = (tag: string) => tag.trim().replace(/^W\//, "");

/** Weak comparison, RFC 9110 §8.8.3.2, which If-None-Match uses. */
export const etagMatches = (ifNoneMatch: string, etag: string | undefined) =>
  ifNoneMatch.trim() === "*" ||
  (etag !== undefined && splitList(ifNoneMatch).some((t) => opaque(t) === opaque(etag)));
