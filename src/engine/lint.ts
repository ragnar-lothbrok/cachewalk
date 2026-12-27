import { formatDuration } from "./duration.ts";
import { get, has, parseCacheControl, parseMessage, parseTargeted, seconds, splitList } from "./headers.ts";
import { type Reason, freshness, mayStore, policyFor, staleForbidden, varyNames } from "./policy.ts";
import { RULES } from "./rules.ts";
import { type Scenario, clockStart } from "./simulate.ts";

export interface Warning extends Reason {
  id: string;
  severity: "danger" | "warning" | "info";
  title: string;
}

const KNOWN = new Set([
  "max-age", "s-maxage", "no-cache", "no-store", "private", "public", "must-revalidate", "proxy-revalidate",
  "immutable", "stale-while-revalidate", "stale-if-error", "no-transform", "must-understand",
]);

/** Request headers with so many possible values that a cache rarely sees the same one twice. */
const WIDE: Record<string, string> = {
  "user-agent": "almost every browser version sends a different User-Agent",
  cookie: "almost every visitor sends different cookies",
  referer: "it changes with every page that links here",
  "x-forwarded-for": "it is different for every visitor's address",
  "accept-language": "browsers send long lists with many combinations, so consider a separate URL per language",
  authorization: "every signed-in visitor sends a different value",
};

const HOUR = 3600;

/** Common mistakes that can be seen from the headers alone. */
export function lint(scenario: Scenario): Warning[] {
  const { status = 200, headers, problems } = parseMessage(scenario.response);
  const out: Warning[] = [];
  const add = (severity: Warning["severity"], id: string, title: string, text: string, rule: Warning["rule"]) =>
    out.push({ severity, id, title, text, rule });

  const res = { status, headers };
  const now = clockStart(scenario);
  const cc = parseCacheControl(get(headers, "cache-control"));
  const cdnValue = get(headers, "cdn-cache-control");
  const edge = policyFor("shared", headers);
  const browserLife = freshness("private", res, now);
  const edgeLife = freshness("shared", res, now);
  const sharedStores = mayStore("shared", [], res).store;
  const browserStores = mayStore("private", [], res).store;
  const requests = scenario.events.filter((e) => e.kind === "request").map((e) => parseMessage(e.headers).headers);

  for (const p of problems) add("warning", "unreadable", "Line skipped", p, RULES.cacheControl);

  // Personal pages and cookies in a shared cache.
  if (scenario.personal && sharedStores) {
    const split = varyNames(headers).some((n) => ["cookie", "authorization", "*"].includes(n));
    if (split) {
      add("warning", "personal-shared", "Personal page kept in the CDN", "Only Vary keeps visitors apart here. That works until a request arrives without the header it names. private is the safer choice.", RULES.private);
    } else {
      add("danger", "personal-shared", "Personal page may be shared between visitors", "You marked this page as different per visitor, but nothing stops a shared cache from keeping it. Add private, or no-store if browsers should not keep it either.", RULES.private);
    }
  } else if (!scenario.personal && sharedStores && !cc.has("public") && requests.some((h) => has(h, "cookie"))) {
    add("info", "cookie-request", "Requests carry cookies", "A Cookie header does not stop a shared cache from storing the response. If the page changes with the cookie, mark it private.", RULES.store);
  }
  if (has(headers, "set-cookie") && sharedStores) {
    add("danger", "set-cookie", "Set-Cookie on a response the CDN may store", "Set-Cookie does not prevent caching, so one visitor's cookie can be sent to others. Add private or no-store, or drop the cookie from cacheable responses.", RULES.setCookie);
  }

  if (edge.field === "CDN-Cache-Control" && sharedStores && (cc.has("private") || cc.has("no-store"))) {
    add("info", "cdn-override", `CDN-Cache-Control overrides ${cc.has("no-store") ? "no-store" : "private"} for the CDN`, "A CDN that supports this field ignores Cache-Control, so it may keep the response. Put private or no-store in CDN-Cache-Control as well if it should not.", RULES.targeted);
  }

  // Vary.
  const vary = varyNames(headers);
  if (vary.includes("*")) {
    add("warning", "vary-star", "Vary: * turns off reuse", "A stored response with Vary: * never matches another request. If that is the goal, no-store says it more clearly.", RULES.vary);
  }
  for (const name of vary) {
    if (WIDE[name] && (sharedStores || browserStores)) {
      add("warning", "vary-wide", `Vary: ${name} splits the cache a lot`, `The cache keeps a separate copy per value, and ${WIDE[name]}. Expect few hits.`, RULES.vary);
    }
  }

  // no-cache, no-store and lifetimes.
  if (cc.has("no-cache") && !cc.has("no-store")) {
    add(scenario.personal && !cc.has("private") ? "warning" : "info", "no-cache", "no-cache still stores the response", "It means “check before every use”, not “do not keep”. Use no-store if no copy may be kept.", RULES.noCache);
  }
  if (cc.has("no-store")) {
    const ignored = [...cc.keys()].filter((n) => ["max-age", "s-maxage", "public", "immutable", "stale-while-revalidate", "stale-if-error"].includes(n));
    if (ignored.length) add("warning", "no-store-conflict", "no-store cancels the other directives", `${ignored.join(", ")} ${ignored.length > 1 ? "have" : "has"} no effect next to no-store.`, RULES.noStore);
  }
  if (cc.has("private") && (cc.has("s-maxage") || cc.has("public"))) {
    add("warning", "private-conflict", "private conflicts with a shared-cache directive", `${["public", "s-maxage"].filter((n) => cc.has(n)).join(" and ")} is for shared caches, which private keeps out.`, RULES.private);
  }
  for (const [field, d] of [["Cache-Control", cc], ["CDN-Cache-Control", parseTargeted(cdnValue)]] as const) {
    for (const name of ["max-age", "s-maxage", "stale-while-revalidate", "stale-if-error"]) {
      if (d && Number.isNaN(seconds(d, name))) {
        add("warning", "bad-number", `${name} in ${field} is not usable`, `It needs a whole number of seconds.${name.endsWith("age") ? " Caches are encouraged to treat the response as already stale." : " It is ignored here."}`, RULES.lifetime);
      }
    }
    for (const name of d?.keys() ?? []) {
      if (!KNOWN.has(name)) add("info", "unknown-directive", `${field} has an unknown directive: ${name.slice(0, 40)}`, "Caches ignore directives they do not know. Check the spelling, and separate directives with commas.", RULES.extensions);
    }
  }

  const html = /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(get(headers, "content-type") ?? "");
  if (html && browserStores && !cc.has("no-cache") && browserLife.seconds >= HOUR) {
    add("warning", "long-html", `HTML stays in browsers for ${formatDuration(browserLife.seconds)}`, "You cannot clear a visitor's browser cache, so they keep the old page, and the old asset links in it, until this runs out. Use no-cache or a short max-age for HTML, with a longer lifetime on the CDN if you can purge it.", browserLife.rule);
  }
  if (browserStores && browserLife.source === "heuristic" && !cc.has("no-cache")) {
    add("warning", "heuristic", "No lifetime was sent, so caches guess one", `There is no max-age or Expires. With a 10% guess the browser would reuse this for ${formatDuration(browserLife.seconds)}. Send an explicit lifetime.`, RULES.heuristic);
  }
  if (browserStores && !has(headers, "etag") && !has(headers, "last-modified") && !cc.has("immutable")) {
    add("info", "no-validator", "No ETag or Last-Modified", "A cache has nothing to check a stale copy with, so it downloads the full response again each time.", RULES.validate);
  }
  const etag = get(headers, "etag");
  if (etag && !/^(W\/)?"[^"\s]*"$/.test(etag)) {
    add("warning", "bad-etag", "ETag is not in quotes", 'The value must look like "abc" or W/"abc". Some caches ignore it otherwise.', RULES.etag);
  }

  // Stale serving that cannot happen.
  if (scenario.cdn && sharedStores) {
    const blocked = staleForbidden("shared", edge.directives);
    const wanted = ["stale-while-revalidate", "stale-if-error"].filter((n) => seconds(edge.directives, n));
    if (blocked && wanted.length) {
      add("warning", "stale-blocked", `${blocked.text} stops the CDN serving stale copies`, `${wanted.join(" and ")} ${wanted.length > 1 ? "have" : "has"} no effect in a shared cache that follows the standard.${blocked.text === "s-maxage" ? " Put the CDN lifetime in CDN-Cache-Control: max-age instead." : ""}`, blocked.rule);
    }
  }
  if (cc.has("immutable") && !browserLife.seconds) {
    add("info", "immutable-alone", "immutable needs a lifetime", "It only applies while the response is fresh, so it does nothing without a max-age.", RULES.immutable);
  }

  // Age and CDN fields.
  if (scenario.cdn && sharedStores && browserLife.seconds > 0 && edgeLife.seconds > browserLife.seconds && !cc.has("no-cache")) {
    add("info", "age-penalty", "Time in the CDN uses up the browser's lifetime", `The CDN keeps this for ${formatDuration(edgeLife.seconds)} and browsers for ${formatDuration(browserLife.seconds)}, counted from when the origin sent it. A copy that is older than that when it leaves the CDN reaches the browser already stale.`, RULES.targetedFreshness);
  }
  if (cdnValue !== undefined && !parseTargeted(cdnValue)) {
    add("warning", "bad-cdn-field", "CDN-Cache-Control is ignored", "It is empty or not valid. This field has stricter syntax than Cache-Control: names must be lowercase and separated by commas.", RULES.targetedSyntax);
  }
  if (has(headers, "age")) {
    add("info", "age-present", "The pasted headers include Age", "They came through a cache. Every response from the origin is treated as already that old. Remove Age and any changes your CDN makes to see the origin's own headers.", RULES.ageHeader);
  }
  if (splitList(get(headers, "pragma") ?? "").some((v) => v.toLowerCase() === "no-cache") && !cc.size) {
    add("warning", "pragma", "Pragma does nothing in a response", "It was only ever defined for requests, and it is deprecated. Use Cache-Control.", RULES.pragma);
  }
  const rank = { danger: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

const DAY = 86400;

/** Mistakes in the headers of the file that the page loads, and in how it is released. */
export function lintAsset(scenario: Scenario): Warning[] {
  const asset = scenario.asset;
  if (!asset) return [];
  const own = lint({ ...scenario, response: asset.response, personal: false, asset: undefined, compareWith: undefined });
  const out: Warning[] = [];
  const add = (severity: Warning["severity"], id: string, title: string, text: string, rule: Warning["rule"]) =>
    out.push({ severity, id, title, text, rule });

  const { status = 200, headers } = parseMessage(asset.response);
  const res = { status, headers };
  const cc = parseCacheControl(get(headers, "cache-control"));
  const life = freshness("private", res, clockStart({ ...scenario, response: asset.response }));
  const stored = mayStore("private", [], res).store && !cc.has("no-cache");

  if (asset.naming === "fixed" && stored && life.seconds >= HOUR) {
    add("warning", "asset-fixed-long", `The file keeps its name, and browsers hold it for ${formatDuration(life.seconds)}`, "After a release, a visitor can get the new page with the old file until this runs out, and you cannot clear their browser. Give every release a new file name, or use no-cache for this file.", life.rule);
  }
  if (asset.naming === "hashed" && !asset.keepOld) {
    add("warning", "asset-old-removed", "Old files are removed at release", "A page from before the release, still held by a browser or the CDN, asks for a file that is gone. Keep old files for at least as long as a copy of the page can live.", RULES.fresh);
  }
  if (asset.naming === "hashed" && (!stored || life.seconds < DAY)) {
    add("info", "asset-hashed-short", "A file with a new name per release can be kept much longer", "Its content never changes under the same name, so a long lifetime such as max-age=31536000 with immutable is safe and saves requests.", RULES.immutable);
  }
  const rank = { danger: 0, warning: 1, info: 2 };
  return [...out, ...own].sort((a, b) => rank[a.severity] - rank[b.severity]);
}
