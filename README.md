# cachewalk

cachewalk shows what a browser cache and a CDN cache do with an HTTP response over time, and why. It is for developers who choose `Cache-Control` headers, for people looking into reports such as "users still see the old page", and for anyone learning how HTTP caching works.

**[Open the app](https://ragnar-lothbrok.github.io/cachewalk/)** · [Docs and engine reference](docs/index.html) · [Contributing](CONTRIBUTING.md)

Paste response headers, set up a timeline of requests, and play it. For each request you see:

- what the browser cache and the CDN cache did: hit, miss, stale, revalidated (304), bypassed or error
- how old the stored copy was, and how long it was allowed to live
- which version of the page the visitor saw, and whether it was out of date
- the rule that decided it, with a link to the RFC section

![cachewalk showing a logged-in page leaking to a second visitor through the CDN](docs/screenshot.png)

## Features

- **Two caches.** A private browser cache per visitor and one shared CDN cache, which you can switch off.
- **A timeline you control.** Requests by named visitors as a normal load, a reload or a hard reload, each with request headers of its own. The page can change on the origin, the origin can fail, stop answering and recover, and the CDN can be purged.
- **A reason for every step.** Each step has a sentence of explanation and a link to the section of RFC 9111, 9110, 5861, 8246 or 9213 that decided it.
- **Warnings about common mistakes.** 22 checks, among them personal pages that a shared cache may keep, `Set-Cookie` on cacheable responses, `no-cache` mistaken for `no-store`, HTML kept in browsers for hours, and `Vary` on headers that split the cache too much. The [engine reference](docs/engine.html) lists them all.
- **Nine examples.** Hashed assets, HTML pages, an API with stale serving, logged-in pages done right and wrong, `CDN-Cache-Control`, `Vary`, and a response with no caching headers.
- **Share links.** The whole set-up is kept in the address after `#`. The app offers to remove cookies and tokens before it copies the link.
- **Vendor notes.** A list of places where Cloudflare, Fastly and Amazon CloudFront say they differ from the standard, each linked to the vendor's documentation.
- **An engine you can use in code.** The rules are a TypeScript module with no dependencies and no page code.
- Works on narrow screens and follows the light or dark setting of the device.

## Requirements

- To use the app: a current browser. It was checked in Chrome. The styles use `light-dark()`, which browsers support from 2024 on.
- To run or change it: Node.js 22.18 or later in the 22 line, any 24, or 26 and later, with npm. The test runner does not support 23 or 25.

There is no server, database or account.

## Quick start

The quickest way is the [live page](https://ragnar-lothbrok.github.io/cachewalk/). Pick an example, then change it. Everything runs in your browser and nothing you paste is sent anywhere.

To run it yourself:

```sh
git clone https://github.com/ragnar-lothbrok/cachewalk.git
cd cachewalk
npm ci
npm run dev
```

`npm run dev` prints the address to open. The docs pages are at `docs/` under that address.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the page with live reload |
| `npm test` | Runs all the tests |
| `npm run typecheck` | Checks the types |
| `npm run build` | Checks the types, then writes the app and the docs pages to `dist/` |
| `npm run preview` | Serves `dist/` as the published site would look |
| `npm run example` | Runs the worked example below |

## Configuration

There is nothing to configure: no environment variables, keys or settings files. The choices you make in the page (the four tick boxes and the timeline) are part of the scenario and travel with a share link.

## Timeline events

Each step in the timeline is a request or something that happens to the origin or the CDN. Times count from the start, and steps are played in time order.

| In the page | `kind` in code | What it does |
| --- | --- | --- |
| A visitor's request | `request` | Takes a `visitor`, request `headers`, and a `load`: `normal`, `reload` or `hard` |
| The page changes on the origin | `change` | The origin serves the next version, with a new `ETag` and `Last-Modified` if you gave it those headers |
| The origin starts returning 503 | `fail` | Every request that reaches the origin gets a 503, until `recover` |
| The origin stops answering | `down` | Nothing answers at the origin, until `recover`. The CDN reports this as 504 |
| The origin works again | `recover` | Ends `fail` or `down` |
| The CDN cache is purged | `purge` | Empties the CDN cache. Browsers keep their copies |

Each visitor has a separate browser cache. All visitors share the CDN cache.

## Use the engine in code

The engine in [`src/engine`](src/engine) is plain TypeScript with no dependencies and no page code. It is not published to npm, so copy the folder or import it from a clone. The Node.js versions above run it directly, without a build step.

`simulate(scenario)` returns one result per event, with what each cache did, the reason and the rule. `lint(scenario)` returns warnings about the headers. The [engine reference](docs/engine.html) describes every field, every warning and the share link format.

### Worked example

An HTML page may be kept for an hour, and for a day longer if the origin fails. This is [`examples/timeline.ts`](examples/timeline.ts):

```ts
import { type Scenario, formatDuration, lint, simulate } from "../src/engine/index.ts";

const MINUTE = 60;
const HOUR = 3600;

const visit = (at: number, visitor: string) =>
  ({ at, kind: "request", visitor, load: "normal", headers: "" }) as const;

const scenario: Scenario = {
  response: [
    "Content-Type: text/html",
    "Cache-Control: max-age=3600, stale-if-error=86400",
    'ETag: "home"',
  ].join("\n"),
  personal: false, // is the page different for each visitor?
  cdn: true, // is there a CDN in front of the origin?
  cdnObeysRequests: false, // does the CDN act on Cache-Control from browsers?
  staleWhenDisconnected: false, // may caches serve stale copies when nothing answers?
  start: 1767603600, // clock at time 0, used when the headers have no Date
  events: [
    visit(0, "Asha"),
    { at: 10 * MINUTE, kind: "change" }, // the page becomes version 2
    visit(20 * MINUTE, "Ben"),
    { at: 30 * MINUTE, kind: "purge" }, // the CDN drops its copies
    visit(40 * MINUTE, "Asha"),
    { at: 2 * HOUR, kind: "fail" }, // the origin answers 503
    visit(2 * HOUR + 10 * MINUTE, "Asha"),
    { at: 3 * HOUR, kind: "down" }, // the origin does not answer at all
    visit(3 * HOUR + 10 * MINUTE, "Chen"),
    { at: 4 * HOUR, kind: "recover" }, // the origin works again
    visit(4 * HOUR + 10 * MINUTE, "Asha"),
  ],
};

for (const w of lint(scenario)) console.log(`${w.severity}: ${w.title} (${w.rule.label})`);

for (const r of simulate(scenario)) {
  if (r.kind !== "request") {
    console.log(`\n${formatDuration(r.at)}: ${r.kind}`);
    continue;
  }
  const saw = r.seen.version ? `version ${r.seen.version}` : `error ${r.seen.status}`;
  console.log(`\n${formatDuration(r.at)}: ${r.visitor} saw ${saw}${r.seen.outdated ? " (out of date)" : ""}`);
  for (const s of r.steps) console.log(`  ${s.cache} ${s.outcome}: ${s.text} [${s.rule.label}]`);
}
```

Run it with `npm run example`. The first line of output comes from `lint` and the rest from `simulate`:

```text
warning: HTML stays in browsers for 1 h (RFC 9111 §5.2.2.1)

0 s: Asha saw version 1
  browser miss: Nothing is stored yet. [RFC 9111 §4]
  cdn miss: Nothing is stored yet. [RFC 9111 §4]

10 min: change

20 min: Ben saw version 1 (out of date)
  browser miss: Nothing is stored yet. [RFC 9111 §4]
  cdn hit: Fresh: the copy is 20 min old and its lifetime is 1 h (max-age=3600). [RFC 9111 §5.2.2.1]

30 min: purge

40 min: Asha saw version 1 (out of date)
  browser hit: Fresh: the copy is 40 min old and its lifetime is 1 h (max-age=3600). [RFC 9111 §5.2.2.1]

2 h: fail

2 h 10 min: Asha saw version 1 (out of date)
  browser stale: The copy was stale for 1 h 10 min and the answer was 503. stale-if-error allows 1 d, so the old copy is served. [RFC 5861 §4]
  cdn error: Nothing is stored yet. The answer was 503. [RFC 9111 §4]

3 h: down

3 h 10 min: Chen saw error 504
  browser error: Nothing is stored yet. The answer was 504. [RFC 9111 §4]
  cdn error: Nothing is stored yet. Nothing answered. The CDN reports this as 504. [RFC 9111 §4]

4 h: recover

4 h 10 min: Asha saw version 2
  browser miss: Stale: the copy is 4 h 10 min old and its lifetime is 1 h (max-age=3600). It no longer matches, so a full new copy came back. [RFC 9111 §4.2]
  cdn miss: Nothing is stored yet. [RFC 9111 §4]
```

Three things to notice:

- Purging the CDN at 30 minutes did not help Asha. Their browser still had the old page and did not ask.
- During the outage Asha got the old page through `stale-if-error`. Chen had no copy, so Chen got an error.
- The CDN could not help during the outage, because the purge had emptied it.

## What is modelled

| Topic | Standard |
| --- | --- |
| Storing, reuse, freshness, age, heuristic freshness, `Vary`, `Authorization` | RFC 9111 §3 to §4.2 |
| `max-age`, `s-maxage`, `no-cache`, `no-store`, `private`, `public`, `must-revalidate`, `proxy-revalidate` | RFC 9111 §5.2.2 |
| Request directives `max-age`, `max-stale`, `min-fresh`, `no-cache`, `no-store` | RFC 9111 §5.2.1 |
| Validation with `ETag` and `Last-Modified`, and updating a stored copy from a 304 | RFC 9111 §4.3, RFC 9110 §13 |
| `stale-while-revalidate`, `stale-if-error` | RFC 5861 |
| `immutable` | RFC 8246 |
| `CDN-Cache-Control`, including its stricter syntax | RFC 9213 |

Where the standard leaves a choice, this is what cachewalk does:

- **Guessed lifetimes** are 10% of the time since `Last-Modified`, the fraction that RFC 9111 gives as typical. Without `Last-Modified` the guess is zero.
- **A reload** sends `Cache-Control: max-age=0` and checks the stored copy. **A hard reload** skips the browser cache and sends `Cache-Control: no-cache`.
- **The CDN ignores request directives** unless you tick the box. The standard makes them advisory.
- **A cache that cannot reach the origin** returns an error unless `stale-if-error` applies or you tick the box. The standard allows a stale copy here but does not require it.
- **`no-cache="field"` and `private="field"`** are treated like the plain form, which the RFC notes is common.

The origin is made up from your headers. `Date` moves with the clock, `Expires` keeps its distance from `Date`, and each change to the page gives it a new `ETag` and `Last-Modified`.

## What is simulated, not real

cachewalk never sends a request. Everything in the result comes from a model:

- **The origin** is made up from the headers you paste. It has no content, only a version number that goes up when you add a "page changes" event.
- **The browser cache and the CDN cache** are the same model of the standard with different settings. They are not a real browser or a real CDN, and no vendor's behaviour is built in.
- **Visitors** are names. Each name gets a browser cache of its own.
- **The vendor notes** are a fixed list, read from each vendor's documentation on 26 December 2026. They do not change the result.

## Limits

- This shows what the standards say. Real browsers and CDNs differ in places. The page lists some differences for Cloudflare, Fastly and CloudFront, each linked to the vendor's documentation, but does not simulate them.
- One URL and `GET` requests only. There is no invalidation after `POST`, no range requests and no `must-understand`.
- One CDN cache. Real CDNs have many locations and tiers, each with its own copy.
- The network takes no time, so requests never overlap, and caches never run out of space.
- Browsers also have a back/forward cache, a memory cache and service workers. None of them are modelled.
- Many browsers keep only one copy per URL in their cache. This keeps one per `Vary` value, as the standard allows.

## Sharing links

**Copy link** puts the whole set-up in the part of the URL after `#`, which browsers do not send to the server. Anyone who has the link can read it. If your headers seem to contain cookies, tokens or keys, cachewalk asks first and offers to remove them. The check goes by header names and common token shapes, so look over what you pasted as well.

## Project layout

| Path | What is in it |
| --- | --- |
| `src/engine/` | The caching rules: header parsing, storing and freshness, the cache, the timeline player, the warnings. No page code and no dependencies |
| `src/web/` | The page: editor and result view, examples, share links, vendor notes, styles |
| `index.html` | The page shell |
| `examples/` | The worked example, which a test runs |
| `test/` | The tests |
| `docs/` | The docs pages, as plain HTML and CSS with no build step, and the screenshot |
| `public/` | The icon |
| `.github/workflows/ci.yml` | Runs the tests and the build, then publishes `dist/` to GitHub Pages from `main` |

## Tests

`npm test` runs 88 tests in 8 files.

| File | Tests | What it covers |
| --- | --- | --- |
| `test/parsing.test.ts` | 12 | Reading pasted headers, `Cache-Control`, `CDN-Cache-Control`, dates, entity tags, durations |
| `test/policy.test.ts` | 15 | Freshness lifetime, what may be stored, the age calculation |
| `test/timeline.test.ts` | 34 | Whole timelines: each directive, `Vary`, checking copies, stale serving, failures, who sees what |
| `test/lint.test.ts` | 9 | The warnings |
| `test/web.test.ts` | 10 | Share links, removal of private values, the examples in the page |
| `test/crosscheck.test.ts` | 1 | A comparison with another library, described below |
| `test/readme.test.ts` | 1 | Runs the worked example and checks that this README shows its code and output |
| `test/docs.test.ts` | 6 | Checks the docs pages against the code: every warning, field and event is listed, the share link example opens, and links exist |

Tests of the caching rules name the RFC section they cover. The rest cover the page examples, share links, removal of private values and input parsing, where no RFC section applies, and a few combined timelines and header warnings.

The comparison test checks the engine against [http-cache-semantics](https://github.com/kornelski/http-cache-semantics) over a grid of responses. The two differ in seven known ways, listed with reasons in [`test/crosscheck.test.ts`](test/crosscheck.test.ts), and any new difference fails the test.

There is no automated browser test. The page is checked by hand at desktop and phone width before a release.

## Contributing

Bug reports and changes are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the set-up, the conventions and what a reviewer looks for.

## Licence

[MIT](LICENSE)
