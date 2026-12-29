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

- **Two kinds of cache.** A private browser cache per visitor and a shared CDN cache, which you can switch off.
- **CDN locations and a shield.** Send each request through a named CDN location with a copy of its own, and put a second CDN layer in front of the origin, to see why a change reaches some visitors later than others.
- **A page with the file it loads.** Add a script with a fixed name or a new name on every release, and see when a visitor gets a page and a file that do not belong together, or a file that is gone.
- **Two sets of headers side by side.** Play the same timeline with a second set of headers and see, request by request, what the change fixes and what it costs the origin.
- **A timeline you control.** Requests by named visitors as a normal load, a reload or a hard reload, each with request headers of its own. The page can change on the origin, the origin can fail, stop answering and recover, and the CDN can be purged.
- **A reason for every step.** Each step has a sentence of explanation and a link to the section of RFC 9111, 9110, 5861, 8246 or 9213 that decided it.
- **Warnings about common mistakes.** 25 checks, among them personal pages that a shared cache may keep, `Set-Cookie` on cacheable responses, `no-cache` mistaken for `no-store`, HTML kept in browsers for hours, and `Vary` on headers that split the cache too much. The [engine reference](docs/engine.html) lists them all.
- **Fourteen examples.** Hashed assets, HTML pages, an API with stale serving, logged-in pages done right and wrong, `CDN-Cache-Control`, `Vary`, a response with no caching headers, three releases of a page with its script, two CDN locations, and a shield.
- **Copy as Markdown.** One button puts the headers, the warnings and the timeline in a form you can paste into a ticket or a pull request.
- **A command line.** `check` looks at a file of headers and sets an exit code for a build. `run` plays a scenario file.
- **Share links.** The whole set-up is kept in the address after `#`. The app offers to remove cookies and tokens before it copies the link.
- **Vendor notes.** A list of places where Cloudflare, Fastly and Amazon CloudFront say they differ from the standard, each linked to the vendor's documentation.
- **An engine you can use in code.** The rules are a TypeScript module with no dependencies and no page code.
- Works on narrow screens and follows the light or dark setting of the device.

## Architecture and design

cachewalk has no server and no database. The rules live in one module, the engine, and two things use it: the page in the browser and the command line.

### Architecture diagram

```mermaid
flowchart LR
  person["Person with headers to check"]

  subgraph browser["The person's browser: nothing leaves it"]
    page["Page: editor and result view"]
    share["Share links and removal of private values"]
    examples["Examples and vendor notes"]
    engineWeb["Engine, bundled into the page"]
    address["Address bar, the part after the hash sign"]
    clipboard["Clipboard"]
  end

  subgraph terminal["A terminal or a build"]
    cli["Command line"]
    engineCli["Engine, run by Node"]
    files["Headers file or scenario file"]
    output["Terminal output and exit code"]
  end

  subgraph hosting["GitHub"]
    ci["Workflow: tests and build"]
    pages["GitHub Pages: static files"]
  end

  person -->|"pastes headers, edits the timeline"| page
  page -->|"scenario"| engineWeb
  engineWeb -->|"results and warnings"| page
  examples -->|"ready-made scenarios"| page
  page -->|"scenario"| share
  share -->|"writes the link"| address
  address -->|"opens a shared scenario"| share
  page -->|"link or Markdown text"| clipboard

  files -->|"read"| cli
  cli -->|"scenario"| engineCli
  engineCli -->|"results and warnings"| cli
  cli -->|"prints"| output

  ci -->|"publishes the built site"| pages
  pages -->|"serves the page and the docs once"| page
```

The only network traffic is the browser loading the static files. After that the page sends nothing: its content security policy allows connections to its own address only, and the code makes none. The simulated origin and CDN are objects inside the engine.

| Part | What it does | Code |
| --- | --- | --- |
| Engine | Reads headers, decides storing and freshness, plays a timeline through the caches, raises warnings, compares two sets of headers, writes the Markdown report, checks scenario files | `src/engine/` |
| Page | The editor on the left and the result view on the right. Holds the current scenario in memory and plays it again after every edit | `src/web/main.ts`, `index.html`, `src/web/style.css` |
| Share links | Packs a scenario into the address after `#` and reads it back, checking every field. Finds and removes cookies, tokens and keys | `src/web/share.ts` |
| Examples and vendor notes | Fourteen ready-made scenarios, and a fixed list of documented CDN differences | `src/web/presets.ts`, `src/web/vendors.ts` |
| Command line | `check` for a headers file and `run` for a scenario file, with exit codes | `src/cli/main.ts`, started by `bin/cachewalk.ts` |
| Docs pages | Plain HTML and CSS with no scripts, copied into the build as they are | `docs/` |
| Build | Bundles the page and copies the docs into `dist/` | `vite.config.ts` |
| Workflow | Runs the tests and the build, then publishes `dist/` to GitHub Pages from `main` | `.github/workflows/ci.yml` |

### Main flows

**Paste headers and see what each cache does.** This runs again after every keystroke.

```mermaid
sequenceDiagram
  actor Person
  participant Page
  participant Engine
  participant BrowserCache as Browser cache
  participant CdnCache as CDN cache
  participant Origin as Simulated origin

  Person->>Page: paste headers, edit the timeline
  Page->>Engine: simulate(scenario)
  loop each request in time order
    Engine->>BrowserCache: handle the request
    alt a stored copy may be used
      BrowserCache-->>Engine: copy, with the reason and the rule
    else it has to ask
      BrowserCache->>CdnCache: handle the request
      alt a stored copy may be used
        CdnCache-->>BrowserCache: copy, with its Age
      else it has to ask
        CdnCache->>Origin: respond
        Origin-->>CdnCache: 200, 304 or an error
        CdnCache-->>BrowserCache: response, kept if allowed
      end
      BrowserCache-->>Engine: response, kept if allowed
    end
  end
  Engine-->>Page: one result per timeline step
  Page->>Engine: lint(scenario)
  Engine-->>Page: warnings
  Page-->>Person: path, reason and rule for every request
```

With a CDN location named on a request, the CDN cache is the one for that location. With a shield, the CDN cache asks the shield and the shield asks the origin. With a file, the same walk is done a second time for the file, right after the page arrives.

**Share a set-up.**

```mermaid
sequenceDiagram
  actor Sender
  participant Page
  participant Share as Share links
  participant Address as Address bar
  actor Receiver

  Sender->>Page: Copy link
  Page->>Share: findSecrets(scenario)
  alt private values found
    Page-->>Sender: ask whether to remove them, keep them or cancel
    Sender->>Page: remove them
    Page->>Share: redact(scenario)
  end
  Page->>Share: encode(scenario)
  Share-->>Page: text for the address
  Page->>Address: put it after the hash sign
  Page-->>Sender: link copied
  Sender->>Receiver: sends the link
  Receiver->>Address: opens the link
  Address->>Share: decode the text after the hash sign
  alt the link has the right shape
    Share-->>Page: scenario
    Page-->>Receiver: the same timeline, played again
  else it is damaged
    Share-->>Page: nothing
    Page-->>Receiver: an example, with a note
  end
```

The part after `#` is not sent to the server, so GitHub Pages never sees a scenario.

### Data model

There is no database. Everything is plain objects in memory, and the diagram shows the main ones. The [engine reference](docs/engine.html) describes every field.

```mermaid
classDiagram
  class Scenario {
    +string response
    +boolean personal
    +boolean cdn
    +boolean cdnObeysRequests
    +boolean staleWhenDisconnected
    +number start
    +boolean shield
    +string compareWith
  }
  class TimelineEvent {
    +number at
    +string kind
    +string visitor
    +string load
    +string headers
    +string location
  }
  class Asset {
    +string response
    +string naming
    +boolean keepOld
  }
  class RequestResult {
    +number at
    +number index
    +string visitor
    +string load
    +string location
    +number currentVersion
    +object seen
    +list origin
  }
  class OtherResult {
    +string kind
    +number at
    +number index
    +number currentVersion
  }
  class AssetResult {
    +string name
    +string fits
    +object seen
    +list origin
  }
  class Step {
    +string cache
    +string outcome
    +boolean background
    +string location
    +number age
    +number lifetime
    +object stored
    +list notes
  }
  class Alert {
    +string severity
  }
  class Warning {
    +string id
    +string severity
    +string title
  }
  class Reason {
    +string text
  }
  class Rule {
    +string label
    +string title
    +string url
  }
  class Comparison {
    +list a
    +list b
    +object totals
  }
  class CompareRow {
    +number index
    +number at
    +string visitor
    +boolean differs
  }
  class Side {
    +string answeredBy
    +number status
    +number version
    +boolean outdated
    +boolean leak
    +string file
    +string text
  }

  Scenario "1" *-- "0..100" TimelineEvent : events
  Scenario "1" *-- "0..1" Asset : asset
  Scenario ..> RequestResult : simulate gives one per request
  Scenario ..> OtherResult : simulate gives one per other event
  Scenario ..> Warning : lint and lintAsset
  Scenario ..> Comparison : compare
  RequestResult "1" *-- "1..*" Step : steps
  RequestResult "1" *-- "0..*" Alert : alerts
  RequestResult "1" *-- "0..1" AssetResult : asset
  AssetResult "1" *-- "1..*" Step : steps
  Comparison "1" *-- "0..*" CompareRow : rows
  CompareRow "1" *-- "2" Side : a and b
  Reason <|-- Step
  Reason <|-- Alert
  Reason <|-- Warning
  Reason "1" --> "1" Rule : rule
```

A `TimelineEvent` of kind `request` has `visitor`, `load`, `headers` and, if you give one, `location`. The other kinds (`change`, `fail`, `down`, `recover`, `purge`) have only `at` and `kind`. `shield`, `asset`, `compareWith` and `location` are optional.

Where state is kept:

| Where | What | Lifetime |
| --- | --- | --- |
| Memory of the page | The current scenario and whether CDN locations are shown | Until the tab is closed or reloaded |
| Memory of one `simulate` call | The simulated caches and the origin | Thrown away when the call returns, so the same scenario always gives the same result |
| The address after `#` | A scenario, only after **Copy link** or when a shared link is opened | As long as the link exists |
| The clipboard | The link or the Markdown report, when you press a copy button | Until you copy something else |

The page uses no cookies, no local storage and no other storage in the browser.

Formats read and written:

| Format | Read by | Written by |
| --- | --- | --- |
| Header text, one header per line, with an optional status line | The page, `check`, and the `response` fields of a scenario | Nothing |
| Share link: `#s=` and base64url of a JSON array, in two versions | `decode` in `src/web/share.ts` | `encode` in the same file |
| Scenario file: JSON with the fields of a scenario | `readScenario` in `src/engine/scenario.ts`, for `run` | Nothing; you write it by hand |
| Markdown report | Nothing | `report` in `src/engine/report.ts`, for **Copy as Markdown** and `run` |
| JSON output | Nothing | `check --format json` and `run --format json` |

The command line writes to the terminal only. It creates no files.

### Design decisions

- **Everything runs in the browser.** Response headers often hold cookies and tokens. With no server there is nowhere for them to go.
- **The engine is separate from the page.** It uses no browser features and has no dependencies, so the same code runs in the page, in the command line and in the tests.
- **Every step carries its reason and its rule.** The engine returns a sentence and a link to the RFC section with each decision, so the page never has to explain a result on its own.
- **One cache model for every layer.** The browser cache, each CDN location and the shield are the same class with different settings, so a rule is written once and cannot drift between layers.
- **A scenario is plain data.** It can be stored as JSON, packed into a link and compared in tests, and the same scenario always plays out the same way.
- **The origin is made up from the pasted headers.** Nothing is ever requested, so the tool is safe to use on headers from any site and works offline once loaded.
- **Shared scenarios travel after the `#`.** Browsers do not send that part to the server. Links are still readable by whoever gets them, so the page asks before it puts private values in one.
- **Links and scenario files are checked field by field.** Both can come from someone else, so anything that does not have the right shape is refused.
- **The TypeScript runs without a build step.** Only syntax that can be erased is used, and imports name the `.ts` file, so Node runs the engine and the command line directly.
- **Docs are checked by tests.** A warning, field or option that is missing from the docs pages fails the suite, as does a README example whose output has changed.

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
| `node bin/cachewalk.ts check examples/headers.txt` | Checks a file of response headers. See [Command line](#command-line) |
| `node bin/cachewalk.ts run examples/scenario.json` | Plays a scenario file and prints the result as Markdown |

## Configuration

There is nothing to configure: no environment variables, keys or settings files. The choices you make in the page (the tick boxes, the file, the headers to compare with and the timeline) are part of the scenario and travel with a share link.

## Timeline events

Each step in the timeline is a request or something that happens to the origin or the CDN. Times count from the start, and steps are played in time order.

| In the page | `kind` in code | What it does |
| --- | --- | --- |
| A visitor's request | `request` | Takes a `visitor`, request `headers`, a `load` (`normal`, `reload` or `hard`) and, if you want, the CDN `location` it reaches |
| The page changes on the origin | `change` | The origin serves the next version, with a new `ETag` and `Last-Modified` if you gave it those headers. With a file, this is a release of the page and the file together |
| The origin starts returning 503 | `fail` | Every request that reaches the origin gets a 503, until `recover` |
| The origin stops answering | `down` | Nothing answers at the origin, until `recover`. The CDN reports this as 504 |
| The origin works again | `recover` | Ends `fail` or `down` |
| The CDN cache is purged | `purge` | Empties every CDN cache: all locations and the shield. Browsers keep their copies |

Each visitor has a separate browser cache. Visitors share the CDN cache of the location they reach, and requests that name no location share one.

## Use the engine in code

The engine in [`src/engine`](src/engine) is plain TypeScript with no dependencies and no page code. It is not published to npm, so copy the folder or import it from a clone. The Node.js versions above run it directly, without a build step.

`simulate(scenario)` returns one result per event, with what each cache did, the reason and the rule. `lint(scenario)` returns warnings about the headers. `compare(scenario, otherHeaders)` plays the timeline with two sets of headers, `report(scenario)` returns the result as Markdown, and `readScenario(value)` checks a scenario read from a JSON file. The [engine reference](docs/engine.html) describes every field, every warning and the share link format.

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

## Command line

The command line runs the same engine on a file. It is not published as a package, so run it from a clone. It makes no network requests and writes no files.

```sh
node bin/cachewalk.ts check examples/headers.txt
```

```text
Warning: HTML stays in browsers for 1 d
  You cannot clear a visitor's browser cache, so they keep the old page, and the old asset links in it, until this runs out. Use no-cache or a short max-age for HTML, with a longer lifetime on the CDN if you can purge it. (RFC 9111 §5.2.2.1)

0 problems, 1 warnings, 0 notes.
```

- `check <file>` looks for common mistakes in a file of response headers, for example one saved with `curl -sI`. `--personal` says the page is different for each visitor, and `--no-cdn` that there is no CDN.
- `run <file>` plays a scenario file, which is JSON with the fields of a scenario, and prints the Markdown report. [`examples/scenario.json`](examples/scenario.json) is a page with a script that keeps its name, two CDN locations and a release.
- A `-` in place of the file reads standard input.
- `--fail-on danger|warning|info|never` sets the lowest level that fails the command, and `--format json` prints data instead of text.
- The exit code is 0 when nothing at or above the level was found, 1 when something was, and 2 when the command or its input could not be read.

The [command line page](docs/cli.html) has every option and the JSON output.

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

- **A plain reload loads the file of a page normally**, as Chrome does, and only a hard reload skips the browser cache for it. Other browsers may check the file on a reload.
- **Every layer of the CDN follows the same rules.** Locations and the shield are shared caches that read `CDN-Cache-Control`, and a copy passed down carries its `Age`.

The origin is made up from your headers. `Date` moves with the clock, `Expires` keeps its distance from `Date`, and each change to the page gives it a new `ETag` and `Last-Modified`.

## What is simulated, not real

cachewalk never sends a request. Everything in the result comes from a model:

- **The origin** is made up from the headers you paste. It has no content, only a version number that goes up when you add a "page changes" event.
- **The browser cache and the CDN cache** are the same model of the standard with different settings. They are not a real browser or a real CDN, and no vendor's behaviour is built in.
- **Visitors** are names. Each name gets a browser cache of its own.
- **CDN locations** are names too. Each name gets a CDN cache of its own. There is no map and no routing: a request reaches the location you type.
- **The file a page loads** has no content either. It has the version of the release it came from, and the result says whether that fits the page the visitor got.
- **The vendor notes** are a fixed list, read from each vendor's documentation on 26 December 2026. They do not change the result.

## Limits

- This shows what the standards say. Real browsers and CDNs differ in places. The page lists some differences for Cloudflare, Fastly and CloudFront, each linked to the vendor's documentation, but does not simulate them.
- One page, at most one file that it loads, and `GET` requests only. There is no invalidation after `POST`, no range requests and no `must-understand`.
- The file is always loaded together with the page. Files fetched later, such as a part of an app that loads on a click, are not modelled, and they are a common way for an old page to meet a missing file.
- A purge empties every CDN location and the shield at once. Real purges take time to reach every location.
- A 404 for a removed file is not kept by any cache, because the simulated origin sends it without a lifetime.
- The comparison is for the headers of the page. The file's headers are the same on both sides.
- The network takes no time, so requests never overlap, and caches never run out of space.
- Browsers also have a back/forward cache, a memory cache and service workers. None of them are modelled.
- Many browsers keep only one copy per URL in their cache. This keeps one per `Vary` value, as the standard allows.

## Sharing links

**Copy link** puts the whole set-up in the part of the URL after `#`, which browsers do not send to the server. Anyone who has the link can read it. If your headers seem to contain cookies, tokens or keys, cachewalk asks first and offers to remove them. The check goes by header names and common token shapes, so look over what you pasted as well.

**Copy as Markdown** puts the same content in text form on the clipboard, so the same care applies before you paste it somewhere public. It asks in the same way when it finds private values.

## Decisions made for the owner to confirm

These were product choices made while building the newer features. Each is the cautious option and is easy to change.

| Decision | Chosen | Where to change it |
| --- | --- | --- |
| How people get the command line | It runs from a clone with `node bin/cachewalk.ts`. It is not published to npm, and `package.json` stays `private` with no `bin` entry | `package.json`, and a publishing step |
| Default level that fails `check` and `run` | `danger`. Warnings and notes are printed but do not fail a build unless `--fail-on` asks for it | `src/cli/main.ts` |
| What else fails `run` | A visitor in the timeline getting another visitor's data. A file that does not fit the page is reported but does not fail the run | `src/cli/main.ts` |
| Default clock for scenario files without `start` | 5 January 2026, 09:00 UTC, so that the same file always gives the same output | `DEFAULT_START` in `src/engine/scenario.ts` |
| Unknown fields in a scenario file | Refused with an error that names the field, so that a typing mistake is not silently ignored | `src/engine/scenario.ts` |
| What a purge reaches | Every CDN location and the shield, at once | `src/engine/simulate.ts` |
| How the file of a page is loaded on a plain reload | Normally, as Chrome does. Only a hard reload skips the browser cache for it | `src/engine/simulate.ts` |
| Whether the file can be personal | No. It is the same for every visitor, also when the page is marked as different per visitor | `src/engine/simulate.ts` |
| Share links | Scenarios without the newer features keep the first link format, so links made before still open and look the same. The newer features use a second format | `src/web/share.ts` |
| Copy as Markdown when the browser blocks the clipboard | The text is shown in a box to copy by hand | `src/web/main.ts` |
| Names shown for the file | `app.js`, and `app.v1.js`, `app.v2.js` for a new name per release. They cannot be edited | `assetName` in `src/engine/simulate.ts` |

## Project layout

| Path | What is in it |
| --- | --- |
| `src/engine/` | The caching rules: header parsing, storing and freshness, the cache, the timeline player, the warnings, the comparison, the Markdown report and the scenario file reader. No page code and no dependencies |
| `src/cli/`, `bin/` | The command line: the logic, and the small file that starts it |
| `src/web/` | The page: editor and result view, examples, share links, vendor notes, styles |
| `index.html` | The page shell |
| `examples/` | The worked example, a headers file and a scenario file, all run by tests |
| `test/` | The tests |
| `docs/` | The docs pages, as plain HTML and CSS with no build step, and the screenshot |
| `public/` | The icon |
| `.github/workflows/ci.yml` | Runs the tests and the build, then publishes `dist/` to GitHub Pages from `main` |

## Tests

`npm test` runs 171 tests in 12 files.

| File | Tests | What it covers |
| --- | --- | --- |
| `test/parsing.test.ts` | 12 | Reading pasted headers, `Cache-Control`, `CDN-Cache-Control`, dates, entity tags, durations |
| `test/policy.test.ts` | 15 | Freshness lifetime, what may be stored, the age calculation |
| `test/timeline.test.ts` | 34 | Whole timelines: each directive, `Vary`, checking copies, stale serving, failures, who sees what |
| `test/layers.test.ts` | 14 | CDN locations and the shield: separate copies, age passed down, purges, failures |
| `test/asset.test.ts` | 20 | A page with its file across releases: fixed and new names, removed files, reloads, and the checks for the file |
| `test/compare.test.ts` | 12 | Two sets of headers on one timeline, the totals, and the Markdown report, including text that tries to break it |
| `test/cli.test.ts` | 20 | The command line: output, exit codes, options, refused input, scenario files, and the real program started by Node |
| `test/lint.test.ts` | 9 | The warnings |
| `test/web.test.ts` | 21 | Share links in both formats, refused links, removal of private values, the examples in the page |
| `test/crosscheck.test.ts` | 1 | A comparison with another library, described below |
| `test/readme.test.ts` | 4 | Runs the worked example and the command line, and checks that this README shows their real output and the right counts |
| `test/docs.test.ts` | 9 | Checks the docs pages against the code: every warning, field, event and option is listed, the examples open and run, and links exist |

Tests of the caching rules name the RFC section they cover. The rest cover the page examples, share links, removal of private values and input parsing, where no RFC section applies, and a few combined timelines and header warnings.

The comparison test checks the engine against [http-cache-semantics](https://github.com/kornelski/http-cache-semantics) over a grid of responses. The two differ in seven known ways, listed with reasons in [`test/crosscheck.test.ts`](test/crosscheck.test.ts), and any new difference fails the test.

There is no automated browser test. The page is checked by hand at desktop and phone width before a release.

## Contributing

Bug reports and changes are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the set-up, the conventions and what a reviewer looks for.

## Licence

[MIT](LICENSE)
