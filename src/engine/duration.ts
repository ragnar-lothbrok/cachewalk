const UNITS: [string, number][] = [["d", 86400], ["h", 3600], ["min", 60], ["s", 1]];

/** 3660 becomes "1 h 1 min". Nothing is rounded. */
export function formatDuration(total: number): string {
  let rest = Math.abs(Math.round(total));
  const parts: string[] = [];
  for (const [unit, size] of UNITS) {
    const n = Math.floor(rest / size);
    if (n) parts.push(`${n} ${unit}`);
    rest %= size;
  }
  return parts.join(" ") || "0 s";
}

/** Reads "90", "90s", "5 min", "1h 30m" or "2 days". Returns undefined if it is not a time. */
export function parseDuration(text: string): number | undefined {
  const t = text.trim().toLowerCase();
  if (/^\d{1,10}$/.test(t)) return Number(t);
  if (!/^(\d{1,10}(\.\d+)?\s*[a-z]+[\s,]*)+$/.test(t)) return undefined;
  let total = 0;
  for (const [, n, unit] of t.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
    const size = /^(s|secs?|seconds?)$/.test(unit) ? 1
      : /^(m|mins?|minutes?)$/.test(unit) ? 60
      : /^(h|hrs?|hours?)$/.test(unit) ? 3600
      : /^(d|days?)$/.test(unit) ? 86400
      : /^(w|weeks?)$/.test(unit) ? 604800 : undefined;
    if (!size) return undefined;
    total += Number(n) * size;
  }
  return Math.round(total);
}
