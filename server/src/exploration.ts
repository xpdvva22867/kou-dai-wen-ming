// Geographical discovery & overseas settlement layer.
//
// The creator sees the whole planet; civilizations do not. Each civ
// owns a known-world bitset learned only from where its people have
// physically been (camps, caravans, ships, expeditions) or from maps,
// books and trade partners who chose to share. Expeditions cost real
// people, supplies and funding, can succeed, turn back, fail or vanish,
// and their knowledge only enters the civ's map when they come home.
// Overseas settlements are founded by real migrants carried on real
// ships; they need supply or local production, develop their own
// identity over generations, and can win autonomy or independence.

import {
  CELLS, cellOf, cellX, cellY, countKnown, decodeKnown, distCells,
  encodeKnown, findPath, isCoastalCell, isWaterCode, knowsCell,
  landmasses, markKnownDisc, markKnownPath, mergeKnown, pathPosition,
} from "./geography";
import {
  clamp, noteContact, pushGeoDiscovery, r1, type EmpireCtx,
} from "./empire";
import { recordTraffic } from "./transport";
import type { RngLike } from "./culture";
import type { Ship } from "./maritime";
import type {
  Civ, Resident, Tribe, WorldState,
} from "./sim";

export interface Expedition {
  id: number;
  civId: number;
  nationId: number | null;
  kind: "land" | "sea";
  leaderId: number | null;
  leaderName: string;
  fromTribeId: number;
  memberIds: number[];
  shipId: number | null;
  x: number; y: number;
  targetX: number; targetY: number;
  path: number[];
  progress: number;
  phase: "out" | "return" | "done" | "lost" | "turned";
  supplies: number;
  funding: number;
  startedYear: number;
  endedYear: number | null;
  discoveries: string[];
  seenCells: number;
}

export type OverseasKind = "tradingPost" | "portCity" | "colony" | "autonomous";
export const OVERSEAS_KIND_LABELS: Record<OverseasKind, string> = {
  tradingPost: "海外贸易站", portCity: "港口城市",
  colony: "移民聚落", autonomous: "自治地区",
};

export interface OverseasSettlement {
  id: number;
  tribeId: number;
  name: string;
  kind: OverseasKind;
  motherCivId: number;
  motherNationId: number | null;
  motherTribeId: number;
  foundedYear: number;
  alive: boolean;
  x: number; y: number;
  /** 0..1 how badly it needs a supply ship */
  supplyNeed: number;
  /** 0..100 separate identity from the motherland */
  identity: number;
  autonomy: number; // 0..100
  loyalty: number; // 0..100
  history: string[];
}

export const MAX_EXPEDITIONS = 70;
export const MAX_OVERSEAS = 90;

// ---------------- known world ----------------
function civBits(civ: Civ): Uint8Array {
  return decodeKnown(civ.knownMap);
}
function saveBits(civ: Civ, bits: Uint8Array) {
  civ.knownMap = encodeKnown(bits);
  civ.knownCells = countKnown(bits);
}

/** Seed a civ's known world from where its people actually live and
 *  have travelled (migration for old saves: camps + explored radius,
 *  trade partners' camps — not the whole planet). */
export function seedKnownWorld(s: WorldState, ctx: EmpireCtx, civ: Civ) {
  const bits = civBits(civ);
  const tribes = (s.tribes ?? []).filter((t) => t.civId === civ.id && t.alive);
  for (const tribe of tribes) {
    const radius = 3.4 + Math.min(3.2, (tribe.explored ?? 0) / 220);
    markKnownDisc(bits, tribe.x, tribe.y, radius);
    for (const st of tribe.settlements ?? []) {
      markKnownDisc(bits, st.x, st.y, 2.6);
    }
  }
  // trade partners' home ports are known from caravans that went there
  for (const route of s.routes ?? []) {
    const a = ctx.tribeById(s, route.a);
    const b = ctx.tribeById(s, route.b);
    if (a?.civId === civ.id && b) markKnownDisc(bits, b.x, b.y, 2.2);
    if (b?.civId === civ.id && a) markKnownDisc(bits, a.x, a.y, 2.2);
  }
  saveBits(civ, bits);
  refreshKnownLand(s, civ, bits, false, ctx);
}

function refreshKnownLand(
  s: WorldState, civ: Civ, bits: Uint8Array, announce: boolean,
  ctx: EmpireCtx,
) {
  const { ids, sizes } = landmasses(s.biomes);
  const homeTribe = (s.tribes ?? []).find((t) =>
    t.civId === civ.id && t.alive);
  const homeLand = homeTribe
    ? ids[cellOf(homeTribe.x, homeTribe.y)] ?? -1 : -1;
  const knownLand = new Set<number>(civ.knownLand ?? []);
  if (homeLand >= 0) knownLand.add(homeLand);
  for (let cell = 0; cell < CELLS; cell++) {
    const land = ids[cell] ?? -2;
    if (land < 0 || knownLand.has(land)) continue;
    if ((sizes[land] ?? 0) < 3) continue;
    if (knowsCell(bits, cell)) {
      knownLand.add(land);
      if (announce && land !== homeLand) {
        const x = cellX(cell), y = cellY(cell);
        const big = (sizes[land] ?? 0) > 120;
        ctx.addEvent(s, "探索",
          `${civ.name}发现${big ? "新大陆" : "未知岛屿"}`,
          `${civ.name}的航海者与探险者带回了确凿的消息：海图之外还有${big ? "一片广阔的大陆" : "一座岛屿"}（约在${x},${y}一带）。新的土地意味着新的资源、新的邻居与新的命运——世界在他们眼中变大了。`,
          civ.id, { entityKind: "discovery", entityId: land });
        pushGeoDiscovery(s, {
          civId: civ.id, kind: big ? "新大陆" : "新岛屿",
          title: `${civ.name}发现${big ? "新大陆" : "未知岛屿"}`,
          body: `在${x},${y}一带确认${big ? "大陆" : "岛屿"}存在`,
          x, y,
        });
        civ.culture += 6;
      }
    }
  }
  civ.knownLand = [...knownLand];
  civ.geoKnowledge = r1((civ.knownCells ?? 0) / CELLS * 100);
}

/** Merge a returned voyage/expedition path into the civ's map. */
export function learnFromPath(
  s: WorldState, ctx: EmpireCtx, civId: number, cells: number[],
  radius: number,
) {
  const civ = s.civs.find((c) => c.id === civId);
  if (!civ || !cells.length) return;
  const bits = civBits(civ);
  const added = markKnownPath(bits, cells, radius);
  if (added > 0) {
    saveBits(civ, bits);
    refreshKnownLand(s, civ, bits, true, ctx);
  }
}

/** Yearly known-world maintenance: camps reveal their surroundings,
 *  knowledge spreads through trade/maps/books, contacts register. */
export function tickKnowledgeYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  for (const civ of s.civs.filter((c) => c.alive)) {
    if (!civ.knownMap) seedKnownWorld(s, ctx, civ);
    const bits = civBits(civ);
    let changed = false;
    for (const tribe of (s.tribes ?? []).filter((t) =>
        t.civId === civ.id && t.alive)) {
      const radius = 3.2 + Math.min(2.6, (tribe.explored ?? 0) / 300) +
        (ctx.hasAdv(tribe, "cartography") ? 0.7 : 0);
      if (markKnownDisc(bits, tribe.x, tribe.y, radius) > 0) changed = true;
    }
    // returned ships bring charts home
    for (const ship of (s.ships ?? []).filter((sh) =>
        sh.civId === civ.id && sh.phase === "idle" &&
        sh.seenPath.length > 2)) {
      const home = ctx.tribeById(s, ship.homeTribeId);
      const radius = home && ctx.hasAdv(home, "globalCartography") ? 3.4
        : home && ctx.hasAdv(home, "cartography") ? 2.7 : 2.1;
      if (markKnownPath(bits, ship.seenPath, radius) > 0) changed = true;
      ship.seenPath = [];
    }
    if (changed) {
      saveBits(civ, bits);
      refreshKnownLand(s, civ, bits, true, ctx);
    }
  }
  // knowledge spread: trade partners, map trade, schools & books
  for (const route of s.routes ?? []) {
    const a = ctx.tribeById(s, route.a);
    const b = ctx.tribeById(s, route.b);
    if (!a || !b || a.civId === b.civId) continue;
    const civA = s.civs.find((c) => c.id === a.civId);
    const civB = s.civs.find((c) => c.id === b.civId);
    if (!civA?.alive || !civB?.alive) continue;
    const mapTrade = (ctx.hasAdv(a, "cartography") ||
        ctx.hasAdv(a, "globalCartography")) &&
      (ctx.hasAdv(b, "writing") || ctx.hasAdv(b, "cartography"));
    const fraction = mapTrade ? 0.16 : 0.035;
    if (!r.chance(mapTrade ? 0.5 : 0.22)) continue;
    const bitsA = civBits(civA), bitsB = civBits(civB);
    const gainedA = mergeKnown(bitsA, bitsB, fraction);
    const gainedB = mergeKnown(bitsB, bitsA, fraction);
    if (gainedA > 0) {
      saveBits(civA, bitsA);
      refreshKnownLand(s, civA, bitsA, true, ctx);
    }
    if (gainedB > 0) {
      saveBits(civB, bitsB);
      refreshKnownLand(s, civB, bitsB, true, ctx);
    }
    if (mapTrade && (gainedA > 24 || gainedB > 24) && r.chance(0.3)) {
      ctx.addEvent(s, "探索", `${a.name}与${b.name}交换海图`,
        `商队带来的不只是货物：两地的航海者摊开各自的海图互相抄录，海岸线在羊皮纸上接续起来。地理知识第一次成为可以买卖的财富。`,
        a.civId, { tribeId: a.id });
    }
  }
  // first contacts between neighbouring peoples
  const tribes = ctx.aliveTribes(s);
  for (let i = 0; i < tribes.length; i++) {
    for (let j = i + 1; j < tribes.length; j++) {
      const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
      if (a.civId === b.civId) continue;
      if (distCells(a.x, a.y, b.x, b.y) > 6.5) continue;
      noteContact(s, ctx, a.civId, b.civId, (a.x + b.x) / 2,
        (a.y + b.y) / 2, "边境相遇的猎手与牧人");
    }
  }
}

// ---------------- expeditions ----------------
function unknownTarget(
  s: WorldState, civ: Civ, from: Tribe, mode: "land" | "sea",
): { x: number; y: number } | null {
  const bits = civBits(civ);
  let best: { x: number; y: number; score: number } | null = null;
  for (let cell = 0; cell < CELLS; cell += 3) {
    if (knowsCell(bits, cell)) continue;
    const code = s.biomes[cell] ?? "";
    const x = cellX(cell), y = cellY(cell);
    if (mode === "land" && isWaterCode(code)) continue;
    if (mode === "sea" && (isWaterCode(code) ||
        !isCoastalCell(s.biomes, x, y))) continue;
    const dist = distCells(from.x, from.y, x, y);
    if (dist < 10 || dist > 40) continue;
    const score = dist + ((cell * 7919) % 13);
    if (!best || score > best.score) best = { x, y, score };
  }
  return best ? { x: best.x, y: best.y } : null;
}

export function launchExpedition(
  s: WorldState, r: RngLike, ctx: EmpireCtx, tribe: Tribe,
  kind: "land" | "sea",
): Expedition | null {
  if ((s.expeditions ?? []).filter((e) =>
      e.phase === "out" || e.phase === "return").length >= 26) return null;
  const civ = s.civs.find((c) => c.id === tribe.civId);
  if (!civ) return null;
  const target = unknownTarget(s, civ, tribe, kind);
  if (!target) return null;
  const path = findPath(s.biomes, tribe, target,
    kind === "land" ? "land" : "sea", { deepPenalty: 1.5 });
  if (!path || path.cells.length < 6) return null;
  const explorers = ctx.members(s, tribe.id)
    .filter((p) => p.age >= 17 && p.age <= 54 && !p.armyId && !p.shipId &&
      p.id !== tribe.leaderId && p.preg === 0)
    .sort((a, b) => {
      const score = (p: Resident) =>
        (p.job === "explorer" ? 44 : 0) +
        (p.pers?.curious ?? 50) * 0.5 + (p.pers?.brave ?? 50) * 0.34 +
        p.skills.explore * 0.4 + r.range(0, 8);
      return score(b) - score(a);
    });
  const members = explorers.slice(0, kind === "sea" ? 7 : 6);
  if (members.length < 3) return null;
  const people = members.reduce((a, p) => a + p.n, 0);
  const supplies = Math.round(people * 2.6 + path.length * 1.4);
  if (tribe.store.food < supplies * 1.7) return null;
  tribe.store.food -= supplies;
  const nation = ctx.nationOf(s, tribe);
  let funding = 0;
  if (nation && nation.treasury > 40) {
    funding = Math.round(Math.min(nation.treasury * 0.08, 90));
    nation.treasury -= funding;
    ctx.ledger(s, "投资", nation.name, "探险队",
      `资助${kind === "sea" ? "远洋" : "陆地"}探险`, funding);
  }
  const leader = members[0] as Resident;
  leader.notable = true;
  leader.title = leader.title ?? "探险家";
  const expedition: Expedition = {
    id: s.nextId++, civId: civ.id, nationId: nation?.id ?? null,
    kind, leaderId: leader.id, leaderName: leader.name,
    fromTribeId: tribe.id,
    memberIds: members.map((p) => p.id),
    shipId: null,
    x: tribe.x, y: tribe.y,
    targetX: target.x, targetY: target.y,
    path: path.cells, progress: 0, phase: "out",
    supplies, funding,
    startedYear: s.year, endedYear: null,
    discoveries: [], seenCells: 0,
  };
  for (const p of members) {
    p.expeditionId = expedition.id;
    ctx.noteRecruited(s, p.n);
    ctx.log(p, `${s.year}年随${leader.name}出发${kind === "sea" ? "远航" : "远行"}探索未知之地。`);
  }
  ctx.addMem(leader, `${s.year}年率队探索未知之地，目标在${target.x},${target.y}一带`);
  if (!Array.isArray(s.expeditions)) s.expeditions = [];
  s.expeditions.push(expedition);
  ctx.addEvent(s, "探索",
    `${leader.name}率探险队${kind === "sea" ? "扬帆远航" : "深入未知之地"}`,
    `${tribe.name}的探险家${leader.name}带着约${Math.round(people)}名同伴、${supplies}份补给${funding ? `与${nation?.name}的${funding}份资助` : ""}出发，目标是海图与传闻之外的土地。他们带回什么——或者能不能回来——都还是未知数。`,
    civ.id, { nationId: nation?.id ?? null, tribeId: tribe.id,
      residentId: leader.id, entityKind: "expedition",
      entityId: expedition.id });
  return expedition;
}

export function tickExpeditionsYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.expeditions)) s.expeditions = [];
  for (const tribe of ctx.aliveTribes(s)) {
    const pop = ctx.popOf(ctx.members(s, tribe.id));
    if (pop < 170) continue;
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (!civ) continue;
    const knownPct = (civ.knownCells ?? 0) / CELLS * 100;
    if (knownPct > 74) continue;
    const curious = ctx.members(s, tribe.id)
      .filter((p) => p.job === "explorer").length;
    if (curious < 2 && !ctx.hasAdv(tribe, "cartography")) continue;
    if (s.expeditions.some((e) => e.fromTribeId === tribe.id &&
        (e.phase === "out" || e.phase === "return"))) continue;
    const coastal = isCoastalCell(s.biomes, tribe.x, tribe.y);
    const seaReady = coastal && (ctx.hasAdv(tribe, "sailing") ||
      ctx.hasAdv(tribe, "shipbuilding"));
    if (!r.chance(0.09 + curious * 0.014 +
        (ctx.hasAdv(tribe, "cartography") ? 0.1 : 0))) continue;
    launchExpedition(s, r, ctx, tribe, seaReady && r.chance(0.62)
      ? "sea" : "land");
  }
  const done = s.expeditions.filter((e) =>
    e.phase === "done" || e.phase === "lost" || e.phase === "turned");
  if (s.expeditions.length > MAX_EXPEDITIONS && done.length > 30) {
    const keep = new Set(done.slice(-30).map((e) => e.id));
    s.expeditions = s.expeditions.filter((e) =>
      e.phase === "out" || e.phase === "return" || keep.has(e.id));
  }
}

export function tickExpeditionsSeason(
  s: WorldState, r: RngLike, ctx: EmpireCtx,
) {
  for (const expedition of [...(s.expeditions ?? [])]) {
    if (expedition.phase !== "out" && expedition.phase !== "return") {
      // ended expeditions keep their story, not live member rolls
      if (expedition.memberIds.length) expedition.memberIds = [];
      continue;
    }
    const home = ctx.tribeById(s, expedition.fromTribeId);
    const members = expedition.memberIds
      .map((id) => s.residents.find((p) => p.id === id))
      .filter((p): p is Resident => !!p);
    if (!members.length || !home) {
      expedition.phase = "lost";
      expedition.endedYear = s.year;
      continue;
    }
    const people = members.reduce((a, p) => a + p.n, 0);
    expedition.supplies -= people * 0.34;
    const speed = expedition.kind === "sea" ? 8.5 : 4.6;
    const total = Math.max(expedition.path.length - 1, 1);
    expedition.progress = clamp(
      expedition.progress + speed / total, 0, 1);
    const t = expedition.phase === "out"
      ? expedition.progress : 1 - expedition.progress;
    const pos = pathPosition(expedition.path, t);
    expedition.x = pos.x; expedition.y = pos.y;
    expedition.seenCells = Math.round(total * 2.2);
    for (const p of members) {
      p.x = pos.x; p.y = pos.y;
      p.act = { kind: "explore", x: pos.x, y: pos.y, nodeId: null };
      p.skills.explore = r1(clamp(p.skills.explore + 0.3, 1, 98));
      if (expedition.supplies < 0) {
        p.hunger = clamp(p.hunger + 16, 0, 100);
        p.health = clamp(p.health - 7, 2, 100);
      }
    }
    // hazards, disease, hostile encounters on the way
    const hazardHere = (s.hazards ?? []).some((h) =>
      distCells(h.x, h.y, pos.x, pos.y) <= h.radius);
    const dangerP = (hazardHere ? 0.1 : 0.028) *
      (expedition.supplies < 0 ? 2.4 : 1) *
      (s.season === 3 ? 1.5 : 1);
    if (r.chance(dangerP)) {
      const victim = r.pick(members);
      if (victim.n > 1.01) {
        const newN = Math.round(victim.n * 0.55 * 100) / 100;
        ctx.noteDeath(s, Math.round((victim.n - newN) * 100) / 100, "在探险途中遇难");
        victim.n = newN;
        victim.health = clamp(victim.health - 30, 2, 100);
      } else if (victim.id !== expedition.leaderId || r.chance(0.4)) {
        ctx.killResident(s, victim, "在探险途中遇难");
        expedition.memberIds = expedition.memberIds
          .filter((id) => id !== victim.id);
        expedition.discoveries.push(
          `${s.year}年，${victim.name}在途中遇难`);
      }
    }
    // turn back when supplies run low
    if (expedition.phase === "out" &&
        (expedition.supplies < people * 0.8 && expedition.progress < 0.8)) {
      expedition.phase = "return";
      expedition.progress = 1 - expedition.progress;
      expedition.discoveries.push(`${s.year}年补给不足，中途返航`);
      continue;
    }
    if (expedition.progress < 1) continue;
    if (expedition.phase === "out") {
      // arrival: record what is here, then head home with the charts
      let foundNodes = 0;
      for (const nd of s.nodes) {
        if (!nd.known && distCells(pos.x, pos.y, nd.x, nd.y) < 5.5) {
          nd.known = true;
          foundNodes++;
        }
      }
      const nearTribe = ctx.aliveTribes(s).find((t) =>
        t.civId !== expedition.civId &&
        distCells(t.x, t.y, pos.x, pos.y) < 5);
      if (nearTribe) {
        noteContact(s, ctx, expedition.civId, nearTribe.civId,
          pos.x, pos.y, `${expedition.leaderName}的探险队`);
        expedition.discoveries.push(
          `${s.year}年与${nearTribe.name}相遇`);
      }
      if (foundNodes) {
        expedition.discoveries.push(
          `${s.year}年发现${foundNodes}处资源点`);
      }
      const ruin = s.ruins.find((ru) => !ru.discovered &&
        distCells(ru.x, ru.y, pos.x, pos.y) < 4);
      if (ruin) {
        ruin.discovered = true;
        ruin.discoveredYear = s.year;
        expedition.discoveries.push(`${s.year}年发现${ruin.name}`);
      }
      expedition.phase = "return";
      expedition.progress = 0;
      expedition.supplies = Math.max(expedition.supplies,
        people * 1.1); // forage / trade for the way home
      recordTraffic(s, expedition.path, 0.4);
    } else {
      finishExpedition(s, r, ctx, expedition, home, members);
    }
  }
}

function finishExpedition(
  s: WorldState, r: RngLike, ctx: EmpireCtx, expedition: Expedition,
  home: Tribe, members: Resident[],
) {
  expedition.phase = expedition.discoveries.some((d) => d.includes("中途返航"))
    ? "turned" : "done";
  expedition.endedYear = s.year;
  // the charts come home: knowledge enters the civ's map only now
  learnFromPath(s, ctx, expedition.civId, expedition.path,
    expedition.kind === "sea" ? 2.6 : 2.2);
  const leader = members.find((p) => p.id === expedition.leaderId);
  for (const p of members) {
    p.expeditionId = null;
    p.tribeId = home.id;
    p.civId = home.civId;
    p.x = home.x + r.range(-1, 1);
    p.y = home.y + r.range(-1, 1);
    p.morale = clamp(p.morale + 9, 0, 100);
    ctx.log(p, `${s.year}年探险归来，带回远方的消息与海图。`);
  }
  if (leader) {
    leader.fame = clamp((leader.fame ?? 0) + 11, 0, 100);
    leader.notable = true;
    ctx.addDeed(leader,
      `${s.year}年率探险队${expedition.kind === "sea" ? "远航" : "远行"}归来，绘制新海图`);
    ctx.promoteFigure(s, leader, "探险家", "著名探险家", undefined);
    if (ctx.hasAdv(home, "writing")) {
      ctx.addMem(leader, `${s.year}年写下探险日志与地理著作`);
    }
  }
  const civ = s.civs.find((c) => c.id === expedition.civId);
  if (civ) civ.culture += 4;
  ctx.addEvent(s, "探索", `${expedition.leaderName}的探险队归来`,
    `${expedition.leaderName}率领的探险队回到${home.cityName}，带回了${expedition.discoveries.length ? expedition.discoveries.join("；") : "沿途的海岸与地形记录"}。` +
    `${ctx.hasAdv(home, "writing") ? "航海日志与新绘的地图被抄录收藏，成为后世航海者的指南。" : "归来者的讲述在篝火旁一遍遍复述，年轻人的眼睛里燃起远行的火。"}世界地图上，空白又少了一块。`,
    expedition.civId, { nationId: expedition.nationId, tribeId: home.id,
      residentId: expedition.leaderId, entityKind: "expedition",
      entityId: expedition.id });
  pushGeoDiscovery(s, {
    civId: expedition.civId, kind: "探险归来",
    title: `${expedition.leaderName}探险归来`,
    body: expedition.discoveries.join("；") || "带回沿途地理记录",
    x: expedition.targetX, y: expedition.targetY,
  });
}

// ---------------- overseas settlements ----------------
/** Yearly decision: a maritime civ/nation with surplus people, ships
 *  and knowledge of a far coast sends real migrants to settle it. */
export function tickOverseasYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.overseas)) s.overseas = [];
  // identity / autonomy / supply dynamics of existing settlements
  for (const record of s.overseas.filter((o) => o.alive)) {
    const tribe = ctx.tribeById(s, record.tribeId);
    if (!tribe?.alive) { record.alive = false; continue; }
    const pop = ctx.popOf(ctx.members(s, tribe.id));
    const age = s.year - record.foundedYear;
    record.identity = clamp(record.identity + 0.55 +
      (record.supplyNeed > 0.6 ? 0.5 : 0), 0, 100);
    record.autonomy = clamp(record.autonomy +
      (age > 24 ? 0.5 : 0.12) + (pop > 420 ? 0.4 : 0), 0, 96);
    const selfSufficient = tribe.buildings.farms >= 3 ||
      tribe.store.food > pop * 1.5;
    record.supplyNeed = clamp(record.supplyNeed +
      (selfSufficient ? -0.16 : 0.13), 0, 1);
    const mother = (s.states ?? []).find((n) =>
      n.id === record.motherNationId && n.alive);
    record.loyalty = clamp(record.loyalty +
      (mother && mother.treasury > 0 ? 0.4 : -0.7) -
      record.identity * 0.012 + r.range(-1, 1), 0, 100);
    if (record.supplyNeed > 0.82 && tribe.store.food < pop * 0.5) {
      tribe.morale = clamp(tribe.morale - 5, 0, 100);
      tribe.unrest = clamp((tribe.unrest ?? 20) + 4, 0, 100);
      if (r.chance(0.4)) {
        ctx.addEvent(s, "海外", `${record.name}补给告急`,
          `${record.name}的粮仓见底，母国的补给船迟迟未到。居民们开始自己开垦、捕鱼，也开始思考：这片土地的主人，究竟是远方的母国，还是他们自己？`,
          record.motherCivId, { nationId: record.motherNationId,
            tribeId: tribe.id, entityKind: "overseas",
            entityId: record.id });
      }
    }
    // dialect & culture drift: contact with locals + isolation
    const locals = ctx.aliveTribes(s).filter((t) =>
      t.id !== tribe.id && distCells(t.x, t.y, tribe.x, tribe.y) < 9);
    for (const local of locals) {
      ctx.noteCultureContact(s, tribe, local, 1.1);
      const rel = ctx.relationBetween(s, tribe.id, local.id);
      rel.lastContactSeason = s.seasonCount;
      if (rel.score < -30 && r.chance(0.2)) {
        tribe.unrest = clamp((tribe.unrest ?? 20) + 3, 0, 100);
      }
    }
    // kind upgrades as it grows
    if (record.kind === "tradingPost" && pop > 260) {
      record.kind = "portCity";
      record.history.push(`${s.year}年成长为港口城市`);
    } else if (record.kind === "colony" && record.autonomy > 62) {
      record.kind = "autonomous";
      record.history.push(`${s.year}年成为自治地区`);
      ctx.addEvent(s, "海外", `${record.name}获得自治`,
        `几代人的经营让${record.name}（约${Math.round(pop).toLocaleString()}人）羽翼渐丰。母国承认其自治地位：本地议会治理内政，只在外交与防务上与母国保持联系。`,
        record.motherCivId, { nationId: record.motherNationId,
          tribeId: tribe.id, entityKind: "overseas", entityId: record.id });
    }
    // independence: identity + autonomy + weak motherland
    const motherWeak = !mother || mother.stability < 42 ||
      mother.treasury < -mother.pop * 0.4;
    if (age > 30 && pop > 380 && record.identity > 58 &&
        record.autonomy > 66 && record.loyalty < 44 &&
        (motherWeak || r.chance(0.24)) && r.chance(0.3)) {
      declareIndependence(s, r, ctx, record, tribe);
    }
  }
  // founding new settlements
  if (s.overseas.filter((o) => o.alive).length >= MAX_OVERSEAS) return;
  for (const ship of (s.ships ?? []).filter((sh) =>
      sh.phase === "idle" &&
      (sh.kind === "ocean" || sh.kind === "explorer" ||
       sh.kind === "merchant"))) {
    const home = ctx.tribeById(s, ship.homeTribeId);
    if (!home?.alive) continue;
    const pop = ctx.popOf(ctx.members(s, home.id));
    if (pop < 240) continue;
    const civ = s.civs.find((c) => c.id === ship.civId);
    if (!civ) continue;
    const nation = (s.states ?? []).find((n) =>
      n.id === ship.nationId && n.alive);
    const pressure = clamp(
      (pop - 240) / 520 + (home.store.food > pop * 2 ? 0.3 : 0) +
      (nation && nation.treasury > nation.pop * 0.4 ? 0.3 : 0) +
      ((s.overseas ?? []).some((o) => o.motherCivId === civ.id) ? 0.18 : 0),
      0, 1.4);
    if (!r.chance(0.17 * pressure)) continue;
    const site = overseasSite(s, ctx, civ, home);
    if (!site) continue;
    dispatchMigrants(s, r, ctx, ship, home, site);
    break; // one founding voyage at a time keeps it readable
  }
}

function overseasSite(
  s: WorldState, ctx: EmpireCtx, civ: Civ, home: Tribe,
): { x: number; y: number } | null {
  const bits = civBits(civ);
  const { ids, sizes } = landmasses(s.biomes);
  const homeLand = ids[cellOf(home.x, home.y)] ?? -1;
  let best: { x: number; y: number; score: number } | null = null;
  for (let cell = 0; cell < CELLS; cell += 2) {
    if (!knowsCell(bits, cell)) continue; // must know it exists first
    const code = s.biomes[cell] ?? "";
    if (isWaterCode(code)) continue;
    const x = cellX(cell), y = cellY(cell);
    if (!isCoastalCell(s.biomes, x, y)) continue;
    const dist = distCells(home.x, home.y, x, y);
    const land = ids[cell] ?? -1;
    const overseas = land !== homeLand || dist > 19;
    if (!overseas || dist > 46) continue;
    if ((sizes[land] ?? 0) < 4) continue;
    // prefer unclaimed or weakly claimed fertile coast
    const owner = s.territoryMap?.[cell] ?? 0;
    const ownerTribe = owner ? ctx.tribeById(s, owner) : undefined;
    if (ownerTribe && ownerTribe.civId !== civ.id &&
        ctx.popOf(ctx.members(s, ownerTribe.id)) > 300) continue;
    const fertile = code === "G" || code === "F" || code === "B" ? 14 : 0;
    const score = fertile + (owner === 0 ? 18 : 0) +
      (land !== homeLand ? 16 : 0) - dist * 0.35 +
      ((cell * 31) % 9);
    if (!best || score > best.score) best = { x, y, score };
  }
  return best ? { x: best.x, y: best.y } : null;
}

function dispatchMigrants(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship, home: Tribe,
  site: { x: number; y: number },
) {
  const pool = ctx.members(s, home.id)
    .filter((p) => p.age >= 15 && p.age <= 52 && !p.armyId && !p.shipId &&
      p.id !== home.leaderId && p.preg === 0);
  const scores = new Map(pool.map((p) => [p.id,
    (p.pers?.curious ?? 50) * 0.4 + (p.pers?.brave ?? 50) * 0.36 +
    ((p.rank ?? 50) < 42 ? 16 : 0) + r.range(0, 9)]));
  const members = pool.sort((a, b) =>
    (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  const migrants: Resident[] = [];
  let people = 0;
  const want = clamp(ship.capacity * 0.32, 46, 190);
  for (const p of members) {
    if (people >= want) break;
    migrants.push(p);
    people += p.n;
    const spouse = members.find((q) => q.id === p.spouseId);
    if (spouse && !migrants.includes(spouse)) {
      migrants.push(spouse);
      people += spouse.n;
    }
  }
  if (people < 36) return;
  const supplies = Math.round(people * 2.2);
  if (home.store.food < supplies * 1.6) return;
  home.store.food -= supplies;
  ship.cargo = { food: supplies, wood: Math.round(people * 0.7),
    hide: Math.round(people * 0.3) };
  home.store.wood = Math.max(0, home.store.wood - people * 0.7);
  home.store.hide = Math.max(0, home.store.hide - people * 0.3);
  ctx.noteColonists(s, people);
  ship.passengerIds = migrants.map((p) => p.id);
  for (const p of migrants) {
    p.shipId = ship.id;
    ctx.log(p, `${s.year}年登上${ship.name}，前往海外新土地定居。`);
    ctx.addMem(p, `${s.year}年离开故乡，乘船前往未知海岸建立新家园`);
  }
  const path = findPath(s.biomes, home, site, "sea", { deepPenalty: 1.4 });
  if (!path) {
    // refund: the voyage cannot sail
    home.store.food += supplies;
    for (const p of migrants) p.shipId = null;
    ship.passengerIds = [];
    ship.cargo = {};
    return;
  }
  ship.path = path.cells;
  ship.progress = 0;
  ship.phase = "sailing";
  ship.mission = "migrate";
  ship.toTribeId = null;
  ship.targetX = site.x;
  ship.targetY = site.y;
  ship.seenPath = [path.cells[0] as number];
  ctx.addEvent(s, "海外", `${ship.name}载着移民启程`,
    `约${Math.round(people)}名移民登上${ship.name}，带着${supplies}份食物与工具，离开${home.cityName}驶向${Math.round(distCells(home.x, home.y, site.x, site.y))}格外的海岸。他们不是凭空出现的人口——故乡的田野里，少了这些身影；新土地上，将多一座村庄。`,
    ship.civId, { nationId: ship.nationId, tribeId: home.id,
      residentId: ship.captainId, entityKind: "ship", entityId: ship.id });
}

/** Called by maritime.ts when a migrant ship makes landfall. */
export function handleMigrantArrival(
  s: WorldState, r: RngLike, ctx: EmpireCtx, ship: Ship,
) {
  const home = ctx.tribeById(s, ship.homeTribeId);
  const civ = s.civs.find((c) => c.id === ship.civId);
  const migrants = ship.passengerIds
    .map((id) => s.residents.find((p) => p.id === id))
    .filter((p): p is Resident => !!p);
  ship.passengerIds = [];
  if (!home || !civ || migrants.length < 3) {
    for (const p of migrants) p.shipId = null;
    return;
  }
  const people = migrants.reduce((a, p) => a + p.n, 0);
  const cityName = ctx.cityName(r);
  const childTechs: Tribe["techs"] = {};
  for (const [id, slot] of Object.entries(home.techs)) {
    childTechs[id] = { m: Math.round(slot.m * 0.96), xp: Math.round(slot.xp * 0.9) };
  }
  const tribe = ctx.createTribeAt(s, r, civ, ship.x, ship.y, {
    name: `${cityName.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "")}移民团`,
    cityName, parent: home, techs: childTechs,
    store: {
      food: ship.cargo.food ?? 0, water: Math.round(people * 0.8),
      wood: ship.cargo.wood ?? 0, stone: 0,
      hide: ship.cargo.hide ?? 0, ore: 0,
    },
  });
  ship.cargo = {};
  tribe.advTechs = {};
  for (const [id, slot] of Object.entries(home.advTechs ?? {})) {
    tribe.advTechs[id] = { m: Math.round(slot.m * 0.94), xp: Math.round(slot.xp * 0.85) };
  }
  tribe.buildings = {
    huts: Math.ceil(people / 15), campfire: 1, storage: 0,
    farms: 0, pens: 0,
  };
  tribe.tools = home.tools * 0.85;
  tribe.clothing = home.clothing * 0.85;
  if (home.culture) {
    tribe.culture = { ...home.culture, values: [...home.culture.values] };
  }
  tribe.cultureId = home.cultureId;
  tribe.languageId = home.languageId ?? null;
  tribe.religionShares = { ...(home.religionShares ?? {}) };
  tribe.edu = home.edu ? { ...home.edu } : tribe.edu;
  tribe.market = 12;
  tribe.settlements = [{
    id: s.nextId++, name: cityName, x: ship.x, y: ship.y,
    foundedYear: s.year, pop: Math.round(people), huts: tribe.buildings.huts,
    farms: 0, tier: 0, buildings: {},
  }];
  for (const p of migrants) {
    p.tribeId = tribe.id;
    p.civId = civ.id;
    p.shipId = null;
    p.x = ship.x + r.range(-1, 1);
    p.y = ship.y + r.range(-1, 1);
    ctx.log(p, `${s.year}年在海外登陆，建立${cityName}。`);
  }
  ctx.invalidateIndex(s);
  ctx.electLeader(s, r, tribe, migrants, false);
  const nation = (s.states ?? []).find((n) =>
    n.id === ship.nationId && n.alive);
  if (nation) {
    tribe.stateId = nation.id;
    nation.tribeIds.push(tribe.id);
  }
  const kind: OverseasKind = people < 80 ? "tradingPost" : "colony";
  const record: OverseasSettlement = {
    id: s.nextId++, tribeId: tribe.id, name: cityName, kind,
    motherCivId: civ.id, motherNationId: nation?.id ?? null,
    motherTribeId: home.id, foundedYear: s.year, alive: true,
    x: ship.x, y: ship.y,
    supplyNeed: 0.55, identity: 8, autonomy: 22, loyalty: 74,
    history: [`${s.year}年由${home.cityName}移民建立（约${Math.round(people)}人）`],
  };
  if (!Array.isArray(s.overseas)) s.overseas = [];
  s.overseas.push(record);
  // locals react: contact, trade or friction
  const locals = ctx.aliveTribes(s).filter((t) =>
    t.id !== tribe.id && distCells(t.x, t.y, tribe.x, tribe.y) < 10);
  for (const local of locals) {
    noteContact(s, ctx, civ.id, local.civId, ship.x, ship.y,
      `${cityName}的移民`);
    const rel = ctx.relationBetween(s, tribe.id, local.id);
    rel.score = clamp(rel.score + (r.chance(0.55) ? 6 : -12), -100, 100);
  }
  ctx.computeTerritory(s);
  ctx.addEvent(s, "海外", `${cityName}在海外建立`,
    `${ship.name}的移民在${Math.round(distCells(home.x, home.y, ship.x, ship.y))}格外的海岸登陆，建立${OVERSEAS_KIND_LABELS[kind]}「${cityName}」（约${Math.round(people)}人）。他们带来了母国的语言、信仰与技艺，也将在这片土地上长出自己的口音与认同。${locals.length ? `附近的${locals[0]?.name}已经注意到这些陌生人。` : "这片海岸此前无人定居。"}`,
    civ.id, { nationId: nation?.id ?? null, tribeId: tribe.id,
      entityKind: "overseas", entityId: record.id });
  ctx.addChronicle(s, "海外", `${cityName}海外聚落建立`);
  pushGeoDiscovery(s, {
    civId: civ.id, kind: "海外聚落",
    title: `${cityName}在海外建立`,
    body: `约${Math.round(people)}名移民登陆定居`,
    x: ship.x, y: ship.y,
  });
}

function declareIndependence(
  s: WorldState, r: RngLike, ctx: EmpireCtx,
  record: OverseasSettlement, tribe: Tribe,
) {
  const motherCiv = s.civs.find((c) => c.id === record.motherCivId);
  const motherNation = (s.states ?? []).find((n) =>
    n.id === record.motherNationId && n.alive);
  if (motherNation) ctx.detachTribeFromState(s, tribe, "海外独立");
  let newCiv: Civ | null = null;
  if (motherCiv && s.civs.filter((c) => c.alive).length < 56) {
    newCiv = ctx.foundCivFromTribe(s, r, tribe, motherCiv,
      `${record.name.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "")}共和国`);
    // the new civ keeps the charts its people actually know
    newCiv.knownMap = motherCiv.knownMap;
    newCiv.knownCells = motherCiv.knownCells;
    newCiv.knownLand = [...(motherCiv.knownLand ?? [])];
    newCiv.contactCivs = [...(motherCiv.contactCivs ?? [])];
  }
  const successor = ctx.foundNation(s, r, [tribe], {
    successorOf: motherNation?.id ?? null,
  });
  record.alive = false;
  record.history.push(`${s.year}年宣布独立`);
  const leader = s.residents.find((p) => p.id === tribe.leaderId);
  if (leader) {
    leader.fame = clamp((leader.fame ?? 0) + 13, 0, 100);
    leader.notable = true;
    ctx.addDeed(leader, `${s.year}年领导${record.name}独立`);
    ctx.promoteFigure(s, leader, "君主", `${record.name}独立领袖`,
      successor?.name);
  }
  if (motherNation && successor) {
    const rel = ctx.stateRelBetween(s, motherNation.id, successor.id);
    rel.score = clamp(rel.score - 26, -100, 100);
    rel.grievance = clamp(rel.grievance + 22, 0, 100);
  }
  ctx.addEvent(s, "海外", `${record.name}宣布独立`,
    `几代人的海外生活长出了独立的口音、文化与政治认同。${record.name}宣布脱离${motherNation?.name ?? motherCiv?.name ?? "母国"}${successor ? `，建立${successor.name}` : ""}${newCiv ? `，成为独立文明${newCiv.name}` : ""}。母国的旗帜降下，新的旗帜升起——大洋两岸从此是亲戚，也是邻国。`,
    newCiv?.id ?? record.motherCivId,
    { nationId: successor?.id ?? null, tribeId: tribe.id,
      entityKind: "overseas", entityId: record.id });
  ctx.addChronicle(s, "海外", `${record.name}独立建国`);
  pushGeoDiscovery(s, {
    civId: newCiv?.id ?? record.motherCivId, kind: "海外独立",
    title: `${record.name}宣布独立`,
    body: successor ? `建立${successor.name}` : "脱离母国",
    x: record.x, y: record.y,
  });
}
