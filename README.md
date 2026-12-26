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

To run it yourself you need Node.js 20.19 or later:

```sh
git clone https://github.com/ragnar-lothbrok/cachewalk.git
cd cachewalk
npm ci
npm run dev
```

`npm test` runs the tests and `npm run build` writes a static site to `dist/`.

## Use the engine in code

The engine in [`src/engine`](src/engine) is plain TypeScript with no dependencies and no UI code. It is not published to npm, so copy the folder or import it from a clone.

```ts
import { lint, simulate, type Scenario } from "./src/engine";

const scenario: Scenario = {
  response: 'Cache-Control: max-age=60, stale-while-revalidate=30\nETag: "a"',
  personal: false,              // is the page different for each visitor?
  cdn: true,                    // is there a CDN in front of the origin?
  cdnObeysRequests: false,      // does the CDN act on Cache-Control from browsers?
  staleWhenDisconnected: false, // may caches serve stale copies when nothing answers?
  start: 1767603600,            // clock at time 0, used when the headers have no Date
  events: [
    { at: 0, kind: "request", visitor: "Asha", load: "normal", headers: "" },
    { at: 30, kind: "change" },
    { at: 75, kind: "request", visitor: "Asha", load: "normal", headers: "" },
  ],
};

simulate(scenario); // one result per event, with the steps, reasons and rules
lint(scenario);     // warnings about the headers
```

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

Each test names the RFC section it covers. One test compares the engine with [http-cache-semantics](https://github.com/kornelski/http-cache-semantics) over a grid of responses. The two differ in seven known ways, listed with reasons in [`test/crosscheck.test.ts`](test/crosscheck.test.ts), and any new difference fails the test.

## Licence

[MIT](LICENSE)
