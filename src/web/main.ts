import {
  type Outcome, type Reason, type RequestResult, type Result, type Rule, type Scenario, type Step, type TimelineEvent,
  RULES, formatDuration, lint, parseDuration, simulate,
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

let state: Scenario = structuredClone(PRESETS[0].scenario);

// ---------- results ----------

function renderResults() {
  const results = simulate(state);
  const requests = results.filter((r): r is RequestResult => r.kind === "request");
  const reached = requests.filter((r) => r.origin.some((o) => !o.background)).length;
  const old = requests.filter((r) => r.seen.outdated).length;
  const leaks = requests.filter((r) => r.alerts.length).length;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  $("summary").textContent = requests.length
    ? `${count(requests.length, "request", "requests")}. ${reached} waited for the origin, ${old} saw an old version` + (leaks ? `, and ${leaks} got another visitor's data.` : ".")
    : "Add a request to the timeline to see what happens.";
  $("results").replaceChildren(...results.map(renderResult));

  const warnings = lint(state);
  $("warnings").replaceChildren(
    ...(warnings.length
      ? warnings.map((w) => h("div", { class: `warning ${w.severity}` },
          h("h3", {}, h("span", { class: "level" }, { danger: "Problem", warning: "Warning", info: "Note" }[w.severity]), ` ${w.title}`), reason(w)))
      : [h("p", { class: "hint" }, "No common mistakes found.")]),
  );
}

function renderResult(r: Result): HTMLElement {
  if (r.kind !== "request") {
    return h("li", { class: "event" }, h("span", { class: "time" }, formatDuration(r.at)),
      h("p", {}, r.kind === "change" ? `The page changes on the origin. It is now version ${r.currentVersion}.` : `${EVENTS[r.kind]}.`));
  }
  const main = r.steps.filter((s) => !s.background);
  const later = r.steps.filter((s) => s.background);
  const direct = r.origin.find((o) => !o.background);
  const background = r.origin.find((o) => o.background);
  const stops: HTMLElement[] = main.map((s) => stop(s.cache === "browser" ? "Browser" : "CDN", s.outcome, NAMES[s.outcome]));
  if (state.cdn && !main.some((s) => s.cache === "cdn")) stops.push(stop("CDN", "idle", "Not asked"));
  stops.push(stop("Origin", direct ? (isError(direct.status) ? "error" : "asked") : "idle", direct ? statusText(direct.status) : "Not asked"));

  return h("li", { class: "request" },
    h("span", { class: "time" }, formatDuration(r.at)),
    h("div", { class: "card" },
      h("div", { class: "head" }, h("h3", {}, `${r.visitor || "Someone"} ${LOADS[r.load]}`), seen(r)),
      ...r.alerts.map((a) => h("div", { class: "alert" }, reason(a))),
      h("ul", { class: "path", "aria-label": "Path of the request" }, ...stops),
      ...main.map(renderStep),
      later.length > 0 && h("div", { class: "later" },
        h("h4", {}, `Afterwards, in the background${background ? ` (origin: ${statusText(background.status)})` : ""}`), ...later.map(renderStep)),
    ));
}

const isError = (status: number) => status === 0 || status >= 500;
const statusText = (status: number) => (status === 0 ? "No answer" : status === 304 ? "304, unchanged" : status === 200 ? "200, full copy" : String(status));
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
  const who = s.cache === "browser" ? "Browser" : "CDN";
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
  return h("li", { class: "edit" }, time, visitor, select(LOAD_OPTIONS, event.load, `Kind of load in step ${n}`, (load) => update({ load } as Partial<TimelineEvent>)), remove, headers);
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

function renderAll() {
  $<HTMLTextAreaElement>("response").value = state.response;
  for (const [id, key] of Object.entries(FLAGS)) $<HTMLInputElement>(id).checked = state[key];
  $<HTMLInputElement>("obeys").disabled = !state.cdn;
  renderEvents();
  renderResults();
}

/** After any edit the page no longer matches the chosen example. */
function edited() {
  $<HTMLSelectElement>("preset").value = "";
  $("about").textContent = "";
  $<HTMLInputElement>("obeys").disabled = !state.cdn;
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

async function share() {
  const found = findSecrets(state);
  let shared = state;
  if (found.length) {
    const choice = await askAboutSecrets(found);
    if (choice === "remove") shared = redact(state);
    else if (choice !== "keep") return;
  }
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
