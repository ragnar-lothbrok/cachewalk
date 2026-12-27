import type { LoadMode, Scenario, TimelineEvent } from "../engine/index.ts";

const M = 60, H = 3600, D = 86400;
const START = Date.UTC(2026, 0, 5, 9, 0, 0) / 1000;

const visit = (at: number, visitor: string, load: LoadMode = "normal", headers = ""): TimelineEvent => ({ at, kind: "request", visitor, load, headers });
const via = (location: string, at: number, visitor: string, load: LoadMode = "normal"): TimelineEvent => ({ at, kind: "request", visitor, load, headers: "", location });
const origin = (at: number, kind: "change" | "fail" | "down" | "recover" | "purge"): TimelineEvent => ({ at, kind });

export interface Preset {
  name: string;
  about: string;
  scenario: Scenario;
}

const preset = (name: string, about: string, response: string[], events: TimelineEvent[], extra: Partial<Scenario> = {}): Preset => ({
  name,
  about,
  scenario: { response: response.join("\n"), events, personal: false, cdn: true, cdnObeysRequests: false, staleWhenDisconnected: false, start: START, ...extra },
});

export const PRESETS: Preset[] = [
  preset(
    "HTML page, checked every time",
    "The browser and the CDN both keep a copy, but ask before using it. A change shows up on the next visit, and an unchanged page costs only a small 304.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: no-cache", 'ETag: "home-7f3a"'],
    [visit(0, "Asha"), visit(2 * M, "Asha"), visit(5 * M, "Ben"), origin(10 * M, "change"), visit(11 * M, "Asha")],
  ),
  preset(
    "Hashed asset",
    "For files such as app.3f9c1d.js, where new content gets a new file name. Copies are kept for a year, and a reload does not check them again.",
    ["HTTP/2 200", "Content-Type: text/javascript", "Cache-Control: public, max-age=31536000, immutable", 'ETag: "3f9c1d"'],
    [visit(0, "Asha"), visit(H, "Asha"), visit(2 * H, "Asha", "reload"), visit(3 * D, "Ben"), visit(3 * D + M, "Ben", "hard")],
  ),
  preset(
    "HTML with a long max-age (mistake)",
    "The page is kept for a day, so visitors do not see the new release. Purging the CDN helps new visitors, but Asha's browser never asks.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=86400", 'ETag: "home-7f3a"'],
    [visit(0, "Asha"), origin(H, "change"), visit(H + M, "Ben"), origin(2 * H, "purge"), visit(2 * H + M, "Chen"), visit(3 * H, "Asha"), visit(D, "Asha")],
  ),
  preset(
    "API with stale serving",
    "Fresh for a minute, then served stale while it refreshes in the background. If the origin fails, the old answer can be used for another day.",
    ["HTTP/2 200", "Content-Type: application/json", "Cache-Control: public, max-age=60, stale-while-revalidate=300, stale-if-error=86400", 'ETag: "prices-1"'],
    [visit(0, "Asha"), visit(30, "Ben"), origin(M, "change"), visit(2 * M, "Asha"), visit(2 * M + 10, "Asha"), origin(10 * M, "fail"), visit(20 * M, "Ben"), origin(30 * M, "recover"), visit(40 * M, "Ben")],
  ),
  preset(
    "Logged-in page",
    "private keeps the page out of the CDN, and no-cache makes the browser check it each time. Each visitor only gets their own page.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: private, no-cache", 'ETag: "account-1"'],
    [visit(0, "Asha", "normal", "Cookie: sid=asha-demo"), visit(M, "Ben", "normal", "Cookie: sid=ben-demo"), visit(2 * M, "Asha", "normal", "Cookie: sid=asha-demo")],
    { personal: true },
  ),
  preset(
    "Logged-in page in a shared cache (mistake)",
    "The page and its cookie are kept by the CDN for five minutes, so Ben gets Asha's account page. A Cookie header does not stop this.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=300", "Set-Cookie: sid=asha-demo; HttpOnly; Secure"],
    [visit(0, "Asha", "normal", "Cookie: sid=asha-demo"), visit(M, "Ben", "normal", "Cookie: sid=ben-demo"), visit(10 * M, "Ben", "normal", "Cookie: sid=ben-demo")],
    { personal: true },
  ),
  preset(
    "Long on the CDN, short in browsers",
    "CDN-Cache-Control gives the CDN a day and browsers a minute. Watch the age: a copy that has sat in the CDN for an hour reaches the browser already stale, so each visit checks again.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=60", "CDN-Cache-Control: max-age=86400", 'ETag: "guide-12"'],
    [visit(0, "Asha"), visit(30, "Asha"), visit(H, "Ben"), visit(H + 10, "Ben"), origin(2 * H, "change"), origin(2 * H, "purge"), visit(2 * H + M, "Ben")],
  ),
  preset(
    "One URL, two languages",
    "Vary: Accept-Language makes the cache keep one copy per language list. Dana sends a slightly different list and gets a copy of their own.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=600", "Vary: Accept-Language", 'ETag: "welcome-3"'],
    [visit(0, "Asha", "normal", "Accept-Language: en"), visit(M, "Ben", "normal", "Accept-Language: fr"), visit(2 * M, "Chen", "normal", "Accept-Language: en"), visit(3 * M, "Dana", "normal", "Accept-Language: en-GB, en;q=0.8")],
  ),
  preset(
    "No caching headers at all",
    "Nothing says how long to keep the page, so caches may guess. With the common 10% rule, a page last changed 20 days ago is reused for two days.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Last-Modified: Tue, 16 Dec 2025 09:00:00 GMT"],
    [visit(0, "Asha"), origin(H, "change"), visit(D, "Asha"), visit(D, "Ben"), visit(3 * D, "Asha")],
  ),
  preset(
    "Release with a file that keeps its name (mistake)",
    "The page is checked on every visit, but app.js is kept for a day. After the release Asha gets the new page with the old script, and so does Ben, because the CDN still holds the old file.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: no-cache", 'ETag: "home-7f3a"'],
    [visit(0, "Asha"), origin(H, "change"), visit(H + M, "Asha"), visit(H + 2 * M, "Ben"), visit(H + 3 * M, "Asha", "hard")],
    { asset: { response: ["HTTP/2 200", "Content-Type: text/javascript", "Cache-Control: max-age=86400", 'ETag: "app-1"'].join("\n"), naming: "fixed", keepOld: true } },
  ),
  preset(
    "Release with a new file name each time",
    "Every release gets its own file name, and old files stay on the origin. Whichever version of the page a visitor has, the script that belongs to it can be loaded.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=300", 'ETag: "home-7f3a"'],
    [visit(0, "Asha"), origin(M, "change"), visit(2 * M, "Asha"), visit(2 * M, "Ben"), visit(10 * M, "Asha")],
    { asset: { response: ["HTTP/2 200", "Content-Type: text/javascript", "Cache-Control: public, max-age=31536000, immutable"].join("\n"), naming: "hashed", keepOld: true } },
  ),
  preset(
    "Old files removed at release (mistake)",
    "The script has no lifetime, so it is checked on every visit, and the release deletes the old file. Asha's browser still holds the old page for ten minutes, and that page asks for a script that is gone.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=600", 'ETag: "home-7f3a"'],
    [visit(0, "Asha"), visit(2 * M, "Asha"), origin(3 * M, "change"), visit(4 * M, "Asha"), visit(15 * M, "Asha")],
    { asset: { response: ["HTTP/2 200", "Content-Type: text/javascript", 'ETag: "app-1"'].join("\n"), naming: "hashed", keepOld: false } },
  ),
  preset(
    "Two CDN locations",
    "Each location keeps its own copy for ten minutes, counted from when it fetched it. After the change, visitors near Mumbai get the new page eight minutes before visitors near Frankfurt.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: no-cache", "CDN-Cache-Control: max-age=600", 'ETag: "home-7f3a"'],
    [via("Mumbai", 0, "Asha"), via("Frankfurt", 8 * M, "Ben"), origin(9 * M, "change"), via("Mumbai", 11 * M, "Asha"), via("Frankfurt", 11 * M, "Ben"), via("Frankfurt", 19 * M, "Ben")],
  ),
  preset(
    "CDN with a shield",
    "A second CDN layer sits in front of the origin. Frankfurt has no copy yet, but the shield does, so the origin is asked once for both locations. The copy arrives with its age, so both run out together.",
    ["HTTP/2 200", "Content-Type: text/html; charset=utf-8", "Cache-Control: max-age=60", "CDN-Cache-Control: max-age=600", 'ETag: "home-7f3a"'],
    [via("Mumbai", 0, "Asha"), via("Frankfurt", 4 * M, "Ben"), via("Frankfurt", 9 * M, "Chen"), via("Frankfurt", 11 * M, "Ben")],
    { shield: true },
  ),
];
