# cachewalk

See how a browser cache and a CDN cache treat an HTTP response over time, and why.

**[Open cachewalk](https://ragnar-lothbrok.github.io/cachewalk/)**

Paste response headers, set up a timeline of requests, and play it. For each request you see:

- what the browser cache and the CDN cache did: hit, miss, stale, revalidated (304) or bypassed
- how old the stored copy was, and how long it was allowed to live
- which version of the page the visitor saw, and whether it was out of date
- the rule that decided it, with a link to the RFC section

It also warns about common mistakes, such as a logged-in page that a CDN may keep, or HTML that stays in browsers for a day.

![cachewalk showing a logged-in page leaking to a second visitor through the CDN](docs/screenshot.png)

## Quick start

The quickest way is the [live page](https://ragnar-lothbrok.github.io/cachewalk/). Pick an example, then change it. Everything runs in your browser and nothing you paste is sent anywhere.

To run it yourself you need Node.js 22.18 or later in the 22 line, any 24, or 26 and later. The test runner does not support 23 or 25.

```sh
git clone https://github.com/ragnar-lothbrok/cachewalk.git
cd cachewalk
npm ci
npm run dev
```

`npm run dev` prints the address to open. `npm test` runs the tests, and `npm run build` writes a static site to `dist/`.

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

The engine in [`src/engine`](src/engine) is plain TypeScript with no dependencies and no UI code. It is not published to npm, so copy the folder or import it from a clone. The Node.js versions above run it directly, without a build step.

`simulate(scenario)` returns one result per event, with what each cache did, the reason and the rule. `lint(scenario)` returns warnings about the headers.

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

## Limits

- This shows what the standards say. Real browsers and CDNs differ in places. The page lists some differences for Cloudflare, Fastly and CloudFront, each linked to the vendor's documentation, but does not simulate them.
- One URL and `GET` requests only. There is no invalidation after `POST`, no range requests and no `must-understand`.
- One CDN cache. Real CDNs have many locations and tiers, each with its own copy.
- The network takes no time, so requests never overlap, and caches never run out of space.
- Browsers also have a back/forward cache, a memory cache and service workers. None of them are modelled.
- Many browsers keep only one copy per URL in their cache. This keeps one per `Vary` value, as the standard allows.

## Sharing links

**Copy link** puts the whole set-up in the part of the URL after `#`, which browsers do not send to the server. Anyone who has the link can read it. If your headers seem to contain cookies, tokens or keys, cachewalk asks first and offers to remove them. The check goes by header names and common token shapes, so look over what you pasted as well.

## Tests

Tests of the caching rules name the RFC section they cover. The rest cover the page examples, share links, removal of private values and input parsing, where no RFC section applies, and a few combined timelines and header warnings. One test runs the worked example above and checks that this README shows its code and output.

Another compares the engine with [http-cache-semantics](https://github.com/kornelski/http-cache-semantics) over a grid of responses. The two differ in seven known ways, listed with reasons in [`test/crosscheck.test.ts`](test/crosscheck.test.ts), and any new difference fails the test.

## Licence

[MIT](LICENSE)
