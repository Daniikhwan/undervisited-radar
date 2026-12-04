// Undervisited Radar — rank the next Roblox breakout.
//
// Reads one snapshot from /input/<id>.in and writes {"ranked": [...]} to
// /output/<id>.out. Self-contained, no dependencies, deterministic.
//
// Model (calibrated on the 12 public practice snapshots):
//   * Only games with visits < 25,000 are eligible; games older than 60 days
//     never broke out in any practice snapshot, so they are excluded.
//   * Level L = median of the last 5 daily visits (robust to one-day spikes);
//     for games with fewer than 3 non-zero days L is the mean of the non-zero days.
//   * Growth r = log-linear slope of daily visits over the whole window,
//     r1/r2 = the same slope over the first/second half. Real growers rise
//     steadily in both halves; one-day spikes rise only in the second half.
//   * Score = 1.5*ln(L) + 12*r + 8*r1 + 5*r2 + 4*favRate - ln(need)
//             - 0.5*spike - 3*max(0, r2-r1) - 2*max(0, age-40)/20
//     where need = 100000 - visits and spike = ln(max/median daily).
//   * Pick the top-scoring games with score >= 0.5 (at most 10).
//   * Week gate: if fewer than 8% of eligible young games are growing
//     (r > 0.08), the week is too weak for any breakout — answer empty.
//     In the practice set this separates the no-breakout weeks from the
//     quiet weeks that still produced breakouts.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const MAX_AGE = 60;
const ELIGIBLE_VISITS = 25000;
const TARGET_VISITS = 100000;
const THRESHOLD = 0.5;
const MAX_PICKS = 10;
const GROW_SHARE_GATE = 0.08;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Log-linear slope of log(value) against day index, using only positive days.
// Returns 0 when fewer than two positive days exist.
function logSlope(daily: number[], lo: number, hi: number): number {
  const pts: Array<[number, number]> = [];
  for (let i = lo; i < hi && i < daily.length; i++) {
    if (daily[i] > 0) pts.push([i, Math.log(daily[i])]);
  }
  if (pts.length < 2) return 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const n = pts.length;
  const den = n * sxx - sx * sx;
  if (den === 0) return 0;
  return (n * sxy - sx * sy) / den;
}

// Whole-window growth rate, or 0 for games with fewer than 3 non-zero days
// (too little history to estimate a slope).
function growthRate(g: Game): number {
  const nonZero = g.daily_visits.filter((v) => v > 0).length;
  if (nonZero < 3) return 0;
  return logSlope(g.daily_visits, 0, g.daily_visits.length);
}

function scoreGame(g: Game): number {
  const daily = g.daily_visits;
  const n = daily.length;
  const nonZero = daily.filter((v) => v > 0);
  let level: number;
  let r = 0, r1 = 0, r2 = 0;
  if (nonZero.length < 3) {
    // Too little history to estimate growth: a new launch's first days
    // say nothing about its slope (two points would fake a steep one).
    level = nonZero.length === 0 ? 0 : nonZero.reduce((a, b) => a + b, 0) / nonZero.length;
  } else {
    level = median(daily.slice(-5));
    const half = Math.floor(n / 2);
    r = logSlope(daily, 0, n);
    r1 = logSlope(daily, 0, half);
    r2 = logSlope(daily, half, n);
  }
  const med = median(daily);
  const spike = Math.max(0, Math.log(Math.max(...daily, 1) / Math.max(med, 1)));
  const need = TARGET_VISITS - g.visits;
  const favRate = g.favorites / Math.max(g.visits, 1);
  const agePenalty = Math.max(0, g.days_since_release - 40) / 20;
  return (
    1.5 * Math.log(Math.max(level, 1)) +
    12 * r +
    8 * r1 +
    5 * r2 +
    4 * favRate -
    Math.log(Math.max(need, 1)) -
    0.5 * spike -
    3 * Math.max(0, r2 - r1) -
    2 * agePenalty
  );
}

function rankGames(games: Game[]): string[] {
  const eligible = games.filter(
    (g) => typeof g.id === "string" && g.visits < ELIGIBLE_VISITS && g.days_since_release <= MAX_AGE,
  );
  if (eligible.length === 0) return [];
  const growing = eligible.filter((g) => growthRate(g) > 0.08).length;
  const growShare = eligible.length === 0 ? 0 : growing / eligible.length;
  if (growShare < GROW_SHARE_GATE) return [];
  const scored = eligible.map((g) => ({ id: g.id, s: scoreGame(g) }));
  scored.sort((a, b) => {
    if (b.s !== a.s) return b.s - a.s;
    const na = parseInt(a.id.slice(1), 10);
    const nb = parseInt(b.id.slice(1), 10);
    if (na !== nb) return na - nb;
    return a.id < b.id ? -1 : 1;
  });
  return scored.filter((x) => x.s >= THRESHOLD).slice(0, MAX_PICKS).map((x) => x.id);
}

function parseSnapshot(text: string): Game[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof data !== "object" || data === null) return [];
  const games = (data as { games?: unknown }).games;
  if (!Array.isArray(games)) return [];
  const out: Game[] = [];
  for (const raw of games) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string") continue;
    const daily = Array.isArray(r.daily_visits)
      ? (r.daily_visits as unknown[]).map((v) => num(v, 0))
      : [];
    out.push({
      id: r.id,
      visits: num(r.visits, 0),
      favorites: num(r.favorites, 0),
      avg_session_min: num(r.avg_session_min, 0),
      days_since_release: num(r.days_since_release, 0),
      daily_visits: daily,
    });
  }
  return out;
}

function main(): void {
  let entries: string[] = [];
  try {
    entries = readdirSync(INPUT_DIR);
  } catch {
    return;
  }
  const inFiles = entries.filter((f) => f.endsWith(".in")).sort();
  if (inFiles.length === 0) return;
  const inFile = inFiles[0];
  const caseId = basename(inFile, ".in");
  let ranked: string[] = [];
  try {
    const text = readFileSync(join(INPUT_DIR, inFile), "utf8");
    ranked = rankGames(parseSnapshot(text));
  } catch {
    ranked = [];
  }
  try {
    mkdirSync(OUTPUT_DIR, { recursive: true });
  } catch {
    // If the output directory cannot be created there is nowhere to write.
    return;
  }
  if (!existsSync(OUTPUT_DIR)) return;
  writeFileSync(join(OUTPUT_DIR, `${caseId}.out`), JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
