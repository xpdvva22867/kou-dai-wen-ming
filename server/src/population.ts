// Population accounting primitives (stability refactor).
//
// Two invariants live here so every caller shares them:
//  1. Creation allocation is exact: the integers handed to founding
//     civilizations always sum to the requested total population — a
//     per-tribe minimum must never silently inflate the world.
//  2. Age is an integer number of seasons (ageQ). The displayed age in
//     years is ageQ / 4 exactly, so four seasons of simulation age a
//     resident by exactly one year (the old float age was rounded to
//     one decimal each season, which drifted +1.2 years per year).

export interface CreationCheck {
  ok: boolean;
  /** human-readable problem when ok is false */
  problem: string | null;
  /** non-fatal warning (world will be created, but hard to survive) */
  warning: string | null;
  perCiv: number;
}

export const MIN_POPULATION = 100;
export const MAX_POPULATION = 20000;
export const MIN_CIVS = 1;
export const MAX_CIVS = 32;
/** Below this average a founding tribe is unlikely to survive its first
 *  winters; creation still proceeds exactly as requested, with a warning. */
export const VIABLE_PER_CIV = 24;

export function validateCreation(population: number, civCount: number): CreationCheck {
  const perCiv = civCount > 0 ? population / civCount : 0;
  if (!Number.isInteger(population) || population < MIN_POPULATION || population > MAX_POPULATION) {
    return {
      ok: false, perCiv, warning: null,
      problem: `初始人口须为 ${MIN_POPULATION}–${MAX_POPULATION} 的整数（当前 ${population}）。`,
    };
  }
  if (!Number.isInteger(civCount) || civCount < MIN_CIVS || civCount > MAX_CIVS) {
    return {
      ok: false, perCiv, warning: null,
      problem: `原始文明数须为 ${MIN_CIVS}–${MAX_CIVS} 的整数（当前 ${civCount}）。`,
    };
  }
  if (population < civCount) {
    return {
      ok: false, perCiv, warning: null,
      problem: `初始人口 ${population} 少于文明数 ${civCount}，每个文明至少需要 1 人。`,
    };
  }
  const warning = perCiv < VIABLE_PER_CIV
    ? `平均每个文明只有约 ${perCiv.toFixed(1)} 人，低于可存续的 ${VIABLE_PER_CIV} 人：` +
      `世界会按设定精确生成，但多数原始部落可能在最初几年消亡。` +
      `建议把初始人口提高到至少 ${civCount * VIABLE_PER_CIV}，或把文明数降到 ${Math.max(1, Math.floor(population / VIABLE_PER_CIV))} 个以内。`
    : null;
  return { ok: true, problem: null, warning, perCiv };
}

/** Split `total` indivisible people across `weights`, giving everyone at
 *  least `floorEach` (capped so the floors themselves fit), then handing
 *  the remainder out by largest fractional part. The result always sums
 *  to exactly `total` and every entry is an integer >= 1 when
 *  total >= weights.length. */
export function allocateExact(total: number, weights: number[], floorEach = 0): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const whole = Math.max(0, Math.round(total));
  const floor = Math.max(whole >= n ? 1 : 0,
    Math.min(Math.floor(floorEach), Math.floor(whole / n)));
  const rest = whole - floor * n;
  const weightSum = weights.reduce((a, w) => a + Math.max(0, w), 0) || n;
  const raw = weights.map((w) => (rest * Math.max(0, w)) / weightSum);
  const extra = raw.map((v) => Math.floor(v));
  let leftover = rest - extra.reduce((a, v) => a + v, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (leftover <= 0) break;
    extra[i] = (extra[i] ?? 0) + 1;
    leftover--;
  }
  return extra.map((v) => floor + v);
}

/** Split a population across `agents` household agents. Each agent's `n`
 *  is kept to cents and the last agent absorbs the rounding remainder,
 *  so the agents always represent exactly `population` people. */
export function agentShares(population: number, agents: number): number[] {
  const count = Math.max(1, Math.floor(agents));
  const cents = Math.round(population * 100);
  const base = Math.floor(cents / count);
  const shares: number[] = [];
  let assigned = 0;
  for (let i = 0; i < count; i++) {
    const c = i === count - 1 ? cents - assigned : base;
    assigned += c;
    shares.push(c / 100);
  }
  return shares;
}

// ---------- integer season age ----------

/** Seasons of age for a resident created at `ageYears` (float years). */
export function ageQOf(ageYears: number): number {
  return Math.max(0, Math.round(ageYears * 4));
}

/** Exact age in years for a season count (multiples of 0.25). */
export function ageYears(ageQ: number): number {
  return ageQ / 4;
}

export interface AgeCarrier {
  age: number;
  ageQ?: number;
}

/** Bring a resident onto integer season age (migration for old saves:
 *  the float age is rounded to the nearest season, population and
 *  identity untouched). Returns true when it changed anything. */
export function ensureAgeQ(p: AgeCarrier): boolean {
  if (typeof p.ageQ === "number" && Number.isFinite(p.ageQ)) {
    const exact = ageYears(Math.round(p.ageQ));
    if (p.age !== exact) { p.age = exact; return true; }
    return false;
  }
  p.ageQ = ageQOf(p.age);
  p.age = ageYears(p.ageQ);
  return true;
}

/** Age one resident by exactly one season. */
export function ageOneSeason(p: AgeCarrier): void {
  if (typeof p.ageQ !== "number" || !Number.isFinite(p.ageQ)) ensureAgeQ(p);
  p.ageQ = Math.round(p.ageQ as number) + 1;
  p.age = ageYears(p.ageQ);
}

/** Set a resident's age from a weighted merge of two households. */
export function setMergedAge(keep: AgeCarrier & { n: number }, drop: AgeCarrier & { n: number }): void {
  ensureAgeQ(keep);
  ensureAgeQ(drop);
  const total = keep.n + drop.n;
  keep.ageQ = Math.round(
    (((keep.ageQ as number) * keep.n) + ((drop.ageQ as number) * drop.n)) / Math.max(total, 0.01),
  );
  keep.age = ageYears(keep.ageQ);
}
