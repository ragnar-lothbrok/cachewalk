import { type Scenario, type Warning, DEFAULT_START, lint, lintAsset, readScenario, report, simulate, totals } from "../engine/index.ts";

export interface Io {
  /** Reads a file as text. "-" means standard input. Throws when it cannot. */
  read(path: string): string;
  out(text: string): void;
  err(text: string): void;
}

export const USAGE = `Usage:
  node bin/cachewalk.ts check <headers file, or - for standard input> [options]
  node bin/cachewalk.ts run <scenario.json, or -> [options]

check   Looks for common mistakes in a file of response headers.
  --personal         the page is different for each visitor
  --no-cdn           there is no CDN in front of the origin

run     Plays a scenario file and prints what every cache did.

Options for both:
  --fail-on <level>  danger (default), warning, info or never
  --format <kind>    check: text (default) or json. run: markdown (default) or json
  --help             show this text

Exit code: 0 when nothing at or above the level was found, 1 when something was,
2 when the command or its input could not be read.`;

const LEVELS = ["danger", "warning", "info", "never"];
const NAMES = { danger: "Problem", warning: "Warning", info: "Note" };

class UsageError extends Error {}

function parse(argv: string[]) {
  const [command, ...rest] = argv;
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--fail-on" || arg === "--format") {
      const value = rest[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value.`);
      values[arg] = value;
    } else if (arg === "--personal" || arg === "--no-cdn" || arg === "--help") flags.add(arg);
    else if (arg.startsWith("--")) throw new UsageError(`Unknown option: ${arg.slice(0, 40)}`);
    else files.push(arg);
  }
  return { command, flags, values, files };
}

const flat = (w: Warning) => ({ id: w.id, severity: w.severity, title: w.title, text: w.text, rule: w.rule.label, url: w.rule.url });

/** Runs the command line. Returns the exit code. */
export function main(argv: string[], io: Io): number {
  try {
    const { command, flags, values, files } = parse(argv);
    if (flags.has("--help") || command === "help" || command === "--help") {
      io.out(USAGE);
      return 0;
    }
    if (command !== "check" && command !== "run") throw new UsageError(command ? `Unknown command: ${command.slice(0, 40)}` : "No command given.");
    if (files.length !== 1) throw new UsageError(`${command} needs exactly one file.`);
    const level = values["--fail-on"] ?? "danger";
    if (!LEVELS.includes(level)) throw new UsageError(`--fail-on must be one of: ${LEVELS.join(", ")}.`);
    const format = values["--format"] ?? (command === "check" ? "text" : "markdown");
    if (!(command === "check" ? ["text", "json"] : ["markdown", "json"]).includes(format)) throw new UsageError(`--format ${format.slice(0, 20)} is not available for ${command}.`);
    if (command === "run" && (flags.has("--personal") || flags.has("--no-cdn"))) throw new UsageError("--personal and --no-cdn belong to check. For run, set them in the scenario file.");

    let input: string;
    try {
      input = io.read(files[0]);
    } catch {
      throw new UsageError(`Could not read ${files[0] === "-" ? "standard input" : "the file"}.`);
    }
    const fails = (list: Warning[]) => list.some((w) => LEVELS.indexOf(w.severity) <= LEVELS.indexOf(level) && level !== "never");

    if (command === "check") {
      if (!input.trim()) throw new UsageError("The file has no headers in it.");
      const scenario: Scenario = {
        response: input, personal: flags.has("--personal"), cdn: !flags.has("--no-cdn"),
        cdnObeysRequests: false, staleWhenDisconnected: false, start: DEFAULT_START, events: [],
      };
      const warnings = lint(scenario);
      const failed = fails(warnings);
      if (format === "json") io.out(JSON.stringify({ failed, warnings: warnings.map(flat) }, null, 2));
      else {
        for (const w of warnings) io.out(`${NAMES[w.severity]}: ${w.title}\n  ${w.text} (${w.rule.label})`);
        const count = (s: string) => warnings.filter((w) => w.severity === s).length;
        io.out(warnings.length ? `\n${count("danger")} problems, ${count("warning")} warnings, ${count("info")} notes.` : "No common mistakes found.");
      }
      return failed ? 1 : 0;
    }

    let scenario: Scenario;
    try {
      scenario = readScenario(JSON.parse(input));
    } catch (e) {
      throw new UsageError(e instanceof SyntaxError ? "The scenario file is not valid JSON." : (e as Error).message);
    }
    const warnings = lint(scenario);
    const fileWarnings = lintAsset(scenario);
    const results = simulate(scenario);
    const sums = totals(results);
    const failed = fails([...warnings, ...fileWarnings]) || (level !== "never" && sums.leaks > 0);
    if (format === "json") io.out(JSON.stringify({ failed, totals: sums, warnings: warnings.map(flat), fileWarnings: fileWarnings.map(flat), results }, null, 2));
    else io.out(report(scenario).trimEnd());
    return failed ? 1 : 0;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.err(`${e.message}\n\n${USAGE}`);
    return 2;
  }
}
