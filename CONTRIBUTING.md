# Contributing to cachewalk

Thank you for looking into this. cachewalk is open source under the [MIT licence](LICENSE), and bug reports, corrections and changes from anyone are welcome. By sending a change you agree that it is published under the same licence.

## What you need

- Node.js 22.18 or later in the 22 line, any 24, or 26 and later, with npm
- git
- A current browser, to look at the page

There is no database, server or account to set up.

## Set up

```sh
git clone https://github.com/ragnar-lothbrok/cachewalk.git
cd cachewalk
npm ci
npm run dev
```

`npm run dev` prints the address of the page. Changes to the code show up as you save. The docs pages are at `docs/` under the same address. They do not allow scripts, so the dev server's live reload is blocked there: the browser console shows one message about it, and you reload those pages by hand.

## Checks to run

Run these before you send a change. The same checks run on every pull request.

| Command | What it does |
| --- | --- |
| `npm test` | Runs all the tests |
| `npm run typecheck` | Checks the types |
| `npm run build` | Checks the types and builds the site into `dist/` |

To run one test file, or the tests whose name matches some text:

```sh
npx vitest run test/timeline.test.ts
npx vitest run -t "stale-if-error"
```

There is no automated browser test. If you change the page, open it at desktop width and at phone width (about 375 pixels), try the examples, and check that the browser console stays empty. `npm run preview` serves the built site if you want to see it as it will be published.

## Where things are

- `src/engine/` holds the caching rules. `headers.ts` reads headers, `policy.ts` decides storing and freshness, `cache.ts` is one cache, `simulate.ts` plays a timeline, `lint.ts` has the warnings, `compare.ts` plays two sets of headers, `report.ts` writes the Markdown summary, `scenario.ts` checks scenario files, and `rules.ts` lists the RFC sections that reasons link to.
- `src/cli/main.ts` is the command line, and `bin/cachewalk.ts` starts it. Try it with `node bin/cachewalk.ts check examples/headers.txt`.
- `src/web/` is the page: `main.ts` (editor and results), `presets.ts` (the examples), `share.ts` (share links and removal of private values), `vendors.ts` (vendor notes).
- `test/` has the tests, `examples/` the worked example from the README with a headers file and a scenario file for the command line, and `docs/` the docs pages.

## Conventions

**Behaviour follows the standards.** A change to what a cache does needs the RFC section that supports it. Put the section in the test name, as the existing tests do ("RFC 9111 §5.2.2.4: no-cache stores, but checks before every use"), and give the reason shown to the user a rule from `rules.ts`. Where the standard leaves a choice, say in the README which way cachewalk goes.

**Vendor behaviour needs a source.** A line in the vendor notes must come from that vendor's own documentation, with the link. Do not add behaviour from memory or from a blog post.

**The engine stays separate.** Nothing in `src/engine/` may use the page, the browser or a dependency. It has to run in plain Node.

**TypeScript.** Strict mode, and only syntax that can be erased: no enums and no constructor parameter properties. Imports use the full file name with `.ts`, and types are imported with `type`. `npm run typecheck` enforces all of this.

**The page.** Text from the user goes into the page as text, never as HTML. The page loads nothing from other sites, and its content security policy must keep passing. Keep controls usable from the keyboard and labelled for screen readers.

**Wording.** Reasons, warnings and docs are written in plain English, in full sentences, for a reader who does not know the standard. Say what happened and what to do about it.

**Docs travel with the code.** If you add a warning, an event kind, a scenario field or an outcome, add it to `docs/engine.html`, and a command line option to `docs/cli.html`. `test/docs.test.ts` fails until you do. If you change the worked example or its output, update the README. `test/readme.test.ts` checks that too. The docs pages are plain HTML and CSS: no scripts, no build step, nothing loaded from elsewhere.

**Commits.** One change per commit. The message is one short line that starts with a verb in the imperative and has no full stop, such as "Warn when CDN-Cache-Control overrides private". Add a body only when the reason is not obvious from the change.

## Sample data

Use invented data only, in tests, examples, docs, screenshots and issue reports.

- No real personal data: no real names, addresses, account numbers or contact details. The examples use first names such as Asha and Ben, and values such as `sid=asha-demo`.
- No secrets: no real cookies, tokens, keys or passwords, and no `.env` files. If you paste headers from a real site into an issue, remove `Cookie`, `Set-Cookie`, `Authorization` and anything that looks like a token first. The "Copy link" button in the app can do this for you.
- No copies of another company's private headers or configuration.

## Proposing a change

1. For anything larger than a small fix, open an issue first and describe what you want to change and why. This saves you work if the idea does not fit.
2. Create a branch from `main` with a short name that says what it does, such as `fix-expires-without-date`.
3. Make the change, with tests. A bug fix needs a test that fails without the fix.
4. Run the checks above.
5. Open a pull request against `main`. Say what changed, why, and how you checked it. For a change to the page, add a screenshot.

A reviewer checks that:

- the behaviour matches the cited RFC section, and the test names it
- tests cover the change, and no existing test was weakened or removed to make it pass
- the engine still has no page code and no dependencies
- the reason shown to the user is clear and links to the right rule
- the README and the docs pages still describe what the code does
- the sample data is invented

## Reporting a bug

Open an issue with the response headers, the timeline, what cachewalk showed and what you expected, with the RFC section if you know it. A share link from the app is the easiest way to give the first two, once private values are removed.

If you find a security problem in the page, such as a way to make a share link run code, please report it privately through "Report a vulnerability" on the Security tab of the repository.
