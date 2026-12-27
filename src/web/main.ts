import {
  type AssetResult, type CacheName, type Outcome, type Reason, type RequestResult, type Result, type Rule, type Scenario, type Step,
  type TimelineEvent, type Warning,
  RULES, compare, formatDuration, lint, lintAsset, parseDuration, report, simulate, totals,
} from "../engine/index.ts";
import { PRESETS } from "./presets.ts";
import { MAX_EVENTS, decode, encode, findSecrets, redact } from "./share.ts";
import { VENDORS } from "./vendors.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Child = Node | string | false | undefined;
/** Builds elements. Text always goes in as text, never as HTML. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "function") el.addEventListener(key, value);
    else if (value === true) el.setAttribute(key, "");
    else if (value !== false) el.setAttribute(key, value);
  }
  el.append(...children.filter((c): c is Node | string => c !== undefined && c !== false && c !== ""));
  return el;
}

const ruleLink = (rule: Rule) => h("a", { class: "rule", href: rule.url, target: "_blank", rel: "noopener", title: rule.title }, rule.label);
const reason = (r: Reason) => h("p", { class: "reason" }, `${r.text} `, ruleLink(r.rule));

const NAMES: Record<Outcome, string> = {
  hit: "Hit", stale: "Stale", revalidated: "Revalidated (304)", miss: "Miss", bypass: "Bypassed", error: "Error",
};
const LOADS = { normal: "opens the page", reload: "reloads", hard: "hard reloads" };
const LOAD_OPTIONS = { normal: "Normal load", reload: "Reload", hard: "Hard reload" };
const EVENTS = {
  change: "The page changes on the origin",
  fail: "The origin starts returning 503",
  down: "The origin stops answering",
  recover: "The origin works again",
  purge: "The CDN cache is purged",
};

const PLACES: Record<CacheName, string> = { browser: "Browser", cdn: "CDN", shield: "Shield" };
const place = (s: Step) => (s.location ? `${PLACES[s.cache]} (${s.location})` : PLACES[s.cache]);
const DEFAULT_ASSET = { response: 'HTTP/2 200\nContent-Type: text/javascript\nCache-Control: max-age=86400\nETag: "app-1"', naming: "fixed", keepOld: true } as const;

let state: Scenario = structuredClone(PRESETS[0].scenario);
/** Whether the timeline shows a CDN location for each request. */
let showLocations = false;

// ---------- results ----------

const warningList = (warnings: Warning[]) =>
  warnings.length
    ? warnings.map((w) => h("div", { class: `warning ${w.severity}` },
        h("h3", {}, h("span", { class: "level" }, { danger: "Problem", warning: "Warning", info: "Note" }[w.severity]), ` ${w.title}`), reason(w)))
    : [h("p", { class: "hint" }, "No common mistakes found.")];

function summaryText(results: Result[]) {
  const t = totals(results);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (!t.requests) return "Add a request to the timeline to see what happens.";
  const extra = [t.leaks > 0 && `${t.leaks} got another visitor's data`, t.broken > 0 && `${t.broken} got a file that did not fit the page`].filter(Boolean);
  return `${count(t.requests, "request", "requests")}. ${t.waited} waited for the origin, ${t.outdated} saw an old version` + (extra.length ? `, and ${extra.join(", and ")}.` : ".");
}

function renderResults() {
  const results = simulate(state);
  $("summary").textContent = summaryText(results);
  $("results").replaceChildren(...results.map(renderResult));
  $("warnings").replaceChildren(
    ...warningList(lint(state)),
    ...(state.asset ? [h("h3", { class: "group" }, "The file the page loads"), ...warningList(lintAsset(state))] : []),
  );
  renderComparison();
}

/** The same timeline with the other headers, next to the result above. */
function renderComparison() {
  if (state.compareWith === undefined) return $("comparison").replaceChildren();
  const c = compare(state);
  const changed = c.rows.filter((r) => r.differs).length;
  const cell = (text: string, differs: boolean) => h("td", { class: differs ? "differs" : "" }, text);
  $("comparison").replaceChildren(
    h("h2", {}, "Compared with the other headers"),
    h("p", { class: "summary" }, c.rows.length
      ? changed ? `${changed} of ${c.rows.length} requests go differently.` : "Every request goes the same way with both sets of headers."
      : "Add a request to the timeline to compare."),
    h("div", { class: "scroll" }, h("table", { class: "compare" },
      h("thead", {}, h("tr", {}, h("th", {}, "Request"), h("th", {}, "These headers"), h("th", {}, "Other headers"))),
      h("tbody", {}, ...c.rows.map((row) => h("tr", {},
        h("td", {}, h("span", { class: "when" }, formatDuration(row.at)), row.visitor || "Someone"), cell(row.a.text, false),
        cell(row.differs ? `${row.b.text} (differs)` : row.b.text, row.differs)))),
      h("tfoot", {}, h("tr", {}, h("td", {}, "Requests that reached the origin"), h("td", {}, String(c.totals.a.originRequests)), h("td", {}, String(c.totals.b.originRequests)))))),
    h("p", { class: "hint" }, `With the other headers: ${summaryText(c.b)}`),
    h("h3", { class: "group" }, "Checks for the other headers"),
    ...warningList(lint({ ...state, response: state.compareWith })),
  );
}

function renderResult(r: Result): HTMLElement {
  if (r.kind !== "request") {
    return h("li", { class: "event" }, h("span", { class: "time" }, formatDuration(r.at)),
      h("p", {}, r.kind !== "change" ? `${EVENTS[r.kind]}.`
        : state.asset ? `A new release goes out. The page and its file are now version ${r.currentVersion}.`
        : `The page changes on the origin. It is now version ${r.currentVersion}.`));
  }
  return h("li", { class: "request" },
    h("span", { class: "time" }, formatDuration(r.at)),
    h("div", { class: "card" },
      h("div", { class: "head" }, h("h3", {}, `${r.visitor || "Someone"} ${LOADS[r.load]}`), seen(r)),
      ...r.alerts.map((a) => h("div", { class: "alert" }, reason(a))),
      ...walk(r, "Path of the request"),
      r.asset && renderAsset(r, r.asset),
    ));
}

/** The stops a request passed, then the reason at each one, then what happened afterwards. */
function walk(r: { steps: Step[]; origin: { status: number; background: boolean }[] }, label: string): Child[] {
  const main = r.steps.filter((s) => !s.background);
  const later = r.steps.filter((s) => s.background);
  const direct = r.origin.find((o) => !o.background);
  const background = r.origin.find((o) => o.background);
  const stops: HTMLElement[] = main.map((s) => stop(place(s), s.outcome, NAMES[s.outcome]));
  if (state.cdn && !main.some((s) => s.cache === "cdn")) stops.push(stop("CDN", "idle", "Not asked"));
  if (state.cdn && state.shield && !main.some((s) => s.cache === "shield")) stops.push(stop("Shield", "idle", "Not asked"));
  stops.push(stop("Origin", direct ? (isError(direct.status) ? "error" : "asked") : "idle", direct ? statusText(direct.status) : "Not asked"));
  return [
    h("ul", { class: "path", "aria-label": label }, ...stops),
    ...main.map(renderStep),
    later.length > 0 && h("div", { class: "later" },
      h("h4", {}, `Afterwards, in the background${background ? ` (origin: ${statusText(background.status)})` : ""}`), ...later.map(renderStep)),
  ];
}

function renderAsset(r: RequestResult, asset: AssetResult) {
  const verdict = asset.fits === "match" ? `Version ${asset.seen.version}, which fits the page`
    : asset.fits === "mismatch" ? `Version ${asset.seen.version}, but the page is version ${r.seen.version}`
    : asset.seen.status === 404 ? "Not found (404), so the page is broken" : "Could not be loaded, so the page is broken";
  return h("div", { class: "file" },
    h("div", { class: "head" }, h("h4", {}, "File ", h("code", {}, asset.name)), h("p", { class: `seen ${asset.fits === "match" ? "" : asset.fits === "mismatch" ? "old" : "bad"}` }, verdict)),
    ...walk(asset, `Path of the request for ${asset.name}`));
}

const isError = (status: number) => status === 0 || status >= 500;
const statusText = (status: number) => (status === 0 ? "No answer" : status === 304 ? "304, unchanged" : status === 200 ? "200, full copy" : status === 404 ? "404, not found" : String(status));
const stop = (name: string, kind: string, text: string) => h("li", { class: `stop ${kind}` }, h("span", { class: "who" }, name), h("span", { class: "what" }, text));

function seen(r: RequestResult) {
  const { status, version, age, madeFor, outdated } = r.seen;
  if (version === undefined) return h("p", { class: "seen bad" }, status === 0 ? "Saw a connection error" : `Saw an error (${status})`);
  const parts = [`Saw version ${version}`];
  if (outdated) parts.push(`the current one is ${r.currentVersion}`);
  if (madeFor) parts.push(`made for ${madeFor}`);
  if (age !== undefined) parts.push(`age ${formatDuration(age)}`);
  return h("p", { class: `seen ${outdated || (madeFor && madeFor !== r.visitor) ? "old" : ""}` }, parts.join(", "));
}

function renderStep(s: Step) {
  const who = place(s);
  return h("div", { class: "step" },
    h("p", { class: "reason" }, h("strong", {}, who), s.background ? ` (${NAMES[s.outcome].toLowerCase().replace(" (304)", "")})` : "", ": ", `${s.text} `, ruleLink(s.rule)),
    s.age !== undefined && s.lifetime !== undefined && s.rule !== RULES.noCache && meter(s.age, s.lifetime),
    ...s.notes.map(reason),
    s.stored && s.stored.text !== s.text && h("details", {},
      h("summary", {}, storedText(s.stored)),
      reason(s.stored),
      s.stored.lifetime && !s.stored.alwaysCheck && reason({ text: `Lifetime: ${s.stored.lifetime.text}.`, rule: s.stored.lifetime.rule })));
}

function storedText({ kept, alwaysCheck, lifetime }: NonNullable<Step["stored"]>) {
  if (!kept) return "Did not keep a copy";
  if (alwaysCheck) return "Kept a copy, to be checked before every use";
  return lifetime?.seconds ? `Kept a copy with a lifetime of ${formatDuration(lifetime.seconds)}` : "Kept a copy that is already stale";
}

/** Age of the stored copy against its lifetime. */
function meter(age: number, lifetime: number) {
  const share = lifetime > 0 ? Math.min(100, (age / lifetime) * 100) : 100;
  const fill = h("span", { class: age < lifetime ? "fill" : "fill over" });
  fill.style.width = `${share}%`;
  return h("div", { class: "meter" }, h("span", { class: "bar", "aria-hidden": "true" }, fill), h("span", {}, `Stored copy: age ${formatDuration(age)}, lifetime ${formatDuration(lifetime)}`));
}

// ---------- editor ----------

function renderEvents() {
  $("events").replaceChildren(...state.events.map(renderEvent));
  $<HTMLButtonElement>("add-request").disabled = $<HTMLButtonElement>("add-change").disabled = state.events.length >= MAX_EVENTS;
}

/** "2 min 10 s" becomes "2m 10s", to fit the narrow field. */
const shortTime = (at: number) => formatDuration(at).replace(/ (d|h|min|s)\b/g, (_, unit: string) => unit[0]);

function renderEvent(event: TimelineEvent, i: number): HTMLElement {
  const n = i + 1;
  const update = (patch: Partial<TimelineEvent>) => {
    Object.assign(event, patch);
    edited();
  };
  const time = h("input", {
    type: "text", class: "at", value: shortTime(event.at), "aria-label": `Time of step ${n}`,
    input: () => {
      const at = parseDuration(time.value);
      time.setAttribute("aria-invalid", String(at === undefined));
      if (at !== undefined) update({ at });
    },
    // Put the rows back in time order once the person has finished typing.
    change: () => {
      const sorted = [...state.events].sort((a, b) => a.at - b.at);
      if (sorted.some((e, j) => e !== state.events[j]) || parseDuration(time.value) === undefined) {
        state.events = sorted;
        renderEvents();
        renderResults();
      }
    },
  });
  const remove = h("button", {
    type: "button", class: "remove", "aria-label": `Remove step ${n}`, title: "Remove",
    click: () => {
      state.events = state.events.filter((e) => e !== event);
      renderEvents();
      edited();
      $("add-request").focus();
    },
  }, "×");

  if (event.kind !== "request") {
    return h("li", { class: "edit origin" }, time,
      select(EVENTS, event.kind, `What happens in step ${n}`, (kind) => update({ kind } as Partial<TimelineEvent>)), remove);
  }
  const visitor = h("input", { type: "text", value: event.visitor, maxlength: "40", "aria-label": `Visitor in step ${n}`, placeholder: "Visitor", input: () => update({ visitor: visitor.value.trim() }) });
  const headers = h("textarea", { rows: "1", spellcheck: "false", autocapitalize: "off", placeholder: "Request headers", "aria-label": `Request headers in step ${n}`, input: () => { fit(headers); update({ headers: headers.value }); } });
  headers.value = event.headers;
  requestAnimationFrame(() => fit(headers));
  const location = h("input", {
    type: "text", class: "place", value: event.location ?? "", maxlength: "40", "aria-label": `CDN location in step ${n}`, placeholder: "CDN location, for example Mumbai",
    input: () => {
      const value = location.value.trim();
      if (value) event.location = value;
      else delete event.location;
      edited();
    },
  });
  return h("li", { class: "edit" }, time, visitor, select(LOAD_OPTIONS, event.load, `Kind of load in step ${n}`, (load) => update({ load } as Partial<TimelineEvent>)), remove,
    showLocations && state.cdn && location, headers);
}

function fit(area: HTMLTextAreaElement) {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight + 2}px`;
}

function select<T extends string>(options: Record<T, string>, value: T, label: string, onChange: (v: T) => void) {
  const el = h("select", { "aria-label": label, change: () => onChange(el.value as T) },
    ...(Object.entries(options) as [T, string][]).map(([v, text]) => h("option", { value: v, selected: v === value }, text)));
  return el;
}

const FLAGS = { personal: "personal", cdn: "cdn", obeys: "cdnObeysRequests", disconnected: "staleWhenDisconnected" } as const;
const area = (id: string) => $<HTMLTextAreaElement>(id);
const box = (id: string) => $<HTMLInputElement>(id);

/** Shows the parts of the form that the current scenario uses. */
function renderOptions() {
  for (const id of ["obeys", "shield", "locations"]) box(id).disabled = !state.cdn;
  box("shield").checked = Boolean(state.shield);
  box("locations").checked = showLocations;
  box("has-asset").checked = Boolean(state.asset);
  box("has-compare").checked = state.compareWith !== undefined;
  $("asset-box").hidden = !state.asset;
  $("compare-box").hidden = state.compareWith === undefined;
  if (state.asset) {
    if (area("asset-response").value !== state.asset.response) area("asset-response").value = state.asset.response;
    $<HTMLSelectElement>("asset-naming").value = state.asset.naming;
    box("asset-keep").checked = state.asset.keepOld;
    box("asset-keep").disabled = state.asset.naming !== "hashed";
  }
  if (state.compareWith !== undefined && area("compare-response").value !== state.compareWith) area("compare-response").value = state.compareWith;
}

function renderAll() {
  area("response").value = state.response;
  for (const [id, key] of Object.entries(FLAGS)) box(id).checked = state[key];
  showLocations = state.events.some((e) => e.kind === "request" && e.location);
  renderOptions();
  renderEvents();
  renderResults();
}

/** After any edit the page no longer matches the chosen example. */
function edited() {
  $<HTMLSelectElement>("preset").value = "";
  $("about").textContent = "";
  renderOptions();
  renderResults();
}

function choose(i: number) {
  state = structuredClone(PRESETS[i].scenario);
  $<HTMLSelectElement>("preset").value = String(i);
  $("about").textContent = PRESETS[i].about;
  renderAll();
}

function addEvent(make: (at: number) => TimelineEvent) {
  const last = state.events.reduce((m, e) => Math.max(m, e.at), 0);
  state.events.push(make(state.events.length ? last + 60 : 0));
  renderEvents();
  edited();
  $("events").querySelector<HTMLInputElement>("li:last-child .at")?.focus();
}

// ---------- sharing ----------

function askAboutSecrets(found: string[]): Promise<string> {
  const dialog = $<HTMLDialogElement>("share-dialog");
  $("share-found").textContent = found.join(", ");
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
}

/** The scenario to hand out: as it is, with private values removed, or nothing. */
async function forSharing(): Promise<Scenario | undefined> {
  const found = findSecrets(state);
  if (!found.length) return state;
  const choice = await askAboutSecrets(found);
  return choice === "remove" ? redact(state) : choice === "keep" ? state : undefined;
}

async function share() {
  const shared = await forSharing();
  if (!shared) return;
  const hash = `#${encode(shared)}`;
  // Before this point the address bar never holds what was pasted.
  history.replaceState(null, "", hash);
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Link copied");
  } catch {
    toast("Copying was blocked. The link is in the address bar.");
  }
}

async function copyReport() {
  const shared = await forSharing();
  if (!shared) return;
  const text = report(shared);
  try {
    await navigator.clipboard.writeText(text);
    toast("Result copied as Markdown");
  } catch {
    area("report-text").value = text;
    $<HTMLDialogElement>("report-dialog").showModal();
    area("report-text").select();
  }
}

let toastTimer = 0;
function toast(text: string) {
  $("toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($("toast").textContent = ""), 4000);
}

function openFromLink(): boolean {
  if (!location.hash.startsWith("#s=")) return false;
  const shared = decode(location.hash);
  if (!shared) {
    toast("This link is damaged, so an example is shown instead.");
    return false;
  }
  state = shared;
  $<HTMLSelectElement>("preset").value = "";
  $("about").textContent = "Opened from a shared link.";
  renderAll();
  return true;
}

// ---------- start ----------

$("preset").append(h("option", { value: "", disabled: true }, "Your own"), ...PRESETS.map((p, i) => h("option", { value: String(i) }, p.name)));
$("preset").addEventListener("change", () => choose(Number($<HTMLSelectElement>("preset").value)));
$("response").addEventListener("input", () => {
  state.response = $<HTMLTextAreaElement>("response").value;
  edited();
});
for (const [id, key] of Object.entries(FLAGS)) {
  $(id).addEventListener("change", () => {
    state[key] = $<HTMLInputElement>(id).checked;
    edited();
  });
}
const toggle = (id: string, apply: (on: boolean) => void) =>
  $(id).addEventListener("change", () => {
    apply(box(id).checked);
    renderEvents();
    edited();
  });
toggle("shield", (on) => {
  if (on) state.shield = true;
  else delete state.shield;
});
toggle("locations", (on) => {
  showLocations = on;
  if (!on) for (const e of state.events) if (e.kind === "request") delete e.location;
});
toggle("has-asset", (on) => {
  if (on) state.asset = { ...DEFAULT_ASSET };
  else delete state.asset;
});
toggle("has-compare", (on) => {
  if (on) state.compareWith = state.response;
  else delete state.compareWith;
});
toggle("asset-keep", (on) => {
  if (state.asset) state.asset.keepOld = on;
});
$("asset-naming").addEventListener("change", () => {
  if (state.asset) state.asset.naming = $<HTMLSelectElement>("asset-naming").value === "hashed" ? "hashed" : "fixed";
  edited();
});
area("asset-response").addEventListener("input", () => {
  if (state.asset) state.asset.response = area("asset-response").value;
  edited();
});
area("compare-response").addEventListener("input", () => {
  state.compareWith = area("compare-response").value;
  edited();
});
$("copy-report").addEventListener("click", () => void copyReport());
$("report-close").addEventListener("click", () => $<HTMLDialogElement>("report-dialog").close());
$("add-request").addEventListener("click", () => addEvent((at) => ({ at, kind: "request", visitor: "Asha", load: "normal", headers: "" })));
$("add-change").addEventListener("click", () => addEvent((at) => ({ at, kind: "change" })));
$("share").addEventListener("click", () => void share());
for (const button of $("share-dialog").querySelectorAll<HTMLButtonElement>("[data-choice]")) {
  button.addEventListener("click", () => $<HTMLDialogElement>("share-dialog").close(button.dataset.choice));
}
$("vendors").append(
  h("p", { class: "hint" }, "Taken from each vendor's documentation on 26 December 2026. Check the linked page, because defaults change and your own settings come first."),
  ...VENDORS.flatMap((v) => [h("h3", {}, v.name), h("ul", {}, ...v.facts.map((f) => h("li", {}, `${f.text} `, h("a", { href: f.url, target: "_blank", rel: "noopener" }, "Docs"))))]),
);
window.addEventListener("hashchange", openFromLink);
if (!openFromLink()) choose(0);
