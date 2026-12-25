// Independent military organization layer.
//
// Nations raise militia, standing armies, garrisons and navies from
// real residents: soldiers are named agents (job "soldier"/"general"/
// "sailor") whose labour is withdrawn from civilian production, whose
// upkeep is paid from the treasury and state reserves, and who return
// to society on demobilization. State wars are abstract but settled
// once — here — against army strength, geography, finance, training
// and stability; the old tribal conflict system no longer double-counts
// battles between tribes of different states (sim.ts skips those pairs
// and this module owns the outcome, including peace terms).

import {
  cellOf, distCells, findPath, pathPosition,
} from "./geography";
import { clamp, r1, type EmpireCtx } from "./empire";
import { recordTraffic } from "./transport";
import type { RngLike } from "./culture";
import type { Nation, Resident, Tribe, WorldState } from "./sim";

export type ArmyKind = "militia" | "standing" | "garrison" | "navy";
export const ARMY_KIND_LABELS: Record<ArmyKind, string> = {
  militia: "民兵", standing: "常备军", garrison: "地方守备军", navy: "海军",
};

export interface ArmyUnit {
  id: number;
  name: string;
  kind: ArmyKind;
  nationId: number;
  civId: number;
  homeTribeId: number;
  x: number; y: number;
  commanderId: number | null;
  commanderName: string;
  /** resident agent ids serving in this unit (people = sum of n) */
  memberIds: number[];
  size: number;
  training: number; // 0..100
  morale: number;
  equipment: number;
  upkeep: number; // yearly treasury cost
  status: "garrison" | "marching" | "battle" | "demobilizing";
  foundedYear: number;
  battles: number;
  victories: number;
  history: string[];
}

export interface StateWar {
  id: number;
  a: number; b: number; // nation ids
  cause: string;
  startYear: number;
  endYear: number | null;
  phase: "war" | "truce" | "done";
  casualtiesA: number;
  casualtiesB: number;
  /** war exhaustion 0..100 each side */
  exhaustionA: number;
  exhaustionB: number;
  outcome: string;
  /** front line position for the map */
  x: number; y: number;
}

export const MAX_ARMIES = 170;
export const MAX_STATE_WARS = 60;

function nationTribes(s: WorldState, n: Nation, ctx: EmpireCtx): Tribe[] {
  return n.tribeIds.map((id) => ctx.tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
}

export function armyStrength(unit: ArmyUnit): number {
  const kindMul = unit.kind === "standing" ? 1.25
    : unit.kind === "navy" ? 1.1 : unit.kind === "garrison" ? 0.92 : 0.72;
  return unit.size * kindMul *
    (0.45 + unit.training / 130) *
    (0.5 + unit.morale / 140) *
    (0.5 + unit.equipment / 130);
}

export function nationArmyStrength(s: WorldState, nationId: number): number {
  return (s.armies ?? []).filter((a) => a.nationId === nationId)
    .reduce((sum, a) => sum + armyStrength(a), 0);
}

function recruit(
  s: WorldState, r: RngLike, ctx: EmpireCtx, nation: Nation,
  tribe: Tribe, wantPeople: number, kind: ArmyKind,
): Resident[] {
  const pool = ctx.members(s, tribe.id)
    .filter((p) => p.age >= 17 && p.age <= 52 && !p.armyId && !p.shipId &&
      p.id !== tribe.leaderId && p.id !== nation.rulerId &&
      p.job !== "official" && p.preg === 0);
  const scores = new Map(pool.map((p) => [p.id,
    (p.job === "soldier" ? 40 : 0) + (p.job === "hunter" ? 18 : 0) +
    (p.pers?.brave ?? 50) * 0.4 + p.skills.hunt * 0.3 + r.range(0, 8)]));
  const candidates = pool.sort((a, b) =>
    (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  const taken: Resident[] = [];
  let people = 0;
  for (const p of candidates) {
    if (people >= wantPeople) break;
    // never strip a tribe of more than a fifth of its adults
    taken.push(p);
    people += p.n;
  }
  const adults = ctx.members(s, tribe.id)
    .filter((p) => p.age >= 17 && p.age <= 52)
    .reduce((a, p) => a + p.n, 0);
  if (people > adults * 0.22) {
    while (taken.length && people > adults * 0.22) {
      people -= (taken.pop() as Resident).n;
    }
  }
  void kind;
  return taken;
}

function pickCommander(
  s: WorldState, r: RngLike, ctx: EmpireCtx, unit: ArmyUnit,
  members: Resident[], nation: Nation,
) {
  const scored = members
    .filter((p) => p.age >= 24)
    .map((p) => ({
      p,
      score: (p.pers?.brave ?? 50) * 0.42 + (p.pers?.wise ?? 50) * 0.36 +
        (p.pers?.ambitious ?? 50) * 0.24 + (p.fame ?? 0) * 0.5 +
        p.skills.hunt * 0.2 + r.range(0, 8),
    }))
    .sort((a, b) => b.score - a.score);
  const commander = scored[0]?.p ?? members[0];
  if (!commander) return;
  unit.commanderId = commander.id;
  unit.commanderName = commander.name;
  commander.job = "general";
  commander.notable = true; // generals are historical persons
  commander.title = commander.title ?? `${nation.name}将领`;
  ctx.addMem(commander,
    `${s.year}年出任${unit.name}统帅，麾下约${Math.round(unit.size)}人`);
  ctx.log(commander, `${s.year}年，奉命统领${unit.name}。`);
}

function raiseUnit(
  s: WorldState, r: RngLike, ctx: EmpireCtx, nation: Nation,
  tribe: Tribe, kind: ArmyKind, wantPeople: number,
): ArmyUnit | null {
  if ((s.armies ?? []).length >= MAX_ARMIES) return null;
  const members = recruit(s, r, ctx, nation, tribe, wantPeople, kind);
  const size = members.reduce((a, p) => a + p.n, 0);
  if (size < 14 || members.length < 3) return null;
  const root = tribe.cityName.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "");
  const unit: ArmyUnit = {
    id: s.nextId++,
    name: kind === "navy" ? `${root}舰队`
      : kind === "garrison" ? `${root}守备军`
      : kind === "militia" ? `${root}民兵团`
      : `${nation.name.replace(/(王国|城邦|共和国|议会国|联盟|帝国)$/, "")}${r.pick(["第一军", "近卫军", "边军", "中央军", "远征军"])}`,
    kind, nationId: nation.id, civId: nation.civId,
    homeTribeId: tribe.id, x: tribe.x, y: tribe.y,
    commanderId: null, commanderName: "",
    memberIds: members.map((p) => p.id),
    size: Math.round(size),
    training: kind === "standing" ? 34 : kind === "navy" ? 30 : 20,
    morale: 58,
    equipment: clamp(18 + (ctx.hasAdv(tribe, "iron") ? 22 : 0) +
      (ctx.hasAdv(tribe, "bronze") ? 12 : 0) +
      (ctx.hasAdv(tribe, "metallurgy") ? 14 : 0) +
      (ctx.hasAdv(tribe, "advMetallurgy") ? 12 : 0), 5, 96),
    upkeep: 0, status: "garrison",
    foundedYear: s.year, battles: 0, victories: 0,
    history: [`${s.year}年在${tribe.cityName}组建，约${Math.round(size)}人`],
  };
  for (const p of members) {
    p.armyId = unit.id;
    ctx.noteRecruited(s, p.n);
    if (p.job !== "general") p.job = kind === "navy" ? "sailor" : "soldier";
    ctx.log(p, `${s.year}年应征入伍，编入${unit.name}。`);
  }
  pickCommander(s, r, ctx, unit, members, nation);
  unit.upkeep = upkeepOf(unit, nation);
  if (!Array.isArray(s.armies)) s.armies = [];
  s.armies.push(unit);
  ctx.ledger(s, "军费", nation.name, unit.name,
    `组建${ARMY_KIND_LABELS[kind]}，征募约${Math.round(size)}人`, unit.upkeep);
  if (kind === "standing" || kind === "navy" || r.chance(0.4)) {
    ctx.addEvent(s, "军事", `${nation.name}组建${unit.name}`,
      `${nation.name}在${tribe.cityName}征募约${Math.round(size)}名居民组建${ARMY_KIND_LABELS[kind]}「${unit.name}」，由${unit.commanderName}统帅。士兵来自农田与作坊，他们的口粮与军饷将由国库承担——国家的力量与负担同时增加了。`,
      nation.civId, { nationId: nation.id, tribeId: tribe.id,
        residentId: unit.commanderId, entityKind: "army",
        entityId: unit.id });
  }
  return unit;
}

function upkeepOf(unit: ArmyUnit, nation: Nation): number {
  const kindMul = unit.kind === "standing" ? 0.16
    : unit.kind === "navy" ? 0.19
    : unit.kind === "garrison" ? 0.09 : 0.045;
  return r1(unit.size * kindMul * (0.7 + nation.wage / 9) *
    (0.75 + unit.equipment / 160));
}

function demobilize(
  s: WorldState, ctx: EmpireCtx, unit: ArmyUnit, reason: string,
) {
  for (const id of unit.memberIds) {
    const p = s.residents.find((q) => q.id === id);
    if (!p) continue;
    p.armyId = null;
    if (p.job === "soldier" || p.job === "sailor") p.job = "none";
    if (p.job === "general") p.job = "official";
    p.morale = clamp(p.morale + 6, 0, 100);
    ctx.log(p, `${s.year}年，${unit.name}${reason}，解甲归田。`);
    ctx.addMem(p, `${s.year}年退伍回到故乡，重新拿起农具`);
  }
  unit.memberIds = [];
  unit.size = 0;
  unit.status = "demobilizing";
  unit.history.push(`${s.year}年${reason}，人员遣散回乡`);
}

/** Desired military size from finance, population, ideology, threats. */
function desiredSoldiers(s: WorldState, nation: Nation): number {
  const threats = (s.stateWars ?? []).filter((w) =>
    w.phase === "war" && (w.a === nation.id || w.b === nation.id)).length;
  const hostile = (s.stateRelations ?? []).filter((rel) =>
    (rel.a === nation.id || rel.b === nation.id) && rel.score < -34).length;
  const ideologyMul = nation.ideology === "开疆拓土" ? 1.5
    : nation.ideology === "崇文重教" ? 0.62 : 1;
  const fiscalMul = clamp(0.55 + nation.treasury / Math.max(nation.pop * 1.4, 1),
    0.3, 1.45);
  const base = nation.pop * (nation.isEmpire ? 0.045 : 0.032);
  return Math.round(base * ideologyMul * fiscalMul *
    (1 + threats * 0.9 + hostile * 0.16));
}

/** Yearly military tick: raise/maintain/demobilize, pay upkeep from the
 *  real treasury, train, and settle state wars. */
/** Seasonal roll-keeping: dead soldiers leave the rolls promptly. */
export function pruneArmyRolls(s: WorldState) {
  if (!Array.isArray(s.armies) || !s.armies.length) return;
  const aliveIds = new Set(s.residents
    .filter((p) => p.tribeId != null).map((p) => p.id));
  for (const unit of s.armies) {
    if (unit.memberIds.some((id) => !aliveIds.has(id))) {
      unit.memberIds = unit.memberIds.filter((id) => aliveIds.has(id));
      unit.size = Math.round(unit.memberIds
        .reduce((a, id) => a + (s.residents.find((p) => p.id === id)?.n ?? 0), 0));
    }
  }
}

export function tickMilitaryYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.armies)) s.armies = [];
  if (!Array.isArray(s.stateWars)) s.stateWars = [];
  // rolls only ever name the living; units of fallen nations disband
  const aliveIds = new Set(s.residents
    .filter((p) => p.tribeId != null).map((p) => p.id));
  const aliveNations = new Set((s.states ?? [])
    .filter((n) => n.alive).map((n) => n.id));
  for (const unit of s.armies) {
    unit.memberIds = unit.memberIds.filter((id) => aliveIds.has(id));
    if (!aliveNations.has(unit.nationId) && unit.size > 0) {
      demobilize(s, ctx, unit, "国家灭亡，军队解散返乡");
    }
  }
  // disbanded units leave the rolls (their history lives in the
  // permanent archive); keep only a recent tail for the panel
  const empty = s.armies.filter((u) => u.size <= 0 &&
    u.status === "demobilizing");
  if (empty.length > 24) {
    const drop = new Set(empty.slice(0, empty.length - 24)
      .map((u) => u.id));
    s.armies = s.armies.filter((u) => !drop.has(u.id));
  }
  const nations = (s.states ?? []).filter((n) => n.alive);
  for (const nation of nations) {
    const tribes = nationTribes(s, nation, ctx);
    if (!tribes.length) continue;
    const capital = ctx.tribeById(s, nation.capitalTribeId) ?? tribes[0] as Tribe;
    const myUnits = s.armies.filter((a) => a.nationId === nation.id &&
      a.status !== "demobilizing");
    // refresh sizes from living members; dead soldiers leave the rolls
    for (const unit of myUnits) {
      const living = unit.memberIds
        .map((id) => s.residents.find((p) => p.id === id))
        .filter((p): p is Resident => !!p && p.tribeId != null);
      unit.memberIds = living.map((p) => p.id);
      unit.size = Math.round(living.reduce((a, p) => a + p.n, 0));
      if (!living.some((p) => p.id === unit.commanderId) && living.length) {
        pickCommander(s, r, ctx, unit, living, nation);
        unit.morale = clamp(unit.morale - 7, 0, 100);
      }
      unit.upkeep = upkeepOf(unit, nation);
      const home = ctx.tribeById(s, unit.homeTribeId);
      if (home && unit.status !== "battle") {
        unit.x = home.x; unit.y = home.y;
      }
    }
    const currentSoldiers = myUnits.reduce((a, u) => a + u.size, 0);
    const desired = desiredSoldiers(s, nation);
    // raise new units toward the desired strength, budget permitting
    if (currentSoldiers < desired * 0.82 && nation.pop > 420 &&
        nation.treasury > -nation.pop * 0.3) {
      const coastalTribes = tribes.filter((t) => ctx.coastal(s, t) &&
        (t.urban?.buildings.port ?? 0) > 0);
      const hasNavy = myUnits.some((u) => u.kind === "navy");
      const wantNavy = !hasNavy && coastalTribes.length > 0 &&
        (ctx.hasAdv(capital, "sailing") || ctx.hasAdv(capital, "shipbuilding"));
      const home = wantNavy ? (coastalTribes[0] as Tribe)
        : [...tribes].sort((a, b) =>
            ctx.popOf(ctx.members(s, b.id)) -
            ctx.popOf(ctx.members(s, a.id)))[0] as Tribe;
      const kind: ArmyKind = wantNavy ? "navy"
        : nation.isEmpire || nation.pop > 1600 ? "standing"
        : myUnits.length === 0 ? "militia" : "garrison";
      raiseUnit(s, r, ctx, nation, home, kind,
        clamp(desired - currentSoldiers, 26, 240));
    }
    // over-mobilized or broke: demobilize the weakest militia first
    if (currentSoldiers > desired * 1.7 ||
        nation.treasury < -nation.pop * 0.85) {
      const weakest = [...myUnits]
        .sort((a, b) => armyStrength(a) - armyStrength(b))[0];
      if (weakest && weakest.kind !== "standing") {
        demobilize(s, ctx, weakest, "因财政压力裁撤");
        ctx.addEvent(s, "军事", `${nation.name}裁撤${weakest.name}`,
          `国库难以支撑庞大的军费，${nation.rulerName}下令裁撤${weakest.name}，士兵们领了遣散粮返回故乡务农。国家的剑收回了鞘中，财政的喘息也随之而来。`,
          nation.civId, { nationId: nation.id, entityKind: "army",
            entityId: weakest.id });
      }
    }
    // ---- upkeep: treasury pays, reserves feed; arrears hurt morale ----
    let totalUpkeep = 0;
    for (const unit of myUnits) {
      if (unit.status === "demobilizing" || unit.size === 0) continue;
      totalUpkeep += unit.upkeep;
      const foodNeed = unit.size * 0.32;
      const fromReserves = Math.min(nation.reserves.food, foodNeed);
      nation.reserves.food -= fromReserves;
      const shortfall = foodNeed - fromReserves;
      if (shortfall > 4) {
        // requisition from member stores (real transfer, real resentment)
        const home = ctx.tribeById(s, unit.homeTribeId);
        if (home && home.store.food > shortfall) {
          home.store.food -= shortfall;
          home.unrest = clamp((home.unrest ?? 20) + 1.4, 0, 100);
        } else {
          unit.morale = clamp(unit.morale - 6, 0, 100);
        }
      }
      // training & equipment drift toward what the state can afford
      const funded = nation.treasury > 0;
      unit.training = clamp(unit.training +
        (funded ? 2.2 : -1.6) + (unit.battles > 0 ? 0.7 : 0), 4, 96);
      const equipTarget = clamp(16 +
        (ctx.hasAdv(capital, "iron") ? 24 : 0) +
        (ctx.hasAdv(capital, "metallurgy") ? 16 : 0) +
        (ctx.hasAdv(capital, "advMetallurgy") ? 14 : 0) +
        (nation.treasury > nation.pop ? 10 : 0), 5, 97);
      unit.equipment = clamp(unit.equipment +
        (equipTarget - unit.equipment) * 0.14, 4, 97);
      unit.morale = clamp(unit.morale +
        (nation.satisfaction - 50) * 0.03 +
        (funded ? 0.8 : -2.4) + r.range(-1, 1), 4, 98);
      // wages into soldiers' pockets
      for (const id of unit.memberIds.slice(0, 18)) {
        const p = s.residents.find((q) => q.id === id);
        if (p) p.goods = r1((p.goods ?? 0) + nation.wage * 0.3);
      }
      // veterans retire, recruits trickle in to keep the rolls full
      for (const id of [...unit.memberIds]) {
        const p = s.residents.find((q) => q.id === id);
        if (p && p.age > 56 && r.chance(0.4)) {
          p.armyId = null;
          if (p.job === "soldier" || p.job === "sailor") p.job = "none";
          unit.memberIds = unit.memberIds.filter((x) => x !== id);
          ctx.log(p, `${s.year}年年老退伍，回到故乡。`);
        }
      }
    }
    nation.treasury -= totalUpkeep;
    nation.militarySpend = r1(totalUpkeep);
    nation.budget.military = Math.round(totalUpkeep);
    if (totalUpkeep > 24) {
      ctx.ledger(s, "军费", nation.name, "各军团",
        `年度军费（${myUnits.filter((u) => u.size > 0).length}支部队）`,
        totalUpkeep);
    }
    // long wars drain the state
    const atWar = (s.stateWars ?? []).some((w) => w.phase === "war" &&
      (w.a === nation.id || w.b === nation.id));
    if (atWar) {
      nation.satisfaction = clamp(nation.satisfaction - 1.8, 0, 100);
      nation.stability = clamp(nation.stability - 1.1, 0, 100);
    }
  }
  // remove fully demobilized / annihilated units (history archived)
  s.armies = s.armies.filter((u) => u.size > 0 || u.status !== "demobilizing");
  tickStateWars(s, r, ctx);
  if (s.stateWars.length > MAX_STATE_WARS) {
    s.stateWars = s.stateWars.filter((w) => w.phase === "war")
      .concat(s.stateWars.filter((w) => w.phase !== "war").slice(-24));
  }
}

/** Kill a share of a unit's members (real residents), wound the rest. */
function unitCasualties(
  s: WorldState, r: RngLike, ctx: EmpireCtx, unit: ArmyUnit,
  severity: number, cause: string,
): number {
  let deaths = 0;
  for (const id of [...unit.memberIds]) {
    const p = s.residents.find((q) => q.id === id);
    if (!p) continue;
    if (p.n <= 1.01) {
      if (r.chance(clamp(severity, 0, 0.8))) {
        deaths += p.n;
        const wasCommander = p.id === unit.commanderId;
        ctx.killResident(s, p, cause);
        if (wasCommander) {
          unit.morale = clamp(unit.morale - 14, 0, 100);
          unit.history.push(`${s.year}年统帅${p.name}阵亡`);
        }
        continue;
      }
    } else {
      const lost = p.n * clamp(severity, 0, 0.75);
      const newN = Math.round((p.n - lost) * 100) / 100;
      const actualLost = Math.round((p.n - newN) * 100) / 100;
      deaths += actualLost;
      ctx.noteDeath(s, actualLost, cause);
      p.n = newN;
      if (p.n < 0.5) { ctx.killResident(s, p, cause); continue; }
    }
    p.health = clamp(p.health - severity * r.range(16, 40), 2, 100);
  }
  unit.memberIds = unit.memberIds.filter((id) =>
    s.residents.some((p) => p.id === id));
  unit.size = Math.round(unit.memberIds
    .map((id) => s.residents.find((p) => p.id === id))
    .reduce((a, p) => a + (p?.n ?? 0), 0));
  return deaths;
}

/** State-level war: declared from grievance, ambition and power gaps;
 *  settled seasonally by army strength, geography, finance, morale and
 *  stability; ended by exhaustion into truce/peace with reparations,
 *  territory exchange or vassalage, then reconstruction. */
export function tickStateWars(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  const nations = (s.states ?? []).filter((n) => n.alive);
  // declarations
  const activeWars = s.stateWars.filter((w) => w.phase === "war").length;
  if (activeWars < 3) {
    for (let i = 0; i < nations.length; i++) {
      for (let j = i + 1; j < nations.length; j++) {
        const a = nations[i] as Nation, b = nations[j] as Nation;
        if (a.vassalOf === b.id || b.vassalOf === a.id) continue;
        if (a.federationId != null && a.federationId === b.federationId) continue;
        if (s.stateWars.some((w) => w.phase === "war" &&
            ((w.a === a.id && w.b === b.id) ||
             (w.a === b.id && w.b === a.id)))) continue;
        const rel = ctx.stateRelBetween(s, a.id, b.id);
        if (rel.alliance || rel.score > -16) continue;
        const capA = ctx.tribeById(s, a.capitalTribeId);
        const capB = ctx.tribeById(s, b.capitalTribeId);
        if (!capA || !capB) continue;
        const dist = distCells(capA.x, capA.y, capB.x, capB.y);
        const reach = (s.provinces ?? []).some((p) =>
          p.nationId === a.id && p.dissolvedYear == null &&
          distCells(p.x, p.y, capB.x, capB.y) < 15) || dist < 24;
        if (!reach) continue;
        const rulerA = s.residents.find((p) => p.id === a.rulerId);
        const ambition = ((rulerA?.pers?.ambitious ?? 50) +
          (rulerA?.pers?.brave ?? 50)) / 2;
        const powerA = nationArmyStrength(s, a.id) + a.pop * 0.05;
        const powerB = nationArmyStrength(s, b.id) + b.pop * 0.05;
        const borderFriction = (s.provinces ?? []).some((p) =>
          p.nationId === a.id && p.dissolvedYear == null &&
          (s.provinces ?? []).some((q) => q.nationId === b.id &&
            q.dissolvedYear == null &&
            distCells(p.x, p.y, q.x, q.y) < 7)) ? 14 : 0;
        const tension = rel.grievance * 0.85 +
          Math.max(0, -rel.score - 14) * 0.8 +
          Math.max(0, ambition - 54) * 0.7 +
          (a.ideology === "开疆拓土" ? 16 : 0) +
          (powerA > powerB * 1.5 ? 12 : 0) + borderFriction;
        if (tension < 52 || !r.chance(clamp((tension - 44) / 130, 0.03, 0.32))) {
          continue;
        }
        const cause = rel.grievance > 44 ? "历史积怨与边境冲突"
          : a.ideology === "开疆拓土" ? "开疆拓土的野心" : "势力范围之争";
        const war: StateWar = {
          id: s.nextId++, a: a.id, b: b.id, cause,
          startYear: s.year, endYear: null, phase: "war",
          casualtiesA: 0, casualtiesB: 0,
          exhaustionA: 0, exhaustionB: 0, outcome: "",
          x: (capA.x + capB.x) / 2, y: (capA.y + capB.y) / 2,
        };
        s.stateWars.push(war);
        rel.alliance = false;
        rel.tradePact = false;
        rel.score = clamp(rel.score - 22, -100, 100);
        for (const unit of s.armies.filter((u) =>
            u.nationId === a.id || u.nationId === b.id)) {
          unit.status = "marching";
        }
        ctx.addEvent(s, "军事", `${a.name}向${b.name}宣战`,
          `${cause}。${a.rulerName}下令各军团向边境集结，${b.name}的守备军与民兵也拿起了武器。商队停驶，使节被召回——两个国家的命运将由军团、财政与民心共同决定。`,
          a.civId, { nationId: a.id, entityKind: "war", entityId: war.id });
        ctx.addChronicle(s, "军事", `${a.name}与${b.name}开战（${cause}）`);
      }
    }
  }
  // campaigns: one abstract battle per war per year (seasonal detail is
  // folded into the yearly settlement to bound compute)
  for (const war of s.stateWars.filter((w) => w.phase === "war")) {
    const a = nations.find((n) => n.id === war.a);
    const b = nations.find((n) => n.id === war.b);
    if (!a || !b) { war.phase = "done"; war.endYear = s.year; continue; }
    const unitsA = s.armies.filter((u) => u.nationId === a.id && u.size > 0);
    const unitsB = s.armies.filter((u) => u.nationId === b.id && u.size > 0);
    const capA = ctx.tribeById(s, a.capitalTribeId);
    const capB = ctx.tribeById(s, b.capitalTribeId);
    // geography: defender's terrain + distance from attacker's capital
    const dist = capA && capB ? distCells(capA.x, capA.y, capB.x, capB.y) : 14;
    const supplyMul = clamp(1.12 - dist / 90, 0.62, 1.1);
    const financeMul = (n: Nation) =>
      clamp(0.72 + n.treasury / Math.max(n.pop * 1.6, 1), 0.5, 1.24);
    const stabilityMul = (n: Nation) => 0.66 + n.stability / 160;
    const powerA = (unitsA.reduce((sum, u) => sum + armyStrength(u), 0) +
      a.pop * 0.035) * supplyMul * financeMul(a) * stabilityMul(a) *
      r.range(0.82, 1.2);
    const powerB = (unitsB.reduce((sum, u) => sum + armyStrength(u), 0) +
      b.pop * 0.035) * 1.1 * financeMul(b) * stabilityMul(b) *
      r.range(0.82, 1.2);
    const [winner, loser, winUnits, loseUnits, winPower, losePower] =
      powerA >= powerB
        ? [a, b, unitsA, unitsB, powerA, powerB] as const
        : [b, a, unitsB, unitsA, powerB, powerA] as const;
    const margin = clamp((winPower - losePower) / Math.max(winPower, 1), 0, 0.85);
    let deathsLoser = 0, deathsWinner = 0;
    for (const unit of loseUnits) {
      unit.battles++;
      deathsLoser += unitCasualties(s, r, ctx, unit,
        clamp(0.05 + margin * 0.16, 0.03, 0.24), "在国家战争中阵亡");
      unit.morale = clamp(unit.morale - 8, 0, 100);
    }
    for (const unit of winUnits) {
      unit.battles++;
      unit.victories++;
      deathsWinner += unitCasualties(s, r, ctx, unit,
        clamp(0.028 + margin * 0.05, 0.015, 0.1), "在国家战争中阵亡");
      unit.morale = clamp(unit.morale + 5, 0, 100);
      unit.training = clamp(unit.training + 2.4, 0, 97);
      const commander = s.residents.find((p) => p.id === unit.commanderId);
      if (commander) {
        commander.fame = clamp((commander.fame ?? 0) + 4.5, 0, 100);
        if ((commander.fame ?? 0) > 46) {
          ctx.promoteFigure(s, commander, "将领",
            `${winner.name}名将`, winner.name);
        }
      }
    }
    // civilian toll in the loser's border provinces (real residents)
    const borderTribes = nationTribes(s, loser, ctx)
      .sort((x, y) => distCells(x.x, x.y, war.x, war.y) -
        distCells(y.x, y.y, war.x, war.y)).slice(0, 2);
    for (const tribe of borderTribes) {
      const members = ctx.members(s, tribe.id)
        .filter((p) => !p.armyId && p.age >= 14);
      for (const p of members.slice(0, 6)) {
        if (r.chance(0.16 + margin * 0.2)) {
          if (p.n > 1.01) {
            const newN = Math.round(p.n * 0.6 * 100) / 100;
            const actualLost = Math.round((p.n - newN) * 100) / 100;
            deathsLoser += actualLost;
            ctx.noteDeath(s, actualLost, "在战争波及中死去");
            p.n = newN;
          } else {
            deathsLoser += p.n;
            ctx.killResident(s, p, "在战争波及中死去");
          }
        }
      }
      tribe.unrest = clamp((tribe.unrest ?? 20) + 7, 0, 100);
      // loot from border stores, carried to the winner's reserves
      for (const kind of ["food", "hide", "ore"] as const) {
        const loot = Math.round(Math.min(
          tribe.store[kind] * (0.08 + margin * 0.16), 150));
        if (loot > 5) {
          tribe.store[kind] -= loot;
          winner.reserves[kind] += loot;
        }
      }
    }
    if (winner === a) {
      war.casualtiesA += Math.round(deathsWinner);
      war.casualtiesB += Math.round(deathsLoser);
    } else {
      war.casualtiesB += Math.round(deathsWinner);
      war.casualtiesA += Math.round(deathsLoser);
    }
    war.exhaustionA = clamp(war.exhaustionA + 13 +
      (a.treasury < 0 ? 7 : 0) + deathsWinner * 0.02, 0, 100);
    war.exhaustionB = clamp(war.exhaustionB + 13 +
      (b.treasury < 0 ? 7 : 0) + deathsLoser * 0.02, 0, 100);
    // front moves toward the loser's capital along a real land path
    const winCap = winner === a ? capA : capB;
    const loseCap = loser === a ? capA : capB;
    if (winCap && loseCap) {
      const path = findPath(s.biomes, winCap, loseCap, "land", {
        roadQ: ctx.roadQuality(s), roadVersion: ctx.roadVersion(s),
      });
      if (path) {
        recordTraffic(s, path.cells, 0.6);
        const pos = pathPosition(path.cells, clamp(0.34 + margin * 0.4, 0, 0.92));
        war.x = pos.x; war.y = pos.y;
        for (const unit of winUnits) { unit.x = pos.x; unit.y = pos.y; }
      }
    }
    ctx.addEvent(s, "军事", `${winner.name}在与${loser.name}的战争中占上风`,
      `边境会战以${winner.name}的胜利告终：${loser.name}约${Math.round(deathsLoser)}名军民死伤，${winner.name}约${Math.round(deathsWinner)}人。军团的训练、财政的厚度与民心的向背，在这一战里都显出了分量。`,
      winner.civId, { nationId: winner.id, entityKind: "war",
        entityId: war.id });
    // peace when exhaustion, collapse or decisive margin demands it
    const years = s.year - war.startYear;
    const exhausted = war.exhaustionA > 68 || war.exhaustionB > 68 ||
      years >= 7 || loser.stability < 24 || margin > 0.62;
    if (exhausted && r.chance(0.72)) {
      settleStateWar(s, r, ctx, war, winner, loser, margin);
    }
  }
}

function settleStateWar(
  s: WorldState, r: RngLike, ctx: EmpireCtx, war: StateWar,
  winner: Nation, loser: Nation, margin: number,
) {
  war.phase = "done";
  war.endYear = s.year;
  const rel = ctx.stateRelBetween(s, winner.id, loser.id);
  rel.grievance = clamp(rel.grievance + 14, 0, 100);
  rel.score = clamp(rel.score - 8, -100, 100);
  rel.borderPact = true;
  // reparations from the loser's treasury and reserves
  const reparations = Math.round(clamp(
    Math.max(0, loser.treasury) * (0.24 + margin * 0.3) +
    loser.pop * margin * 0.06, 0, 900));
  loser.treasury -= reparations;
  winner.treasury += reparations;
  ctx.ledger(s, "赔偿", loser.name, winner.name,
    "停战赔款", reparations);
  // territory exchange: a border province changes hands when decisive
  let territoryNote = "边界恢复战前状态";
  const loserProvinces = (s.provinces ?? []).filter((p) =>
    p.nationId === loser.id && p.dissolvedYear == null && p.kind !== "core")
    .sort((x, y) => distCells(x.x, x.y, war.x, war.y) -
      distCells(y.x, y.y, war.x, war.y));
  const ceded = loserProvinces[0];
  if (ceded && margin > 0.3 && loser.tribeIds.length > 1) {
    const tribes = ceded.tribeIds
      .map((id) => ctx.tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive);
    for (const t of tribes) {
      ctx.detachTribeFromState(s, t, "战败割让");
      t.stateId = winner.id;
      winner.tribeIds.push(t.id);
      t.indepPressure = 46;
      t.unrest = clamp((t.unrest ?? 20) + 16, 0, 100);
    }
    ceded.dissolvedYear = s.year;
    ceded.history.push(`${s.year}年战败割让给${winner.name}`);
    territoryNote = `${ceded.name}割让给${winner.name}（约${Math.round(ceded.pop).toLocaleString()}人随土地易主）`;
  } else if (margin > 0.5 && loser.pop < winner.pop * 0.5 &&
      loser.stability < 44 && r.chance(0.5)) {
    loser.vassalOf = winner.id;
    territoryNote = `${loser.name}成为${winner.name}的附属国，纳贡称臣`;
  }
  war.outcome = `停战议和：${territoryNote}，赔款约${reparations}`;
  // demobilize part of both armies; veterans go home, reconstruction
  for (const nation of [winner, loser]) {
    const units = s.armies.filter((u) => u.nationId === nation.id &&
      u.size > 0);
    for (const unit of units) unit.status = "garrison";
    const militia = units.find((u) => u.kind === "militia");
    if (militia) demobilize(s, ctx, militia, "战后遣散");
    nation.stability = clamp(nation.stability +
      (nation === winner ? 5 : -4), 0, 100);
    nation.satisfaction = clamp(nation.satisfaction + 3, 0, 100);
    // reconstruction: reserves flow to border tribes
    for (const tribe of nationTribes(s, nation, ctx).slice(0, 3)) {
      const give = Math.min(nation.reserves.food * 0.2, 120);
      if (give > 8) {
        nation.reserves.food -= give;
        ctx.deposit(tribe, ctx.popOf(ctx.members(s, tribe.id)), "food", give);
      }
      tribe.morale = clamp(tribe.morale + 5, 0, 100);
    }
  }
  ctx.addEvent(s, "军事", `${winner.name}与${loser.name}停战议和`,
    `历时${s.year - war.startYear}年的战争结束了（双方死伤约${war.casualtiesA + war.casualtiesB}人）。条约规定：${territoryNote}，${loser.name}支付赔款约${reparations}。民兵解甲归田，边境村落开始重建，仇恨的种子则埋进了下一代人的记忆。`,
    winner.civId, { nationId: winner.id, entityKind: "war",
      entityId: war.id });
  ctx.addChronicle(s, "军事",
    `${winner.name}与${loser.name}停战（${territoryNote}）`);
  void cellOf;
}
