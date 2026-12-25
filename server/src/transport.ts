// Transport network: roads, bridges/ferries, ports and hubs that grow
// from real traffic demand and are paid for with real materials.
//
// Every caravan/expedition that traverses a cell records usage. Where
// traffic is heavy and a nearby tribe/state can pay stone and labour,
// a track becomes a road, then a paved road; unused roads decay.
// Road quality discounts land pathfinding cost (geography.ts), so the
// network genuinely shortens journeys instead of decorating the map.
// Ports are the coastal settlements with port buildings; hub score is
// derived from routes, ships and markets that actually meet there.

import { cellOf, cellX, cellY, distCells, isCoastalCell } from "./geography";
import { clamp, r1, type EmpireCtx } from "./empire";
import type { RngLike } from "./culture";
import type { Tribe, WorldState } from "./sim";

export interface RoadCell {
  cell: number;
  /** 1 track, 2 road, 3 paved / bridge / ferry crossing */
  q: number;
  /** traffic recorded since last yearly settlement */
  use: number;
  builtYear: number;
  /** tribe that maintains it (pays upkeep), if any */
  maintainerTribeId: number | null;
}

export const MAX_ROAD_CELLS = 1100;

export function roadQualityMap(s: WorldState): Map<number, number> {
  const map = new Map<number, number>();
  for (const road of s.roads ?? []) map.set(road.cell, road.q);
  return map;
}
/** Fingerprint of the road network for the path cache: any change to
 *  which cells carry which quality re-plans paths, and two worlds with
 *  different networks never share cached routes (determinism). */
export function roadVersion(s: WorldState): number {
  let h = 2166136261;
  for (const r of s.roads ?? []) {
    h ^= r.cell * 4 + r.q;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Record traffic along a traversed path (caravans, expeditions, armies). */
export function recordTraffic(s: WorldState, cells: number[], weight = 1) {
  if (!Array.isArray(s.roads)) s.roads = [];
  if (!Array.isArray(s.trafficCells)) s.trafficCells = [];
  const byCell = new Map(s.trafficCells.map((t) => [t.cell, t]));
  for (const cell of cells) {
    const entry = byCell.get(cell);
    if (entry) entry.use += weight;
    else if (s.trafficCells.length < 1600) {
      const fresh = { cell, use: weight };
      s.trafficCells.push(fresh);
      byCell.set(cell, fresh);
    }
  }
}

export interface PortInfo {
  tribeId: number;
  name: string;
  x: number; y: number;
  nationId: number | null;
  civId: number;
  tier: number;
  hubScore: number;
  ships: number;
}

/** Ports are real coastal settlements with harbour buildings (or, early
 *  on, a coastal camp with sailing knowledge and a fair). */
export function portsOf(s: WorldState, ctx: EmpireCtx): PortInfo[] {
  const ports: PortInfo[] = [];
  for (const tribe of ctx.aliveTribes(s)) {
    const harbour = tribe.urban?.buildings.port ?? 0;
    const coastal = isCoastalCell(s.biomes, tribe.x, tribe.y) ||
      (tribe.settlements ?? []).some((st) =>
        isCoastalCell(s.biomes, st.x, st.y));
    if (!coastal) continue;
    if (harbour === 0 && !(ctx.hasAdv(tribe, "sailing") && tribe.fair)) continue;
    const routes = (s.routes ?? []).filter((rt) =>
      rt.a === tribe.id || rt.b === tribe.id).length;
    const ships = (s.ships ?? []).filter((sh) =>
      sh.homeTribeId === tribe.id && sh.phase !== "wrecked").length;
    ports.push({
      tribeId: tribe.id, name: tribe.cityName, x: tribe.x, y: tribe.y,
      nationId: tribe.stateId, civId: tribe.civId,
      tier: tribe.urban?.tier ?? 0,
      hubScore: Math.round(clamp(
        harbour * 16 + routes * 5 + ships * 4 + (tribe.market ?? 0) * 0.4 +
        (tribe.fair ? 10 : 0), 0, 100)),
      ships,
    });
  }
  return ports.sort((a, b) => b.hubScore - a.hubScore);
}

function nearestTribe(
  s: WorldState, ctx: EmpireCtx, x: number, y: number, maxDist: number,
): Tribe | undefined {
  let best: Tribe | undefined;
  let bestD = maxDist;
  for (const tribe of ctx.aliveTribes(s)) {
    const d = distCells(x, y, tribe.x, tribe.y);
    if (d < bestD) { bestD = d; best = tribe; }
  }
  return best;
}

/** Yearly road settlement: build/upgrade where traffic demands and a
 *  maintainer can pay; decay where nobody travels or pays. */
export function tickTransportYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.roads)) s.roads = [];
  if (!Array.isArray(s.trafficCells)) s.trafficCells = [];
  const roadByCell = new Map(s.roads.map((road) => [road.cell, road]));
  // construction from recorded demand, busiest cells first
  const demand = [...s.trafficCells].sort((a, b) => b.use - a.use);
  let built = 0;
  for (const entry of demand) {
    if (built >= 40) break;
    const existing = roadByCell.get(entry.cell);
    const targetQ = entry.use >= 13 ? 3 : entry.use >= 6.5 ? 2 : entry.use >= 2.6 ? 1 : 0;
    if (!targetQ || (existing && existing.q >= targetQ)) continue;
    if (!existing && s.roads.length >= MAX_ROAD_CELLS) continue;
    const x = cellX(entry.cell), y = cellY(entry.cell);
    const maintainer = nearestTribe(s, ctx, x, y, 9);
    if (!maintainer) continue;
    const pop = ctx.popOf(ctx.members(s, maintainer.id));
    if (pop < 90) continue;
    const stoneCost = 6 + targetQ * 7;
    const woodCost = 4 + targetQ * 4;
    if (maintainer.store.stone < stoneCost * 1.15 ||
        maintainer.store.wood < woodCost * 1.15) continue;
    maintainer.store.stone -= stoneCost;
    maintainer.store.wood -= woodCost;
    const code = s.biomes[entry.cell] ?? "";
    const isCrossing = code === "W" || code === "B";
    if (existing) {
      existing.q = targetQ;
      existing.maintainerTribeId = maintainer.id;
    } else {
      const road: RoadCell = {
        cell: entry.cell, q: targetQ, use: 0, builtYear: s.year,
        maintainerTribeId: maintainer.id,
      };
      s.roads.push(road);
      roadByCell.set(entry.cell, road);
    }
    built++;
    if (targetQ >= 2 && r.chance(0.16)) {
      ctx.addEvent(s, "建设",
        `${maintainer.name}修建${isCrossing ? "渡口与桥梁" : "驿道"}`,
        `商队与行人把${maintainer.cityName}附近的路踩得越来越忙，${maintainer.name}出石料与木材，把它修成${targetQ >= 3 ? "石板大道" : "坚实的道路"}${isCrossing ? "，沼泽与滩涂上架起了木桥与渡口" : ""}。往后的商队走得更快，损耗也更少。`,
        maintainer.civId, { tribeId: maintainer.id });
    }
  }
  // upkeep & decay: maintained roads hold, abandoned ones crumble
  const trafficByCell = new Map(s.trafficCells.map((t) => [t.cell, t.use]));
  for (const road of s.roads) {
    road.use = trafficByCell.get(road.cell) ?? 0;
    const maintainer = road.maintainerTribeId != null
      ? ctx.tribeById(s, road.maintainerTribeId) : undefined;
    if (maintainer?.alive && road.q >= 2 && r.chance(0.5)) {
      const upkeep = road.q * 1.6;
      if (maintainer.store.stone >= upkeep) {
        maintainer.store.stone -= upkeep;
        continue;
      }
    }
    if (road.use < 2 && r.chance(0.22)) road.q -= 1;
    else if (road.use < 5 && r.chance(0.07)) road.q -= 1;
  }
  s.roads = s.roads.filter((road) => road.q >= 1);
  // traffic memory fades; routes must keep earning their road
  for (const entry of s.trafficCells) entry.use *= 0.58;
  s.trafficCells = s.trafficCells.filter((t) => t.use >= 0.8);
  // hub ports grow markets from real convergence
  for (const port of portsOf(s, ctx).slice(0, 8)) {
    if (port.hubScore < 42) continue;
    const tribe = ctx.tribeById(s, port.tribeId);
    if (tribe) tribe.market = clamp((tribe.market ?? 0) + 0.8, 0, 100);
  }
}

/** Transport cost multiplier for a journey: roads, season, hazards. */
export function transportFactor(
  s: WorldState, cells: number[], season: number,
): number {
  if (!cells.length) return 1;
  const quality = roadQualityMap(s);
  const roaded = cells.filter((c) => (quality.get(c) ?? 0) >= 2).length;
  const roadShare = roaded / cells.length;
  const seasonMul = season === 3 ? 1.22 : season === 1 ? 0.96 : 1;
  return r1((1 - roadShare * 0.34) * seasonMul * 100) / 100;
}

export { cellOf };
