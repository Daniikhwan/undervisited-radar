import * as fs from "fs";
import * as path from "path";

const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";

type Game = {
  id: string;
  name?: string;
  creator?: string;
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

// Least-squares slope of ln(value) against day index, using only days
// with value > 0 in [start, end). Returns 0 when fewer than 2 positive
// points exist or the denominator is 0.
function logLinearSlope(values: number[], start: number, end: number): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let d = start; d < end; d++) {
    const v = values[d];
    if (v === undefined || v <= 0) continue;
    const y = Math.log(v);
    n += 1;
    sx += d;
    sy += y;
    sxx += d * d;
    sxy += d * y;
  }
  if (n < 2) return 0;
  const denom = n * sxx - sx * sx;
  if (denom === 0) return 0;
  return (n * sxy - sx * sy) / denom;
}

function writeRanked(id: string, ranked: string[]): void {
  try {
    fs.mkdirSync(outputDir, { recursive: true });
  } catch {
    return;
  }
  try {
    fs.writeFileSync(
      path.join(outputDir, id + ".out"),
      JSON.stringify({ ranked }) + "\n",
      "utf8",
    );
  } catch {
    // Exit silently on write failure.
  }
}

function main(): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(inputDir);
  } catch {
    return;
  }
  const inFiles = entries.filter((f) => f.endsWith(".in")).sort();
  if (inFiles.length === 0) return;

  const fileName = inFiles[0];
  const id = fileName.slice(0, -".in".length);

  let raw: string;
  try {
    raw = fs.readFileSync(path.join(inputDir, fileName), "utf8");
  } catch {
    writeRanked(id, []);
    return;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    writeRanked(id, []);
    return;
  }

  const games = (data as { games?: unknown }).games;
  if (!Array.isArray(games)) {
    writeRanked(id, []);
    return;
  }

  const parsed: Game[] = [];
  for (const g of games as Array<Record<string, unknown>>) {
    if (g === null || typeof g !== "object") continue;
    const daily = Array.isArray(g.daily_visits)
      ? (g.daily_visits as unknown[]).map((v) => (typeof v === "number" ? v : 0))
      : [];
    parsed.push({
      id: typeof g.id === "string" ? g.id : "",
      visits: typeof g.visits === "number" ? g.visits : 0,
      favorites: typeof g.favorites === "number" ? g.favorites : 0,
      avg_session_min: typeof g.avg_session_min === "number" ? g.avg_session_min : 0,
      days_since_release: typeof g.days_since_release === "number" ? g.days_since_release : 0,
      daily_visits: daily,
    });
  }

  // 2. Platform drift over all games (including visits >= 25000).
  let nDays = 0;
  for (const g of parsed) nDays = Math.max(nDays, g.daily_visits.length);
  const totals: number[] = new Array<number>(nDays).fill(0);
  for (const g of parsed) {
    for (let d = 0; d < g.daily_visits.length; d++) {
      totals[d] += g.daily_visits[d];
    }
  }
  const drift = logLinearSlope(totals, 0, nDays);
  if (drift < 0.01) {
    writeRanked(id, []);
    return;
  }

  // 3. Eligibility.
  const eligible = parsed.filter(
    (g) => typeof g.id === "string" && g.visits < 25000 && g.days_since_release <= 60,
  );
  if (eligible.length === 0) {
    writeRanked(id, []);
    return;
  }

  // 4. Week gate on whole-window growth rate.
  let fastCount = 0;
  for (const g of eligible) {
    const nz = g.daily_visits.filter((v) => v > 0).length;
    const growth = nz < 3 ? 0 : logLinearSlope(g.daily_visits, 0, g.daily_visits.length);
    if (growth > 0.08) fastCount += 1;
  }
  if (fastCount / eligible.length < 0.08) {
    writeRanked(id, []);
    return;
  }

  // 5. Score each eligible game.
  type Scored = { id: string; score: number };
  const scored: Scored[] = [];
  for (const g of eligible) {
    const daily = g.daily_visits;
    const n = daily.length;
    const nz = daily.filter((v) => v > 0).length;

    let level: number;
    if (nz >= 3) {
      level = medianOf(daily.slice(-5));
    } else {
      const nonzero = daily.filter((v) => v > 0);
      level = nonzero.length === 0 ? 0 : nonzero.reduce((a, b) => a + b, 0) / nonzero.length;
    }

    let r = 0;
    let r1 = 0;
    let r2 = 0;
    if (nz >= 3) {
      r = logLinearSlope(daily, 0, n);
      const half = Math.floor(n / 2);
      r1 = logLinearSlope(daily, 0, half);
      r2 = logLinearSlope(daily, half, n);
    }

    const rC = Math.min(r, 0.22);
    const r1C = Math.min(r1, 0.22);
    const r2C = Math.min(r2, 0.22);

    const med = medianOf(daily);
    const maxDaily = daily.length === 0 ? 0 : Math.max(...daily);
    const spike = Math.max(0, Math.log(Math.max(maxDaily, 1) / Math.max(med, 1)));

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

  // 6. Sort by score desc, then numeric id asc, then id lexicographic.
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    const na = parseInt(a.id.slice(1), 10);
    const nb = parseInt(b.id.slice(1), 10);
    if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });

  const ranked = scored
    .filter((s) => s.score >= 0.5)
    .slice(0, 10)
    .map((s) => s.id);

  writeRanked(id, ranked);
}

main();
