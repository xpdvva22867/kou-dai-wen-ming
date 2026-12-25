// Real geography: terrain-cost pathfinding on the 76x46 logical grid,
// landmass labelling, and per-civilization known-world bitsets.
//
// The planet wraps in longitude (x is a ring) but not in latitude.
// Land transport can never cross sea/deep cells and ships can never
// cross land: the two modes have disjoint passable sets (beach cells
// are shallows/landing places usable by both, which is how ports work).
// Paths are A* over terrain costs, discounted by road quality on land
// and by charted water at sea; results are cached per terrain version
// so caravans, ships and expeditions share one honest route network.
// The map renderer draws exactly these stored paths — no decorative
// straight lines.

export const GW = 76;
export const GH = 46;
export const CELLS = GW * GH;

export type TravelMode = "land" | "sea";

/** Biome codes as stored in WorldState.biomes (see sim.ts BIOME_CODE). */
export const LAND_COST: Record<string, number> = {
  B: 1.05, // beach
  G: 1.0, // grass
  F: 1.55, // forest
  d: 1.8, // desert
  W: 2.6, // swamp
  H: 2.2, // hill
  N: 2.5, // snow
  M: 5.2, // mountain pass
};
export const SEA_COST: Record<string, number> = {
  S: 1.0, // sea
  D: 1.18, // deep ocean: slower, riskier without charts
  B: 1.5, // shallows / landing
};

export const cellOf = (x: number, y: number) =>
  Math.max(0, Math.min(GH - 1, Math.round(y))) * GW +
  (((Math.round(x) % GW) + GW) % GW);
export const cellX = (cell: number) => cell % GW;
export const cellY = (cell: number) => Math.floor(cell / GW);
export const wrapX = (x: number) => ((x % GW) + GW) % GW;
/** Signed shortest longitude difference a->b in (-GW/2, GW/2]. */
export const wrapDelta = (a: number, b: number) => {
  let d = b - a;
  if (d > GW / 2) d -= GW;
  else if (d < -GW / 2) d += GW;
  return d;
};
export const distCells = (ax: number, ay: number, bx: number, by: number) =>
  Math.hypot(Math.abs(wrapDelta(ax, bx)), ay - by);

export function biomeCodeAt(biomes: string, x: number, y: number): string {
  const cx = wrapX(Math.round(x));
  const cy = Math.max(0, Math.min(GH - 1, Math.round(y)));
  return biomes[cy * GW + cx] ?? "G";
}
export const isWaterCode = (code: string) => code === "S" || code === "D";
export const isLandCode = (code: string) => !isWaterCode(code);

export function isCoastalCell(biomes: string, x: number, y: number): boolean {
  if (!isLandCode(biomeCodeAt(biomes, x, y))) return false;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (isWaterCode(biomeCodeAt(biomes, x + dx, y + dy))) return true;
  }
  return false;
}

/** Nearest cell passable for the mode within a small search radius. */
export function nearestPassable(
  biomes: string, x: number, y: number, mode: TravelMode, maxR = 6,
): { x: number; y: number } | null {
  const costs = mode === "land" ? LAND_COST : SEA_COST;
  let best: { x: number; y: number; d: number } | null = null;
  for (let dy = -maxR; dy <= maxR; dy++) {
    for (let dx = -maxR; dx <= maxR; dx++) {
      const cx = wrapX(Math.round(x) + dx);
      const cy = Math.round(y) + dy;
      if (cy < 0 || cy >= GH) continue;
      if (costs[biomes[cy * GW + cx] ?? ""] == null) continue;
      const d = Math.hypot(dx, dy);
      if (!best || d < best.d) best = { x: cx, y: cy, d };
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

export interface PathResult {
  /** cell indices from start to goal inclusive */
  cells: number[];
  /** total terrain cost (road/chart adjusted) */
  cost: number;
  /** geometric length in cells */
  length: number;
}

interface PathOpts {
  /** road quality per cell 0..3 (land mode discount) */
  roadQ?: Map<number, number> | null;
  /** version stamp for the road network, part of the cache key */
  roadVersion?: number;
  /** deep-water penalty multiplier (1 = charted, >1 = unknown ocean) */
  deepPenalty?: number;
  /** extra blocked cells (war zone, hazard) */
  blocked?: Set<number> | null;
  /** seasonal cost multiplier (winter land travel, storm season seas) */
  seasonMul?: number;
}

// ---- path cache: terrain is static per world; roads change slowly ----
const pathCache = new Map<string, PathResult | null>();
const MAX_PATH_CACHE = 600;
let biomeHashCache = "";
let biomeHashValue = "";
function biomeHash(biomes: string): string {
  if (biomes === biomeHashCache) return biomeHashValue;
  let h = 2166136261;
  for (let i = 0; i < biomes.length; i++) {
    h ^= biomes.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  biomeHashCache = biomes;
  biomeHashValue = (h >>> 0).toString(36);
  return biomeHashValue;
}
export function clearPathCache() { pathCache.clear(); }

/**
 * A* over the wrapped grid. 8-directional with corner-cut prevention so
 * a diagonal step never slips between two impassable cells (a caravan
 * cannot hop a strait diagonally, a ship cannot cut a cape).
 */
export function findPath(
  biomes: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
  mode: TravelMode,
  opts: PathOpts = {},
): PathResult | null {
  const start = nearestPassable(biomes, from.x, from.y, mode, 4);
  const goal = nearestPassable(biomes, to.x, to.y, mode, 4);
  if (!start || !goal) return null;
  const cacheable = !opts.blocked?.size;
  const key = cacheable
    ? `${biomeHash(biomes)}|${mode}|${start.x},${start.y}>${goal.x},${goal.y}|` +
      `${opts.roadVersion ?? 0}|${opts.deepPenalty ?? 1}|` +
      `${opts.seasonMul ?? 1}`
    : "";
  if (cacheable && pathCache.has(key)) {
    const hit = pathCache.get(key) ?? null;
    return hit ? { cells: [...hit.cells], cost: hit.cost, length: hit.length } : null;
  }
  const costs = mode === "land" ? LAND_COST : SEA_COST;
  const deepPenalty = opts.deepPenalty ?? 1;
  const seasonMul = opts.seasonMul ?? 1;
  const stepCost = (cell: number, diag: boolean): number => {
    const code = biomes[cell] ?? "";
    let base = costs[code];
    if (base == null) return Infinity;
    if (mode === "sea" && code === "D") base *= deepPenalty;
    if (mode === "land" && opts.roadQ) {
      const q = opts.roadQ.get(cell) ?? 0;
      if (q > 0) base *= 1 - Math.min(0.62, q * 0.22);
    }
    return base * (diag ? Math.SQRT2 : 1) * seasonMul;
  };
  const startCell = start.y * GW + start.x;
  const goalCell = goal.y * GW + goal.x;
  if (startCell === goalCell) {
    return { cells: [startCell], cost: 0, length: 0 };
  }
  const gScore = new Float64Array(CELLS).fill(Infinity);
  const cameFrom = new Int32Array(CELLS).fill(-1);
  const closed = new Uint8Array(CELLS);
  // binary heap of [f, cell]
  const heapF: number[] = [];
  const heapC: number[] = [];
  const push = (f: number, c: number) => {
    heapF.push(f); heapC.push(c);
    let i = heapF.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((heapF[parent] as number) <= (heapF[i] as number)) break;
      [heapF[parent], heapF[i]] = [heapF[i] as number, heapF[parent] as number];
      [heapC[parent], heapC[i]] = [heapC[i] as number, heapC[parent] as number];
      i = parent;
    }
  };
  const pop = (): number => {
    const top = heapC[0] as number;
    const lastF = heapF.pop() as number;
    const lastC = heapC.pop() as number;
    if (heapF.length) {
      heapF[0] = lastF; heapC[0] = lastC;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let smallest = i;
        if (l < heapF.length && (heapF[l] as number) < (heapF[smallest] as number)) smallest = l;
        if (r < heapF.length && (heapF[r] as number) < (heapF[smallest] as number)) smallest = r;
        if (smallest === i) break;
        [heapF[smallest], heapF[i]] = [heapF[i] as number, heapF[smallest] as number];
        [heapC[smallest], heapC[i]] = [heapC[i] as number, heapC[smallest] as number];
        i = smallest;
      }
    }
    return top;
  };
  const heuristic = (cell: number) => {
    const dx = Math.abs(wrapDelta(cellX(cell), goal.x));
    const dy = Math.abs(cellY(cell) - goal.y);
    return Math.hypot(dx, dy) * 0.98; // admissible: cheapest step ~1
  };
  gScore[startCell] = 0;
  push(heuristic(startCell), startCell);
  let found = false;
  while (heapF.length) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goalCell) { found = true; break; }
    const cx = cellX(cur), cy = cellY(cur);
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= GH) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = wrapX(cx + dx);
        const nCell = ny * GW + nx;
        if (closed[nCell]) continue;
        if (opts.blocked?.has(nCell) && nCell !== goalCell) continue;
        const diag = dx !== 0 && dy !== 0;
        if (diag) {
          // corner-cut prevention: both orthogonal neighbours must be
          // passable for this mode
          const sideA = cy * GW + nx;
          const sideB = ny * GW + cx;
          if (costs[biomes[sideA] ?? ""] == null ||
              costs[biomes[sideB] ?? ""] == null) continue;
        }
        const step = stepCost(nCell, diag);
        if (!Number.isFinite(step)) continue;
        const g = (gScore[cur] as number) + step;
        if (g < (gScore[nCell] as number)) {
          gScore[nCell] = g;
          cameFrom[nCell] = cur;
          push(g + heuristic(nCell), nCell);
        }
      }
    }
  }
  let result: PathResult | null = null;
  if (found) {
    const cells: number[] = [];
    let cur = goalCell;
    while (cur !== -1) {
      cells.push(cur);
      if (cur === startCell) break;
      cur = cameFrom[cur] as number;
    }
    cells.reverse();
    let length = 0;
    for (let i = 1; i < cells.length; i++) {
      const a = cells[i - 1] as number, b = cells[i] as number;
      length += Math.hypot(
        Math.abs(wrapDelta(cellX(a), cellX(b))), cellY(a) - cellY(b));
    }
    result = { cells, cost: gScore[goalCell] as number, length };
  }
  if (cacheable) {
    if (pathCache.size >= MAX_PATH_CACHE) {
      // drop the oldest quarter (insertion order)
      let drop = MAX_PATH_CACHE / 4;
      for (const k of pathCache.keys()) {
        pathCache.delete(k);
        if (--drop <= 0) break;
      }
    }
    pathCache.set(key, result
      ? { cells: [...result.cells], cost: result.cost, length: result.length }
      : null);
  }
  return result;
}

/** Position along a stored path at progress 0..1 (continuous coords). */
export function pathPosition(
  cells: number[], progress: number,
): { x: number; y: number; cell: number } {
  if (!cells.length) return { x: 0, y: 0, cell: 0 };
  if (cells.length === 1) {
    const c = cells[0] as number;
    return { x: cellX(c), y: cellY(c), cell: c };
  }
  const t = Math.max(0, Math.min(1, progress)) * (cells.length - 1);
  const i = Math.min(cells.length - 2, Math.floor(t));
  const frac = t - i;
  const a = cells[i] as number, b = cells[i + 1] as number;
  const ax = cellX(a), ay = cellY(a);
  const dx = wrapDelta(ax, cellX(b));
  return {
    x: wrapX(ax + dx * frac),
    y: ay + (cellY(b) - ay) * frac,
    cell: frac < 0.5 ? a : b,
  };
}

// ---- landmasses (continents / islands), flood-filled once per terrain ----
let landmassCache: { hash: string; ids: Int16Array; sizes: number[] } | null = null;
export function landmasses(biomes: string): { ids: Int16Array; sizes: number[] } {
  const hash = biomeHash(biomes);
  if (landmassCache?.hash === hash) return landmassCache;
  const ids = new Int16Array(CELLS).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < CELLS; start++) {
    if (ids[start] !== -1) continue;
    if (isWaterCode(biomes[start] ?? "")) { ids[start] = -2; continue; }
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    ids[start] = id;
    while (stack.length) {
      const cur = stack.pop() as number;
      size++;
      const cx = cellX(cur), cy = cellY(cur);
      const neighbours = [
        cy * GW + wrapX(cx - 1), cy * GW + wrapX(cx + 1),
        cy > 0 ? cur - GW : -1, cy < GH - 1 ? cur + GW : -1,
      ];
      for (const n of neighbours) {
        if (n < 0 || ids[n] !== -1) continue;
        if (isWaterCode(biomes[n] ?? "")) { ids[n] = -2; continue; }
        ids[n] = id;
        stack.push(n);
      }
    }
    sizes.push(size);
  }
  landmassCache = { hash, ids, sizes };
  return landmassCache;
}

// ---- known-world bitset (one per civilization) ----
// 3496 cells -> 437 bytes -> ~584 base64 chars in the save. A civ only
// ever learns cells its people have physically seen, sailed past, or
// been told about through trade / maps / books.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function emptyKnown(): Uint8Array {
  return new Uint8Array(Math.ceil(CELLS / 8));
}
export function encodeKnown(bits: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bits.length; i += 3) {
    const a = bits[i] ?? 0, b = bits[i + 1] ?? 0, c = bits[i + 2] ?? 0;
    out += (B64[a >> 2] as string) +
      (B64[((a & 3) << 4) | (b >> 4)] as string) +
      (i + 1 < bits.length ? (B64[((b & 15) << 2) | (c >> 6)] as string) : "=") +
      (i + 2 < bits.length ? (B64[c & 63] as string) : "=");
  }
  return out;
}
const B64REV = new Map([...B64].map((ch, i) => [ch, i]));
export function decodeKnown(text: string | undefined | null): Uint8Array {
  const bits = emptyKnown();
  if (!text) return bits;
  let acc = 0, accBits = 0, idx = 0;
  for (const ch of text) {
    if (ch === "=") break;
    const v = B64REV.get(ch);
    if (v == null) continue;
    acc = (acc << 6) | v;
    accBits += 6;
    if (accBits >= 8) {
      accBits -= 8;
      if (idx < bits.length) bits[idx++] = (acc >> accBits) & 0xff;
    }
  }
  return bits;
}
export const knowsCell = (bits: Uint8Array, cell: number) =>
  ((bits[cell >> 3] ?? 0) >> (cell & 7)) & 1 ? true : false;
/** Mark a disc of cells known; returns how many were newly learned. */
export function markKnownDisc(
  bits: Uint8Array, cx: number, cy: number, radius: number,
): number {
  let added = 0;
  const r = Math.ceil(radius);
  for (let dy = -r; dy <= r; dy++) {
    const y = Math.round(cy) + dy;
    if (y < 0 || y >= GH) continue;
    for (let dx = -r; dx <= r; dx++) {
      if (Math.hypot(dx, dy) > radius) continue;
      const cell = y * GW + wrapX(Math.round(cx) + dx);
      const byte = cell >> 3, bit = 1 << (cell & 7);
      if (!((bits[byte] ?? 0) & bit)) {
        bits[byte] = (bits[byte] ?? 0) | bit;
        added++;
      }
    }
  }
  return added;
}
export function markKnownPath(bits: Uint8Array, cells: number[], radius: number): number {
  let added = 0;
  for (const cell of cells) {
    added += markKnownDisc(bits, cellX(cell), cellY(cell), radius);
  }
  return added;
}
/** Merge another civ's knowledge (map trade, books, conquest archives). */
export function mergeKnown(dst: Uint8Array, src: Uint8Array, fraction = 1): number {
  let added = 0;
  for (let i = 0; i < dst.length; i++) {
    const before = dst[i] ?? 0;
    let merged = before | (src[i] ?? 0);
    if (fraction < 1) {
      // partial transfer: only some of the unknown cells are legible
      let keep = before;
      for (let bit = 0; bit < 8; bit++) {
        const mask = 1 << bit;
        if ((merged & mask) && !(before & mask) &&
            ((i * 8 + bit) % 10) / 10 < fraction) keep |= mask;
      }
      merged = keep;
    }
    if (merged !== before) {
      for (let bit = 0; bit < 8; bit++) {
        if ((merged & (1 << bit)) && !(before & (1 << bit))) added++;
      }
      dst[i] = merged;
    }
  }
  return added;
}
export function countKnown(bits: Uint8Array): number {
  let n = 0;
  for (const byte of bits) {
    let v = byte;
    while (v) { v &= v - 1; n++; }
  }
  return n;
}
