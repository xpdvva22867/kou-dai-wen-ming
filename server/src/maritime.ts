// Maritime layer: shipbuilding, crews, sailing, storms, sea trade.
//
// Ships are built over seasons from real timber/hide/ore by real
// shipwrights at real ports; crews are named residents withdrawn from
// civilian labour; routes are A* sea paths that never cross land;
// storms damage hulls and cargo and can wreck a ship with its crew.
// Sea trade moves larger cargoes cheaper than caravans, pays tariffs,
// enriches companies and ports, and carries knowledge and culture
// between coasts that land routes cannot reach.

import {
  cellOf, cellX, cellY, distCells, findPath, isCoastalCell,
  isWaterCode, nearestPassable, pathPosition,
} from "./geography";
import { clamp, noteContact, r1, type EmpireCtx } from "./empire";
import { collectTariff } from "./commerce";
import { handleMigrantArrival } from "./exploration";
import type { RngLike } from "./culture";
import type {
  Resident, ResourceKind, Store, Tribe, WorldState,
} from "./sim";

export type ShipKind = "fishing" | "merchant" | "ocean" | "explorer" | "warship";
export const SHIP_KIND_LABELS: Record<ShipKind, string> = {
  fishing: "渔船", merchant: "商船", ocean: "远洋船",
  explorer: "探险船", warship: "战船",
};
export type ShipMission =
  | "idle" | "trade" | "fish" | "explore" | "patrol" | "supply" | "migrate";

export interface Ship {
  id: number;
  name: string;
  kind: ShipKind;
  civId: number;
  nationId: number | null;
  companyId: number | null;
  homeTribeId: number;
  homePort: string;
  ownerName: string;
  captainId: number | null;
  captainName: string;
  crewIds: number[];
  passengerIds: number[];
  phase: "building" | "idle" | "sailing" | "repair" | "wrecked";
  mission: ShipMission;
  x: number; y: number;
  path: number[];
  progress: number;
  fromTribeId: number | null;
  toTribeId: number | null;
  cargo: Partial<Store>;
  capacity: number;
  durability: number; // 0..100
  buildProgress: number;
  buildNeeded: number;
  distanceSailed: number;
  voyages: number;
  foundedYear: number;
  wreckedYear: number | null;
  /** cells seen this voyage; merged into the civ's known world on arrival */
  seenPath: number[];
  targetX: number | null;
  targetY: number | null;
  history: string[];
}

export const MAX_SHIPS = 150;

const SHIP_SPEC: Record<ShipKind, {
  capacity: number; crew: number; buildSeasons: number;
  cost: Partial<Store>; speed: number; deepOk: boolean;
}> = {
  fishing: { capacity: 60, crew: 6, buildSeasons: 2, speed: 5.5, deepOk: false,
    cost: { wood: 34, hide: 8 } },
  merchant: { capacity: 320, crew: 14, buildSeasons: 5, speed: 7.5, deepOk: false,
    cost: { wood: 130, hide: 26, ore: 8 } },
  ocean: { capacity: 560, crew: 24, buildSeasons: 8, speed: 9.5, deepOk: true,
    cost: { wood: 240, hide: 44, ore: 22 } },
  explorer: { capacity: 240, crew: 16, buildSeasons: 6, speed: 9, deepOk: true,
    cost: { wood: 160, hide: 34, ore: 12 } },
  warship: { capacity: 180, crew: 30, buildSeasons: 7, speed: 8.5, deepOk: true,
    cost: { wood: 210, hide: 30, ore: 34 } },
};

const SHIP_NAMES = [
  "逐浪号", "远望号", "晨星号", "潮汐号", "信风号", "归帆号", "沧海号",
  "望乡号", "破晓号", "鲸歌号", "云帆号", "听涛号", "逐星号", "海燕号",
  "长风号", "明月号", "沧澜号", "远航号", "拾贝号", "听风号",
];

function tribeShips(s: WorldState, tribeId: number): Ship[] {
  return (s.ships ?? []).filter((sh) => sh.homeTribeId === tribeId &&
    sh.phase !== "wrecked");
}

function canBuild(s: WorldState, ctx: EmpireCtx, tribe: Tribe,
  kind: ShipKind): boolean {
  if (!isCoastalCell(s.biomes, tribe.x, tribe.y) &&
      !(tribe.settlements ?? []).some((st) =>
        isCoastalCell(s.biomes, st.x, st.y))) return false;
  switch (kind) {
    case "fishing":
      return ctx.hasTech(tribe, "fishing") && ctx.hasTech(tribe, "woodTools");
    case "merchant":
      return ctx.hasAdv(tribe, "sailing") &&
        (tribe.urban?.buildings.port ?? 0) > 0;
    case "ocean":
      return ctx.hasAdv(tribe, "shipbuilding") &&
        (tribe.urban?.buildings.port ?? 0) > 0;
    case "explorer":
      return (ctx.hasAdv(tribe, "cartography") ||
        ctx.hasAdv(tribe, "shipbuilding")) &&
        (tribe.urban?.buildings.port ?? 0) > 0;
    case "warship":
      return tribe.stateId != null && ctx.hasAdv(tribe, "sailing") &&
        (tribe.urban?.buildings.port ?? 0) > 0;
  }
}

function recruitCrew(
  s: WorldState, r: RngLike, ctx: EmpireCtx, tribe: Tribe, want: number,
): Resident[] {
  const candidates = ctx.members(s, tribe.id)
    .filter((p) => p.age >= 16 && p.age <= 54 && !p.armyId && !p.shipId &&
      p.id !== tribe.leaderId && p.preg === 0)
    .sort((a, b) => {
      const score = (p: Resident) =>
        (p.job === "sailor" ? 42 : 0) + (p.job === "fisher" ? 24 : 0) +
        (p.job === "explorer" ? 16 : 0) +
        p.skills.fish * 0.4 + p.skills.explore * 0.3 +
        (p.pers?.brave ?? 50) * 0.26 + r.range(0, 8);
      return score(b) - score(a);
    });
  const taken: Resident[] = [];
  let people = 0;
  for (const p of candidates) {
    if (people >= want) break;
    taken.push(p);
    people += p.n;
  }
  return taken;
}

export function launchShipbuilding(
  s: WorldState, r: RngLike, ctx: EmpireCtx, tribe: Tribe, kind: ShipKind,
): Ship | null {
  if ((s.ships ?? []).filter((sh) => sh.phase !== "wrecked").length >= MAX_SHIPS) {
    return null;
  }
  if (!canBuild(s, ctx, tribe, kind)) return null;
  const spec = SHIP_SPEC[kind];
  const nation = ctx.nationOf(s, tribe);
  const company = (s.companies ?? []).find((c) => c.alive &&
    c.homeTribeId === tribe.id && c.kind !== "bank" && c.assets > 90);
  const ship: Ship = {
    id: s.nextId++,
    name: `${tribe.cityName.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "")}·${r.pick(SHIP_NAMES)}`,
    kind, civId: tribe.civId, nationId: nation?.id ?? null,
    companyId: company?.id ?? null,
    homeTribeId: tribe.id, homePort: tribe.cityName,
    ownerName: company?.name ?? nation?.name ?? tribe.name,
    captainId: null, captainName: "",
    crewIds: [], passengerIds: [],
    phase: "building", mission: "idle",
    x: tribe.x, y: tribe.y, path: [], progress: 0,
    fromTribeId: null, toTribeId: null,
    cargo: {}, capacity: spec.capacity,
    durability: 100, buildProgress: 0, buildNeeded: spec.buildSeasons,
    distanceSailed: 0, voyages: 0,
    foundedYear: s.year, wreckedYear: null,
    seenPath: [], targetX: null, targetY: null,
    history: [`${s.year}年在${tribe.cityName}船坞开工建造`],
  };
  if (!Array.isArray(s.ships)) s.ships = [];
  s.ships.push(ship);
  if (company) {
    const invest = Math.min(company.assets * 0.3, 80);
    company.assets = r1(company.assets - invest);
    ctx.ledger(s, "投资", company.name, ship.name,
      `出资建造${SHIP_KIND_LABELS[kind]}`, invest);
  }
  ctx.addEvent(s, "航海", `${tribe.cityName}开工建造${SHIP_KIND_LABELS[kind]}「${ship.name}」`,
    `${tribe.name}的船匠在${tribe.cityName}的船坞铺下龙骨：${SHIP_KIND_LABELS[kind]}「${ship.name}」需要约${spec.buildSeasons}个季节的工时与真实的木材、兽皮${spec.cost.ore ? "与铁件" : ""}。` +
    `${company ? `出资方是${company.name}。` : ""}海洋的门，正在一钉一铆地打开。`,
    tribe.civId, { nationId: nation?.id ?? null, tribeId: tribe.id,
      entityKind: "ship", entityId: ship.id });
  return ship;
}

function assignCrew(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship, tribe: Tribe,
): boolean {
  const spec = SHIP_SPEC[ship.kind];
  const crew = recruitCrew(s, r, ctx, tribe, spec.crew);
  if (crew.reduce((a, p) => a + p.n, 0) < spec.crew * 0.55) return false;
  ship.crewIds = crew.map((p) => p.id);
  for (const p of crew) {
    p.shipId = ship.id;
    ctx.noteRecruited(s, p.n);
    if (p.job !== "general") p.job = "sailor";
    ctx.log(p, `${s.year}年登上${ship.name}，成为船员。`);
  }
  const captain = [...crew].sort((a, b) =>
    ((b.skills.explore + b.skills.fish) + (b.pers?.brave ?? 50) * 0.5 +
      (b.fame ?? 0)) -
    ((a.skills.explore + a.skills.fish) + (a.pers?.brave ?? 50) * 0.5 +
      (a.fame ?? 0)))[0] as Resident;
  ship.captainId = captain.id;
  ship.captainName = captain.name;
  captain.notable = true;
  captain.title = captain.title ?? "船长";
  ctx.addMem(captain, `${s.year}年成为${ship.name}船长`);
  return true;
}

function releaseCrew(s: WorldState, ctx: EmpireCtx, ship: Ship, note: string) {
  for (const id of [...ship.crewIds, ...ship.passengerIds]) {
    const p = s.residents.find((q) => q.id === id);
    if (!p) continue;
    p.shipId = null;
    if (p.job === "sailor") p.job = "none";
    ctx.log(p, `${s.year}年，${note}`);
  }
  ship.crewIds = [];
  ship.passengerIds = [];
}

/** Deep-water penalty from the civ's charting knowledge. */
export function deepPenaltyFor(s: WorldState, ctx: EmpireCtx, tribe: Tribe): number {
  let penalty = 1.85;
  if (ctx.hasAdv(tribe, "sailing")) penalty -= 0.3;
  if (ctx.hasAdv(tribe, "cartography")) penalty -= 0.3;
  if (ctx.hasAdv(tribe, "compass")) penalty -= 0.25;
  if (ctx.hasAdv(tribe, "navInstruments")) penalty -= 0.25;
  if (ctx.hasAdv(tribe, "oceanSail")) penalty -= 0.2;
  if (ctx.hasAdv(tribe, "globalCartography")) penalty -= 0.15;
  void s;
  return clamp(penalty, 1.0, 1.9);
}

function dispatchShip(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship,
  mission: ShipMission, to: { x: number; y: number },
  toTribeId: number | null,
): boolean {
  const home = ctx.tribeById(s, ship.homeTribeId);
  if (!home) return false;
  const path = findPath(s.biomes, { x: ship.x, y: ship.y }, to, "sea", {
    deepPenalty: deepPenaltyFor(s, ctx, home),
  });
  if (!path || path.cells.length < 2) return false;
  // non-ocean ships hug the coast: refuse routes with long deep stretches
  if (!SHIP_SPEC[ship.kind].deepOk) {
    const deepCells = path.cells.filter((c) => s.biomes[c] === "D").length;
    if (deepCells > 7) return false;
  }
  ship.path = path.cells;
  ship.progress = 0;
  ship.phase = "sailing";
  ship.mission = mission;
  ship.fromTribeId = ship.homeTribeId;
  ship.toTribeId = toTribeId;
  ship.targetX = to.x;
  ship.targetY = to.y;
  ship.seenPath = [path.cells[0] as number];
  void r;
  return true;
}

/** Yearly shipbuilding decisions (seasonal construction below). */
export function tickMaritimeYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.ships)) s.ships = [];
  for (const tribe of ctx.aliveTribes(s)) {
    const pop = ctx.popOf(ctx.members(s, tribe.id));
    if (pop < 110) continue;
    const mine = tribeShips(s, tribe.id);
    const coastal = isCoastalCell(s.biomes, tribe.x, tribe.y) ||
      (tribe.settlements ?? []).some((st) =>
        isCoastalCell(s.biomes, st.x, st.y));
    if (!coastal) continue;
    const nation = ctx.nationOf(s, tribe);
    // fishing boats first: food from the sea
    if (!mine.some((sh) => sh.kind === "fishing") &&
        canBuild(s, ctx, tribe, "fishing") && r.chance(0.5)) {
      launchShipbuilding(s, r, ctx, tribe, "fishing");
      continue;
    }
    if (mine.length >= 4) continue;
    const surplusWood = tribe.store.wood > pop * 0.55;
    if (!surplusWood) continue;
    if (canBuild(s, ctx, tribe, "ocean") &&
        !mine.some((sh) => sh.kind === "ocean" || sh.kind === "explorer") &&
        r.chance(0.42)) {
      launchShipbuilding(s, r, ctx, tribe,
        ctx.hasAdv(tribe, "cartography") && r.chance(0.55)
          ? "explorer" : "ocean");
    } else if (canBuild(s, ctx, tribe, "merchant") &&
        mine.filter((sh) => sh.kind === "merchant").length < 2 &&
        (tribe.market ?? 0) > 26 && r.chance(0.45)) {
      launchShipbuilding(s, r, ctx, tribe, "merchant");
    } else if (nation && canBuild(s, ctx, tribe, "warship") &&
        !mine.some((sh) => sh.kind === "warship") &&
        nation.treasury > nation.pop * 0.24 && r.chance(0.34)) {
      launchShipbuilding(s, r, ctx, tribe, "warship");
    }
  }
  // retire wrecks to the archive, bounded
  const wrecks = s.ships.filter((sh) => sh.phase === "wrecked");
  if (s.ships.length > MAX_SHIPS + 24 && wrecks.length > 24) {
    const keep = new Set(wrecks.slice(-24).map((sh) => sh.id));
    s.ships = s.ships.filter((sh) => sh.phase !== "wrecked" || keep.has(sh.id));
  }
}

/** Seasonal ship construction, sailing, storms and arrivals. */
export function tickMaritimeSeason(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.ships)) s.ships = [];
  // crew lists only ever name the living
  const aliveIds = new Set(s.residents
    .filter((p) => p.tribeId != null).map((p) => p.id));
  for (const ship of s.ships) {
    ship.crewIds = ship.crewIds.filter((id) => aliveIds.has(id));
    ship.passengerIds = ship.passengerIds.filter((id) => aliveIds.has(id));
    if (ship.captainId != null && !aliveIds.has(ship.captainId)) {
      ship.captainId = null;
    }
  }
  for (const ship of [...s.ships]) {
    const home = ctx.tribeById(s, ship.homeTribeId);
    if (ship.phase === "building") {
      if (!home?.alive) { ship.phase = "wrecked"; ship.wreckedYear = s.year; continue; }
      const spec = SHIP_SPEC[ship.kind];
      // materials are consumed gradually from the real store; a poor
      // season stalls the hull on the slipway
      const perSeason = (kind: ResourceKind) =>
        ((spec.cost[kind] ?? 0) / spec.buildSeasons);
      const afford = (["wood", "hide", "ore"] as ResourceKind[])
        .every((k) => home.store[k] >= perSeason(k) * 0.8);
      if (!afford) continue;
      for (const k of ["wood", "hide", "ore"] as ResourceKind[]) {
        home.store[k] = Math.max(0, home.store[k] - perSeason(k));
      }
      const shipwrights = ctx.members(s, home.id)
        .filter((p) => p.job === "artisan" || p.job === "builder").length;
      ship.buildProgress += shipwrights >= 3 ? 1.25 : 0.85;
      if (ship.buildProgress >= ship.buildNeeded) {
        ship.phase = "idle";
        ship.x = home.x; ship.y = home.y;
        ship.history.push(`${s.year}年下水，停泊${home.cityName}`);
        ctx.addEvent(s, "航海", `${SHIP_KIND_LABELS[ship.kind]}「${ship.name}」下水`,
          `历经${ship.buildNeeded}个季节的建造，${ship.name}在${home.cityName}滑入水中。船匠、木料与铁件都来自真实的劳作——现在它需要船员、货物与一个目的地。`,
          ship.civId, { nationId: ship.nationId, tribeId: home.id,
            entityKind: "ship", entityId: ship.id });
      }
      continue;
    }
    if (ship.phase === "repair") {
      if (!home?.alive) continue;
      const cost = Math.min(home.store.wood, 14);
      home.store.wood -= cost;
      ship.durability = clamp(ship.durability + 16 + cost * 0.5, 0, 100);
      if (ship.durability > 78) {
        ship.phase = "idle";
        ship.history.push(`${s.year}年在${home.cityName}修复完成`);
      }
      continue;
    }
    if (ship.phase === "idle") {
      if (!home?.alive) {
        releaseCrew(s, ctx, ship, `${ship.name}因母港衰亡被弃置`);
        ship.phase = "wrecked";
        ship.wreckedYear = s.year;
        continue;
      }
      ship.x = home.x; ship.y = home.y;
      if (ship.durability < 42) { ship.phase = "repair"; continue; }
      // ensure a crew before sailing anywhere
      const livingCrew = ship.crewIds.filter((id) =>
        s.residents.some((p) => p.id === id));
      ship.crewIds = livingCrew;
      if (livingCrew.length < 2) {
        if (!assignCrew(s, r, ctx, ship, home)) continue;
      }
      decideMission(s, r, ctx, ship, home);
      continue;
    }
    if (ship.phase === "sailing") {
      sailSeason(s, r, ctx, ship);
    }
  }
}

function decideMission(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship, home: Tribe,
) {
  const pop = ctx.popOf(ctx.members(s, home.id));
  if (ship.kind === "fishing") {
    // sail to a nearby fishing ground and back
    const grounds = s.nodes.filter((nd) => nd.kind === "fish" &&
      nd.amount > 40 && distCells(home.x, home.y, nd.x, nd.y) < 13)
      .sort((a, b) => b.amount - a.amount)[0];
    if (grounds) {
      dispatchShip(s, r, ctx, ship, "fish",
        { x: grounds.x, y: grounds.y }, null);
    }
    return;
  }
  if (ship.kind === "warship") {
    // patrol the home coast; presence deters raiders and pirates
    const coast = nearestPassable(s.biomes,
      home.x + r.range(-7, 7), home.y + r.range(-5, 5), "sea", 5);
    if (coast && r.chance(0.7)) {
      dispatchShip(s, r, ctx, ship, "patrol", coast, null);
    }
    home.defenseBonus = clamp((home.defenseBonus ?? 0) + 0.6, 0, 22);
    return;
  }
  // explorer / ocean ships seek unknown coasts when the civ's map is thin
  const civ = s.civs.find((c) => c.id === ship.civId);
  const knownPct = (civ?.knownCells ?? 0) / (76 * 46) * 100;
  if ((ship.kind === "explorer" || ship.kind === "ocean") &&
      knownPct < 62 && r.chance(0.62)) {
    const target = unknownCoastTarget(s, ship, home);
    if (target && dispatchShip(s, r, ctx, ship, "explore", target, null)) {
      ship.history.push(`${s.year}年启程探索未知海岸`);
      if (r.chance(0.65)) {
        ctx.addEvent(s, "探索", `${ship.name}启程探索未知海域`,
          `船长${ship.captainName}带着${ship.crewIds.length}名船员与数月的补给离开${home.cityName}，驶向海图上的空白。${ctx.hasAdv(home, "compass") ? "指南针在罗盘盒里稳稳指向南方。" : "他们靠星辰与洋流辨认方向。"}没人知道空白之后是大陆、岛屿还是无尽的海。`,
          ship.civId, { nationId: ship.nationId, tribeId: home.id,
            residentId: ship.captainId, entityKind: "ship",
            entityId: ship.id });
      }
      return;
    }
  }
  // supply an overseas settlement of the same nation/civ that needs it
  const overseas = (s.overseas ?? []).find((o) => o.alive &&
    (o.motherNationId === ship.nationId || o.motherCivId === ship.civId) &&
    o.supplyNeed > 0.45);
  if (overseas) {
    const targetTribe = ctx.tribeById(s, overseas.tribeId);
    if (targetTribe) {
      const load = Math.min(ship.capacity * 0.7,
        Math.max(0, home.store.food - pop * 1.1));
      if (load > 30) {
        home.store.food -= load;
        ship.cargo = { food: Math.round(load) };
        if (dispatchShip(s, r, ctx, ship, "supply",
            { x: targetTribe.x, y: targetTribe.y }, targetTribe.id)) {
          return;
        }
        home.store.food += load;
        ship.cargo = {};
      }
    }
  }
  // sea trade: best price-difference coastal partner reachable by water
  let best: { tribe: Tribe; give: ResourceKind; get: ResourceKind;
    gain: number } | null = null;
  for (const other of ctx.aliveTribes(s)) {
    if (other.id === home.id) continue;
    if (!isCoastalCell(s.biomes, other.x, other.y)) continue;
    const dist = distCells(home.x, home.y, other.x, other.y);
    if (dist < 5 || dist > 52) continue;
    const rel = ctx.relationBetween(s, home.id, other.id);
    if (rel.score < -30 && !rel.allied) continue;
    if ((s.stateWars ?? []).some((w) => w.phase === "war" &&
        ((w.a === home.stateId && w.b === other.stateId) ||
         (w.a === other.stateId && w.b === home.stateId)))) continue;
    const popOther = ctx.popOf(ctx.members(s, other.id));
    for (const give of ["food", "wood", "hide", "ore", "stone"] as ResourceKind[]) {
      const surplus = ctx.surplusOf(home, pop, give);
      if (surplus < 36) continue;
      for (const get of ["food", "wood", "hide", "ore", "stone"] as ResourceKind[]) {
        if (get === give) continue;
        if (ctx.surplusOf(other, popOther, get) < 26) continue;
        const gain = (other.prices[give] / Math.max(home.prices[give], 0.05)) +
          (home.prices[get] / Math.max(other.prices[get], 0.05)) -
          dist * 0.012;
        if (!best || gain > best.gain) best = { tribe: other, give, get, gain };
      }
    }
  }
  if (!best || best.gain < 1.5) return;
  const load = Math.round(Math.min(ship.capacity * 0.82,
    ctx.surplusOf(home, pop, best.give) * 0.6));
  if (load < 30) return;
  home.store[best.give] -= load;
  ship.cargo = { [best.give]: load };
  ship.targetX = best.tribe.x;
  ship.targetY = best.tribe.y;
  // remember the intended exchange in history for arrival settlement
  ship.history.push(`载${load}份货物赴${best.tribe.cityName}贸易`);
  if (!dispatchShip(s, r, ctx, ship, "trade",
      { x: best.tribe.x, y: best.tribe.y }, best.tribe.id)) {
    home.store[best.give] += load;
    ship.cargo = {};
  }
}

/** Pick an unknown coastal cell to explore: sample the civ's unknown
 *  land cells, prefer reachable ones at a challenging distance. */
function unknownCoastTarget(
  s: WorldState, ship: Ship, home: Tribe,
): { x: number; y: number } | null {
  const civ = s.civs.find((c) => c.id === ship.civId);
  const known = civ?.knownMap;
  // decode lazily via geography helpers in exploration; here use the
  // stored known-cell count heuristic + node knowledge as a proxy when
  // the bitset is absent
  void known;
  let best: { x: number; y: number; score: number } | null = null;
  for (let i = 0; i < 220; i++) {
    const x = Math.floor((i * 37 + ship.id * 13) % 76);
    const y = Math.floor((i * 17 + ship.id * 7) % 46);
    const code = s.biomes[y * 76 + x] ?? "";
    if (isWaterCode(code)) continue;
    if (!isCoastalCell(s.biomes, x, y)) continue;
    const dist = distCells(home.x, home.y, x, y);
    if (dist < 13 || dist > 44) continue;
    const nearKnownTribe = (s.tribes ?? []).some((t) => t.alive &&
      distCells(t.x, t.y, x, y) < 6);
    const score = dist - (nearKnownTribe ? 14 : 0) +
      ((i * 29) % 10);
    if (!best || score > best.score) best = { x, y, score };
  }
  return best ? { x: best.x, y: best.y } : null;
}

function sailSeason(s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship) {
  const home = ctx.tribeById(s, ship.homeTribeId);
  const spec = SHIP_SPEC[ship.kind];
  const seasonMul = s.season === 3 ? 0.78 : s.season === 1 ? 1.12 : 1;
  const chartBonus = home && ctx.hasAdv(home, "navInstruments") ? 1.14
    : home && ctx.hasAdv(home, "compass") ? 1.07 : 1;
  const cellsPerSeason = spec.speed * seasonMul * chartBonus;
  const totalCells = Math.max(ship.path.length - 1, 1);
  const before = ship.progress;
  ship.progress = clamp(ship.progress + cellsPerSeason / totalCells, 0, 1);
  ship.distanceSailed += (ship.progress - before) * totalCells;
  const pos = pathPosition(ship.path, ship.progress);
  ship.x = pos.x; ship.y = pos.y;
  // record seen cells along the sailed stretch
  const fromIdx = Math.floor(before * totalCells);
  const toIdx = Math.ceil(ship.progress * totalCells);
  for (let i = fromIdx; i <= toIdx && i < ship.path.length; i++) {
    const cell = ship.path[i] as number;
    if (!ship.seenPath.includes(cell)) ship.seenPath.push(cell);
  }
  for (const id of ship.crewIds) {
    const p = s.residents.find((q) => q.id === id);
    if (p) {
      p.x = ship.x; p.y = ship.y;
      p.act = { kind: "sail", x: ship.x, y: ship.y, nodeId: null };
      p.skills.explore = r1(clamp(p.skills.explore + 0.22, 1, 98));
    }
  }
  // storms: deep water + winter + hazards; charts and hull quality help
  const hereCode = s.biomes[pos.cell] ?? "";
  const hazardHere = (s.hazards ?? []).some((h) =>
    distCells(h.x, h.y, ship.x, ship.y) <= h.radius);
  const stormP = (hereCode === "D" ? 0.075 : 0.032) *
    (s.season === 3 ? 1.7 : s.season === 2 ? 1.25 : 1) *
    (hazardHere ? 1.9 : 1) *
    (home && ctx.hasAdv(home, "oceanGeography") ? 0.72 : 1) *
    (ship.kind === "fishing" ? 1.35 : 1);
  if (r.chance(stormP)) {
    const damage = r.range(9, 30) *
      (home && ctx.hasAdv(home, "shipbuilding") ? 0.78 : 1);
    ship.durability = clamp(ship.durability - damage, 0, 100);
    for (const k of Object.keys(ship.cargo) as ResourceKind[]) {
      ship.cargo[k] = Math.round((ship.cargo[k] ?? 0) * r.range(0.55, 0.88));
    }
    const captain = s.residents.find((p) => p.id === ship.captainId);
    if (captain) {
      ctx.log(captain,
        `${s.year}年，${ship.name}遭遇风暴，船体受损${Math.round(damage)}。`);
    }
    if (ship.durability <= 6 && r.chance(0.62)) {
      wreckShip(s, r, ctx, ship, "在风暴中沉没");
      return;
    }
    if (ship.durability < 30 && ship.mission !== "migrate") {
      // limp home for repairs
      ship.history.push(`${s.year}年风暴受损，返航维修`);
      returnHome(s, r, ctx, ship);
      return;
    }
  }
  if (ship.progress >= 1) arrive(s, r, ctx, ship);
}

function wreckShip(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship, cause: string,
) {
  ship.phase = "wrecked";
  ship.wreckedYear = s.year;
  ship.history.push(`${s.year}年${cause}`);
  let deaths = 0;
  for (const id of [...ship.crewIds, ...ship.passengerIds]) {
    const p = s.residents.find((q) => q.id === id);
    if (!p) continue;
    if (r.chance(0.46)) {
      deaths += p.n;
      ctx.killResident(s, p, `随${ship.name}${cause}`);
    } else {
      p.shipId = null;
      p.health = clamp(p.health - 34, 2, 100);
      // survivors wash up at the home port tribe
      const home = ctx.tribeById(s, ship.homeTribeId);
      if (home) { p.tribeId = home.id; p.civId = home.civId; p.x = home.x; p.y = home.y; }
      ctx.addMem(p, `${s.year}年经历海难，九死一生回到故乡`);
    }
  }
  ship.crewIds = [];
  ship.passengerIds = [];
  ship.cargo = {};
  const company = (s.companies ?? []).find((c) => c.id === ship.companyId);
  if (company?.alive) {
    company.assets = r1(company.assets - ship.capacity * 0.16);
  }
  ctx.addEvent(s, "航海", `${ship.name}${cause}`,
    `${SHIP_KIND_LABELS[ship.kind]}「${ship.name}」（船长${ship.captainName}）${cause}，约${Math.round(deaths)}名船员与乘客遇难，货物沉入海底。${ship.homePort}的码头上，家属们望着海平面等了很久。海洋给予财富，也索取代价。`,
    ship.civId, { nationId: ship.nationId, tribeId: ship.homeTribeId,
      residentId: ship.captainId, entityKind: "ship", entityId: ship.id });
}

function returnHome(s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship) {
  const home = ctx.tribeById(s, ship.homeTribeId);
  if (!home) { ship.phase = "idle"; return; }
  if (distCells(ship.x, ship.y, home.x, home.y) < 1.6) {
    arriveHome(s, r, ctx, ship);
    return;
  }
  const path = findPath(s.biomes, { x: ship.x, y: ship.y }, home, "sea", {
    deepPenalty: deepPenaltyFor(s, ctx, home),
  });
  if (!path) { ship.phase = "idle"; return; }
  ship.path = path.cells;
  ship.progress = 0;
  ship.phase = "sailing";
  ship.mission = ship.mission === "migrate" ? "migrate" : "idle";
  ship.toTribeId = home.id;
}

function arrive(s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship) {
  const home = ctx.tribeById(s, ship.homeTribeId);
  const dest = ship.toTribeId != null
    ? ctx.tribeById(s, ship.toTribeId) : undefined;
  ship.voyages++;
  // first contact + knowledge are settled by exploration helpers
  if (dest && dest.civId !== ship.civId) {
    noteContact(s, ctx, ship.civId, dest.civId, ship.x, ship.y,
      `${ship.name}的船员`);
  }
  switch (ship.mission) {
    case "fish": {
      const grounds = s.nodes.filter((nd) => nd.kind === "fish" &&
        distCells(ship.x, ship.y, nd.x, nd.y) < 4)
        .sort((a, b) => b.amount - a.amount)[0];
      if (grounds && home) {
        const catchAmt = Math.min(grounds.amount * 0.24,
          ship.capacity * (0.5 + (home.tools ?? 30) / 160));
        grounds.amount -= catchAmt;
        ship.cargo = { food: Math.round(catchAmt) };
      }
      returnHome(s, r, ctx, ship);
      return;
    }
    case "patrol": {
      returnHome(s, r, ctx, ship);
      return;
    }
    case "explore": {
      // mark resource nodes near the discovered coast as known
      let found = 0;
      for (const nd of s.nodes) {
        if (!nd.known && distCells(ship.x, ship.y, nd.x, nd.y) < 5) {
          nd.known = true;
          found++;
        }
      }
      ship.history.push(
        `${s.year}年抵达未知海岸，发现${found}处资源点`);
      const captain = s.residents.find((p) => p.id === ship.captainId);
      if (captain) {
        captain.fame = clamp((captain.fame ?? 0) + 8, 0, 100);
        captain.notable = true;
        ctx.addDeed(captain,
          `${s.year}年率${ship.name}抵达未知海岸并绘制海图`);
        ctx.promoteFigure(s, captain, "探险家",
          `${ship.name}船长`, undefined);
      }
      returnHome(s, r, ctx, ship);
      return;
    }
    case "supply": {
      if (dest) {
        const food = ship.cargo.food ?? 0;
        if (food > 0) {
          ctx.deposit(dest, ctx.popOf(ctx.members(s, dest.id)), "food", food);
          const record = (s.overseas ?? []).find((o) =>
            o.tribeId === dest.id && o.alive);
          if (record) record.supplyNeed = clamp(record.supplyNeed - 0.55, 0, 1);
          ctx.ledger(s, "贸易", ship.homePort, dest.cityName,
            `${ship.name}运抵补给`, food);
          ctx.addEvent(s, "航海", `${ship.name}为${dest.cityName}送达补给`,
            `跨海而来的${ship.name}卸下约${Math.round(food)}份食物，${dest.cityName}的居民在码头上欢呼。海外聚落与母国的纽带，就维系在这一船船的补给上。`,
            ship.civId, { nationId: ship.nationId, tribeId: dest.id,
              entityKind: "ship", entityId: ship.id });
        }
        ship.cargo = {};
      }
      returnHome(s, r, ctx, ship);
      return;
    }
    case "migrate": {
      handleMigrantArrival(s, r, ctx, ship);
      returnHome(s, r, ctx, ship);
      return;
    }
    case "trade": {
      if (dest && home && dest.id !== home.id) {
        settleSeaTrade(s, r, ctx, ship, home, dest);
      }
      returnHome(s, r, ctx, ship);
      return;
    }
    default: {
      arriveHome(s, r, ctx, ship);
    }
  }
}

function settleSeaTrade(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship,
  home: Tribe, dest: Tribe,
) {
  const giveKind = (Object.keys(ship.cargo) as ResourceKind[])
    .find((k) => (ship.cargo[k] ?? 0) > 0);
  if (!giveKind) return;
  const delivered = ship.cargo[giveKind] ?? 0;
  const popDest = ctx.popOf(ctx.members(s, dest.id));
  const popHome = ctx.popOf(ctx.members(s, home.id));
  ctx.deposit(dest, popDest, giveKind, delivered);
  // return cargo: what the destination can spare that home wants
  let getKind: ResourceKind = "food";
  let bestScore = -1;
  for (const k of ["food", "wood", "hide", "ore", "stone"] as ResourceKind[]) {
    if (k === giveKind) continue;
    const score = ctx.surplusOf(dest, popDest, k) *
      (home.prices[k] / Math.max(dest.prices[k], 0.05));
    if (score > bestScore) { bestScore = score; getKind = k; }
  }
  const value = delivered *
    ((home.prices[giveKind] + dest.prices[giveKind]) / 2);
  const load = Math.round(clamp(
    value / Math.max((home.prices[getKind] + dest.prices[getKind]) / 2, 0.05) *
      0.92,
    0, Math.min(ship.capacity * 0.85,
      Math.max(0, ctx.surplusOf(dest, popDest, getKind) * 0.8))));
  dest.store[getKind] = Math.max(0, dest.store[getKind] - load);
  ship.cargo = load > 0 ? { [getKind]: load } : {};
  const rel = ctx.relationBetween(s, home.id, dest.id);
  rel.tradeVol += delivered + load;
  rel.score = clamp(rel.score + 3, -100, 100);
  rel.trust = clamp(rel.trust + 3, 0, 100);
  rel.lastContactSeason = s.seasonCount;
  home.market = clamp((home.market ?? 0) + 3.4, 0, 100);
  dest.market = clamp((dest.market ?? 0) + 3.4, 0, 100);
  ctx.exchangeKnowledge(s, r, home, dest, 1.25);
  ctx.noteCultureContact(s, home, dest, 2.6);
  ctx.noteCultureContact(s, dest, home, 2.6);
  // tariffs + company profit + ledger: the money trail is explicit
  const destNation = ctx.nationOf(s, dest);
  const homeNation = ctx.nationOf(s, home);
  if (destNation && destNation.id !== homeNation?.id) {
    collectTariff(s, ctx, destNation, ship.name, value,
      `${delivered}份货物`);
  }
  if (homeNation) {
    homeNation.tradeBalance = r1((homeNation.tradeBalance ?? 0) + value);
  }
  const company = (s.companies ?? []).find((c) => c.id === ship.companyId);
  if (company?.alive) {
    company.assets = r1(company.assets + value * 0.09);
    company.reach = clamp(company.reach + 0.5, 6, 52);
  }
  ctx.ledger(s, "贸易", home.cityName, dest.cityName,
    `${ship.name}海运${delivered}份货物，换回${load}份`, value);
  const captain = s.residents.find((p) => p.id === ship.captainId);
  if (captain) {
    captain.goods = r1((captain.goods ?? 0) + value * 0.02);
    captain.fame = clamp((captain.fame ?? 0) + 1.8, 0, 100);
  }
  if (r.chance(0.5)) {
    ctx.addEvent(s, "贸易", `${ship.name}抵达${dest.cityName}`,
      `${ship.name}（船长${ship.captainName}）跨海运来约${Math.round(delivered)}份货物，换回${load}份${dest.specialty ?? "特产"}。海路一次运载的货物抵得上数支商队，${dest.cityName}的码头因之繁忙起来。`,
      ship.civId, { nationId: ship.nationId, tribeId: dest.id,
        residentId: ship.captainId, entityKind: "ship",
        entityId: ship.id });
  }
  void popHome;
}

function arriveHome(s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship) {
  const home = ctx.tribeById(s, ship.homeTribeId);
  ship.phase = ship.durability < 46 ? "repair" : "idle";
  ship.mission = "idle";
  ship.path = [];
  ship.progress = 0;
  if (home) {
    ship.x = home.x; ship.y = home.y;
    // unload remaining cargo into the home store
    const pop = ctx.popOf(ctx.members(s, home.id));
    for (const k of Object.keys(ship.cargo) as ResourceKind[]) {
      const amt = ship.cargo[k] ?? 0;
      if (amt > 0) ctx.deposit(home, pop, k, amt);
    }
    ship.cargo = {};
  }
  // crew rest; some sign off, captain keeps the ship
  for (const id of [...ship.crewIds]) {
    const p = s.residents.find((q) => q.id === id);
    if (!p) continue;
    p.x = ship.x; p.y = ship.y;
    p.morale = clamp(p.morale + 4, 0, 100);
    if (p.id !== ship.captainId && r.chance(0.3)) {
      p.shipId = null;
      if (p.job === "sailor") p.job = "none";
      ship.crewIds = ship.crewIds.filter((x) => x !== id);
      ctx.log(p, `${s.year}年随${ship.name}返港，暂时上岸休整。`);
    }
  }
  void cellOf; void cellX; void cellY;
}
