import * as fs from "node:fs";
import * as path from "node:path";

// Undervisited Radar — ranker for undervisited, fast-growing games.
// Reads one snapshot, scores eligible games, writes the ranked top 10.

type Game = {
  id: string;
  name: string;
  creator: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// Ordinary least-squares slope of (dayIndex, ln(value)) over the
// positive entries of `daily` inside [lo, hi). Returns 0 when there
// are fewer than two usable points or the denominator vanishes.
function logSlopeInRange(daily: number[], lo: number, hi: number): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const end = Math.min(hi, daily.length);
  for (let d = Math.max(0, lo); d < end; d++) {
    const v = daily[d];
    if (v > 0) {
      xs.push(d);
      ys.push(Math.log(v));
    }
  }
  const n = xs.length;
  if (n < 2) return 0;
  let sx = 0;
  let sy = 0;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxy += xs[i] * ys[i];
    sxx += xs[i] * xs[i];
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) return 0;
  return (n * sxy - sx * sy) / denom;
}

function numericPartOfId(id: string): number {
  const parsed = parseInt(id.slice(1), 10);
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

function writeRanked(outDir: string, caseId: string, ranked: string[]): void {
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const payload = JSON.stringify({ ranked }) + "\n";
    fs.writeFileSync(path.join(outDir, caseId + ".out"), payload, "utf8");
  } catch {
    // Output directory cannot be created: exit silently, per spec.
  }
}

function main(): void {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

  let entries: string[];
  try {
    entries = fs
      .readdirSync(inDir)
      .filter((f) => f.endsWith(".in"))
      .sort();
  } catch {
    return;
  }
  if (entries.length === 0) return;

  const inFile = entries[0];
  const caseId = inFile.slice(0, -".in".length);

  let snapshot: unknown;
  try {
    snapshot = JSON.parse(fs.readFileSync(path.join(inDir, inFile), "utf8"));
  } catch {
    writeRanked(outDir, caseId, []);
    return;
  }

  const gamesRaw: unknown =
    snapshot !== null && typeof snapshot === "object"
      ? (snapshot as { games?: unknown }).games
      : undefined;
  if (!Array.isArray(gamesRaw) || gamesRaw.length === 0) {
    writeRanked(outDir, caseId, []);
    return;
  }
  const games = gamesRaw as Game[];

  // --- Platform drift: log-linear slope of summed daily visits. ---
  const span = games.reduce(
    (m, g) => Math.max(m, Array.isArray(g.daily_visits) ? g.daily_visits.length : 0),
    0,
  );
  const totals: number[] = new Array<number>(span).fill(0);
  for (const g of games) {
    if (!Array.isArray(g.daily_visits)) continue;
    for (let d = 0; d < g.daily_visits.length; d++) {
      totals[d] += g.daily_visits[d] ?? 0;
    }
  }
  const drift = logSlopeInRange(totals, 0, span);
  // The helper returns 0 when fewer than two days have a positive
  // total, which is exactly the spec's drift = 0 fallback for that case.
  if (drift < 0.01) {
    writeRanked(outDir, caseId, []);
    return;
  }

  // --- Eligibility. ---
  const eligible = games.filter(
    (g) =>
      typeof g.id === "string" &&
      typeof g.visits === "number" &&
      g.visits < 25000 &&
      typeof g.days_since_release === "number" &&
      g.days_since_release <= 60,
  );
  if (eligible.length === 0) {
    writeRanked(outDir, caseId, []);
    return;
  }

  // --- Week gate: enough eligible games must be growing fast. ---
  const growthOf = (g: Game): number => {
    const daily = Array.isArray(g.daily_visits) ? g.daily_visits : [];
    const nz = daily.filter((v) => v > 0).length;
    if (nz < 3) return 0;
    return logSlopeInRange(daily, 0, daily.length);
  };
  const fastCount = eligible.filter((g) => growthOf(g) > 0.08).length;
  if (fastCount / eligible.length < 0.08) {
    writeRanked(outDir, caseId, []);
    return;
  }

  // --- Per-game scoring. ---
  type Scored = { id: string; score: number };
  const scored: Scored[] = [];

  for (const g of eligible) {
    const daily = Array.isArray(g.daily_visits) ? g.daily_visits : [];
    const n = daily.length;
    const nz = daily.filter((v) => v > 0).length;

    let level = 0;
    if (nz >= 3) {
      level = medianOf(daily.slice(-5));
    } else {
      const positives = daily.filter((v) => v > 0);
      level =
        positives.length === 0
          ? 0
          : positives.reduce((a, b) => a + b, 0) / positives.length;
    }

    const half = Math.floor(n / 2);
    let r = 0;
    let r1 = 0;
    let r2 = 0;
    if (nz >= 3) {
      r = logSlopeInRange(daily, 0, n);
      r1 = logSlopeInRange(daily, 0, half);
      r2 = logSlopeInRange(daily, half, n);
    }
    const rC = Math.min(r, 0.22);
    const r1C = Math.min(r1, 0.22);
    const r2C = Math.min(r2, 0.22);

    const med = medianOf(daily);
    const peak = daily.length === 0 ? 0 : Math.max(...daily);
    const spike = Math.max(
      0,
      Math.log(Math.max(peak, 1) / Math.max(med, 1)),
    );

    const need = 100000 - g.visits;
    const favRate = g.favorites / Math.max(g.visits, 1);
    const agePenalty = Math.max(0, g.days_since_release - 40) / 20;

    const score =
      1.5 * Math.log(Math.max(level, 1)) +
      12 * rC +
      8 * r1C +
      5 * r2C +
      4 * favRate -
      Math.log(Math.max(need, 1)) -
      0.5 * spike -
      3 * Math.max(0, r2C - r1C) -
      2 * agePenalty;

    scored.push({ id: g.id, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const na = numericPartOfId(a.id);
    const nb = numericPartOfId(b.id);
    if (na !== nb) return na - nb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const ranked = scored
    .filter((s) => s.score >= 0.5)
    .slice(0, 10)
    .map((s) => s.id);

  writeRanked(outDir, caseId, ranked);
}

main();
