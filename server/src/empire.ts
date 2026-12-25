// Empire & administration layer: provinces, political forms, imperial
// formation/decline, administrative cost, successor states and the
// dynamic world-order ranking.
//
// A nation becomes an empire only when territory, population,
// administrative capacity, economy and cultural influence jointly clear
// real thresholds sustained over years — never by renaming. Provinces
// are real administrative units with capitals, governors (living
// residents with competence/loyalty/ambition), budgets and culture mix;
// distance, terrain, transport and cultural difference make far
// provinces expensive and rebellious, which is what eventually tears
// empires apart or forces reform.

import type { ArchiveIds } from "./archive";
import {
  cellOf, cellX, cellY, distCells, findPath, isCoastalCell,
} from "./geography";
import type {
  Civ, Nation, Resident, ResourceKind, Store, Tribe, TribeRelation,
  WorldState,
} from "./sim";
import type { RngLike } from "./culture";

export const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, v));
export const r1 = (v: number) => Math.round(v * 10) / 10;

/** Callbacks into the core engine (sim.ts), same pattern as culture.ts. */
export interface EmpireCtx {
  addEvent(s: WorldState, kind: string, title: string, body: string,
    civId?: number | null, ids?: ArchiveIds): void;
  addChronicle(s: WorldState, kind: string, text: string): void;
  members(s: WorldState, tribeId: number): Resident[];
  popOf(members: Resident[]): number;
  aliveTribes(s: WorldState): Tribe[];
  tribeById(s: WorldState, id: number): Tribe | undefined;
  hasAdv(tribe: Tribe, id: string, min?: number): boolean;
  hasTech(tribe: Tribe, id: string, min?: number): boolean;
  nationOf(s: WorldState, tribe: Tribe): Nation | undefined;
  addDeed(p: Resident, text: string): void;
  addMem(p: Resident, text: string): void;
  log(p: Resident, text: string): void;
  advName(id: string): string;
  eraName(idx: number): string;
  deposit(tribe: Tribe, pop: number, kind: ResourceKind, amount: number): void;
  killResident(s: WorldState, p: Resident, cause: string): void;
  /** population bookkeeping (stability layer) */
  noteDeath(s: WorldState, n: number, cause: string): void;
  noteMigration(s: WorldState, n: number): void;
  noteRecruited(s: WorldState, n: number): void;
  noteColonists(s: WorldState, n: number): void;
  invalidateIndex(s: WorldState): void;
  relationBetween(s: WorldState, a: number, b: number): TribeRelation;
  exchangeKnowledge(s: WorldState, r: RngLike, a: Tribe, b: Tribe, strength: number): void;
  noteCultureContact(s: WorldState, host: Tribe, source: Tribe, amount: number): void;
  computeTerritory(s: WorldState): void;
  aggregateCiv(s: WorldState, civ: Civ): void;
  detachTribeFromState(s: WorldState, tribe: Tribe, reason: string): void;
  dissolveState(s: WorldState, r: RngLike, n: Nation, why: string): void;
  stateRelBetween(s: WorldState, a: number, b: number): {
    score: number; trust: number; grievance: number;
    tradePact: boolean; borderPact: boolean; alliance: boolean; mem: string[];
  };
  coastal(s: WorldState, tribe: Tribe): boolean;
  surplusOf(tribe: Tribe, pop: number, kind: ResourceKind): number;
  personName(r: RngLike): string;
  cityName(r: RngLike): string;
  /** create an empty tribe (no residents yet) at a site */
  createTribeAt(s: WorldState, r: RngLike, civ: Civ, x: number, y: number,
    opts: { name?: string; cityName?: string; parent?: Tribe | null;
      store?: Store; techs?: Tribe["techs"] }): Tribe;
  electLeader(s: WorldState, r: RngLike, tribe: Tribe,
    members: Resident[], announce: boolean): void;
  /** found a nation from tribes that already qualify / secede */
  foundNation(s: WorldState, r: RngLike, tribes: Tribe[],
    opts?: { name?: string; successorOf?: number | null }): Nation | null;
  /** split a tribe into a new civilization (overseas independence) */
  foundCivFromTribe(s: WorldState, r: RngLike, tribe: Tribe,
    parent: Civ, name?: string): Civ;
  promoteFigure(s: WorldState, p: Resident, roleType: string,
    title: string, stateName?: string): void;
  /** unified transaction ledger (commerce.ts) */
  ledger(s: WorldState, kind: string, from: string, to: string,
    detail: string, value: number): void;
  roadQuality(s: WorldState): Map<number, number>;
  roadVersion(s: WorldState): number;
}

// ---------------- political forms & provinces ----------------
export type EmpireForm =
  | "central" | "feudal" | "commercial" | "theocracy" | "union" | "federation";
export const FORM_LABELS: Record<EmpireForm, string> = {
  central: "中央集权帝国", feudal: "封建王国", commercial: "商业共和国",
  theocracy: "神权国家", union: "联合王国", federation: "联邦国家",
};
export type ProvinceKind =
  | "core" | "province" | "fief" | "autonomous" | "frontier" | "overseas";
export const PROVINCE_KIND_LABELS: Record<ProvinceKind, string> = {
  core: "京畿", province: "行省", fief: "封地",
  autonomous: "自治领", frontier: "边疆地区", overseas: "海外领地",
};

export interface Province {
  id: number;
  nationId: number;
  civId: number;
  name: string;
  kind: ProvinceKind;
  capitalTribeId: number;
  capitalName: string;
  tribeIds: number[];
  x: number; y: number;
  foundedYear: number;
  dissolvedYear: number | null;
  pop: number;
  landCells: number;
  /** yearly fiscal balance: tax remitted minus admin cost */
  budget: number;
  taxRemitted: number;
  adminCost: number;
  /** 0..100 how hard this province is to govern from the capital */
  governDifficulty: number;
  autonomy: number; // 0..100
  loyalty: number; // 0..100 toward the central government
  unrest: number; // 0..100
  governorId: number | null;
  governorName: string;
  governorSince: number;
  govCompetence: number;
  govLoyalty: number;
  govAmbition: number;
  govGoal: string;
  /** dominant culture/religion/language shares as readable summary */
  cultureNote: string;
  resourcesNote: string;
  history: string[];
}

export type Lifecycle =
  | "founding" | "growing" | "prosperous" | "peak" | "stagnant"
  | "declining" | "reforming" | "collapsing";
export const LIFECYCLE_LABELS: Record<Lifecycle, string> = {
  founding: "建国", growing: "成长", prosperous: "繁荣", peak: "鼎盛",
  stagnant: "停滞", declining: "衰退", reforming: "改革", collapsing: "崩溃边缘",
};

export interface PowerEntry {
  nationId: number;
  name: string;
  power: number; // composite national strength 0..100+
  influence: number; // soft power: culture, trade, diplomacy
  econ: number; tech: number; military: number; governance: number;
  tags: string[]; // 霸权 / 地区强国 / 文化中心 / 商业中心 / 科技中心 / 海洋强国
}

export const MAX_PROVINCES = 240;

const GOV_GOALS = [
  "让行省粮仓充盈", "修通通往都城的道路", "压制地方豪强", "招揽商队与工匠",
  "扩建首府城墙", "与邻省联姻结盟", "积累自己的声望", "推广都城的律法",
  "开垦边疆荒地", "修建神庙与学校",
];

function nationTribes(s: WorldState, n: Nation, ctx: EmpireCtx): Tribe[] {
  return n.tribeIds.map((id) => ctx.tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
}

/** Cultural distance between a province's people and the capital tribe. */
function cultureGap(_s: WorldState, capital: Tribe, tribes: Tribe[]): number {
  let gap = 0, n = 0;
  for (const t of tribes) {
    let g = 0;
    if (t.cultureId !== capital.cultureId) g += 0.4;
    if ((t.languageId ?? -1) !== (capital.languageId ?? -2)) g += 0.3;
    const relA = capital.religionShares ?? {};
    const relB = t.religionShares ?? {};
    const domA = Object.entries(relA).sort((a, b) => b[1] - a[1])[0]?.[0];
    const domB = Object.entries(relB).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (domA && domB && domA !== domB) g += 0.3;
    gap += g; n++;
  }
  return n ? gap / n : 0;
}

/** Travel cost from the capital to a tribe: real path cost when a land
 *  route exists, sea route for overseas, straight-line penalty when the
 *  province is cut off entirely (which is itself a governance crisis). */
export function governTravelCost(
  s: WorldState, ctx: EmpireCtx, from: Tribe, to: Tribe,
): { cost: number; overseas: boolean; cutOff: boolean } {
  if (from.id === to.id) return { cost: 0, overseas: false, cutOff: false };
  const land = findPath(s.biomes, from, to, "land", {
    roadQ: ctx.roadQuality(s), roadVersion: ctx.roadVersion(s),
  });
  if (land) return { cost: land.cost, overseas: false, cutOff: false };
  const sea = findPath(s.biomes, from, to, "sea", { deepPenalty: 1.15 });
  if (sea) return { cost: sea.cost * 0.8 + 6, overseas: true, cutOff: false };
  return { cost: distCells(from.x, from.y, to.x, to.y) * 3 + 30,
    overseas: true, cutOff: true };
}

function pickGovernor(
  s: WorldState, r: RngLike, ctx: EmpireCtx, province: Province,
  tribes: Tribe[], nation: Nation,
) {
  const candidates: Resident[] = [];
  for (const t of tribes) {
    for (const p of ctx.members(s, t.id)) {
      if (p.age >= 24 && p.age <= 66 && p.id !== nation.rulerId &&
          !p.armyId && !p.shipId) candidates.push(p);
    }
  }
  if (!candidates.length) {
    province.governorId = null;
    province.governorName = "（空缺）";
    return;
  }
  const scored = candidates.map((p) => ({
    p,
    score: (p.pers?.wise ?? 50) * 0.5 + (p.pers?.loyal ?? 50) * 0.34 +
      (p.pers?.ambitious ?? 50) * 0.3 + (p.fame ?? 0) * 0.4 +
      (p.job === "official" ? 14 : 0) + r.range(0, 9),
  })).sort((a, b) => b.score - a.score);
  const gov = (scored[0] as { p: Resident }).p;
  province.governorId = gov.id;
  province.governorName = gov.name;
  province.governorSince = s.year;
  province.govCompetence = Math.round(clamp(
    (gov.pers?.wise ?? 50) * 0.55 + (gov.pers?.diligent ?? 50) * 0.3 +
    (gov.jobXp ?? 0) * 0.12, 5, 98));
  province.govLoyalty = Math.round(clamp(
    (gov.pers?.loyal ?? 50) * 0.8 + (100 - (gov.pers?.ambitious ?? 50)) * 0.25 +
    r.range(-6, 8), 3, 98));
  province.govAmbition = Math.round(clamp(
    (gov.pers?.ambitious ?? 50) * 0.85 + (gov.fame ?? 0) * 0.2, 3, 98));
  province.govGoal = r.pick(GOV_GOALS);
  gov.job = "official";
  gov.notable = true; // governors keep individual identity
  ctx.addMem(gov, `${s.year}年出任${nation.name}${province.name}地方长官`);
  ctx.log(gov, `${s.year}年，被任命为${province.name}长官，治所${province.capitalName}。`);
}

function provinceName(r: RngLike, _ctx: EmpireCtx, capital: Tribe,
  kind: ProvinceKind): string {
  const root = capital.cityName.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "");
  const suffix = kind === "core" ? "京畿"
    : kind === "fief" ? "封地"
    : kind === "autonomous" ? "自治领"
    : kind === "frontier" ? "边疆"
    : kind === "overseas" ? "海外领"
    : r.pick(["行省", "郡", "州", "道"]);
  return `${root}${suffix}`;
}

/** (Re)draw a nation's provinces from its member tribes: the capital
 *  tribe is the core; other tribes cluster by proximity and reachability.
 *  Existing provinces keep identity/governor when their capital tribe
 *  stays in the same nation. */
export function syncProvinces(
  s: WorldState, r: RngLike, ctx: EmpireCtx, nation: Nation,
  announce: boolean,
): Province[] {
  if (!Array.isArray(s.provinces)) s.provinces = [];
  const tribes = nationTribes(s, nation, ctx);
  const capital = ctx.tribeById(s, nation.capitalTribeId) ?? tribes[0];
  if (!capital || !tribes.length) return [];
  const mine = s.provinces.filter((p) => p.nationId === nation.id &&
    p.dissolvedYear == null);
  // cluster: capital alone as core; greedy grouping of the rest by
  // distance to a cluster seed (reachable clusters stay together)
  const clusters: Tribe[][] = [[capital]];
  const rest = tribes.filter((t) => t.id !== capital.id)
    .sort((a, b) => distCells(capital.x, capital.y, a.x, a.y) -
      distCells(capital.x, capital.y, b.x, b.y));
  for (const t of rest) {
    const travel = governTravelCost(s, ctx, capital, t);
    let placed = false;
    if (!travel.overseas) {
      for (const cluster of clusters.slice(1)) {
        const seed = cluster[0] as Tribe;
        if (distCells(seed.x, seed.y, t.x, t.y) <= 8.5 && cluster.length < 4) {
          cluster.push(t); placed = true; break;
        }
      }
    }
    if (!placed) clusters.push([t]);
  }
  const result: Province[] = [];
  const usedOld = new Set<number>();
  for (const cluster of clusters) {
    const head = [...cluster].sort((a, b) =>
      ctx.popOf(ctx.members(s, b.id)) - ctx.popOf(ctx.members(s, a.id)))[0] as Tribe;
    const isCore = cluster.includes(capital);
    const travel = governTravelCost(s, ctx, capital, head);
    const dist = distCells(capital.x, capital.y, head.x, head.y);
    const kind: ProvinceKind = isCore ? "core"
      : travel.overseas ? "overseas"
      : dist > 17 ? "frontier"
      : nation.form === "feudal" ? "fief"
      : nation.form === "federation" || nation.form === "union" ? "autonomous"
      : "province";
    let province = mine.find((p) => p.capitalTribeId === head.id &&
      !usedOld.has(p.id));
    if (!province) {
      province = {
        id: s.nextId++, nationId: nation.id, civId: nation.civId,
        name: provinceName(r, ctx, head, kind), kind,
        capitalTribeId: head.id, capitalName: head.cityName,
        tribeIds: cluster.map((t) => t.id), x: head.x, y: head.y,
        foundedYear: s.year, dissolvedYear: null,
        pop: 0, landCells: 0, budget: 0, taxRemitted: 0, adminCost: 0,
        governDifficulty: 0,
        autonomy: kind === "autonomous" ? 62 : kind === "fief" ? 48
          : kind === "overseas" ? 44 : kind === "frontier" ? 34 : 16,
        loyalty: 66, unrest: 20,
        governorId: null, governorName: "", governorSince: s.year,
        govCompetence: 50, govLoyalty: 60, govAmbition: 40, govGoal: "",
        cultureNote: "", resourcesNote: "", history: [],
      };
      s.provinces.push(province);
      if (announce && nation.pop > 700) {
        ctx.addEvent(s, "国家", `${nation.name}设立${province.name}`,
          `${nation.name}将${head.cityName}一带划为${PROVINCE_KIND_LABELS[kind]}「${province.name}」，治所设在${head.cityName}，由地方长官代表中央治理。` +
          `${travel.overseas ? "它与都城隔海相望，政令与贡赋都要乘船往来。" : dist > 14 ? "路途遥远，政令往返需要数月。" : ""}`,
          nation.civId, { nationId: nation.id, entityKind: "province",
            entityId: province.id });
        province.history.push(`${s.year}年设立`);
      }
    } else {
      usedOld.add(province.id);
      province.kind = kind;
      province.tribeIds = cluster.map((t) => t.id);
      province.capitalName = head.cityName;
      province.x = head.x; province.y = head.y;
      province.civId = nation.civId;
    }
    // refresh live figures
    province.pop = Math.round(cluster.reduce((a, t) =>
      a + ctx.popOf(ctx.members(s, t.id)), 0));
    province.landCells = cluster.reduce((a, t) => a + (t.landCells ?? 0), 0);
    const gap = cultureGap(s, capital, cluster);
    province.governDifficulty = Math.round(clamp(
      travel.cost * 1.15 + gap * 34 + (travel.cutOff ? 26 : 0) -
      (head.urban?.buildings.admin ?? 0) * 4 -
      (ctx.hasAdv(head, "writing") ? 5 : 0), 2, 98));
    const faiths = new Map<string, number>();
    for (const t of cluster) {
      for (const [rid, share] of Object.entries(t.religionShares ?? {})) {
        faiths.set(rid, (faiths.get(rid) ?? 0) + share);
      }
    }
    const domFaith = [...faiths.entries()].sort((a, b) => b[1] - a[1])[0];
    const faithName = domFaith
      ? (s.religions ?? []).find((x) => x.id === Number(domFaith[0]))?.name
      : undefined;
    const langName = (s.languages ?? [])
      .find((l) => l.id === head.languageId)?.name;
    province.cultureNote =
      `${head.culture?.totem ?? ""}图腾 · ${faithName ?? head.culture?.faith ?? "民间信仰"}` +
      `${langName ? ` · ${langName}` : ""}`;
    province.resourcesNote = head.specialty ?? "自给自足";
    // governor: replace when dead, gone, or long-serving & disloyal
    const govAlive = province.governorId != null &&
      s.residents.some((p) => p.id === province.governorId &&
        p.tribeId != null && province.tribeIds.includes(p.tribeId));
    if (!govAlive || (s.year - province.governorSince > 26 &&
        r.chance(0.3))) {
      pickGovernor(s, r, ctx, province, cluster, nation);
    }
    result.push(province);
  }
  // dissolve provinces whose land left the nation
  for (const old of mine) {
    if (!result.includes(old)) {
      old.dissolvedYear = s.year;
      old.history.push(`${s.year}年撤销（疆域变更）`);
    }
  }
  return result;
}

/** Imperial formation score: five real dimensions, sustained. */
export function empireScore(s: WorldState, ctx: EmpireCtx, nation: Nation): {
  total: number; land: number; pop: number; admin: number;
  econ: number; culture: number;
} {
  const tribes = nationTribes(s, nation, ctx);
  const provinces = (s.provinces ?? []).filter((p) =>
    p.nationId === nation.id && p.dissolvedYear == null);
  const land = clamp(nation.landCells / 5.2, 0, 100);
  const pop = clamp(14 + Math.log10(Math.max(nation.pop, 10) / 130) * 52, 0, 100);
  const adminBuildings = tribes.reduce((a, t) =>
    a + (t.urban?.buildings.admin ?? 0), 0);
  const admin = clamp(
    provinces.length * 9 + adminBuildings * 7 +
    nation.officials.length * 4 +
    (tribes.some((t) => ctx.hasAdv(t, "lawcode")) ? 14 : 0) +
    (tribes.some((t) => ctx.hasAdv(t, "writing")) ? 8 : 0) +
    nation.stability * 0.22, 0, 100);
  const econ = clamp(
    Math.max(0, nation.treasury) / Math.max(nation.pop, 1) * 9 +
    tribes.reduce((a, t) => a + (t.market ?? 0), 0) /
      Math.max(tribes.length, 1) * 0.42 +
    (nation.currencyKind === "metal" ? 16 : nation.currencyKind === "commodity" ? 8 : 0) +
    clamp(nation.outputTrend, -10, 18) * 0.5, 0, 100);
  const civ = s.civs.find((c) => c.id === nation.civId);
  const culture = clamp(
    Math.min(34, Math.log10((civ?.culture ?? 10) + 2) * 11) +
    tribes.reduce((a, t) => a + (t.culture?.cohesion ?? 50), 0) /
      Math.max(tribes.length, 1) * 0.4 +
    (nation.officialReligionId != null ? 10 : 0) +
    provinces.filter((p) => p.kind === "overseas").length * 6, 0, 100);
  const total = land * 0.22 + pop * 0.22 + admin * 0.2 +
    econ * 0.18 + culture * 0.18;
  return { total, land, pop, admin, econ, culture };
}

function chooseForm(s: WorldState, ctx: EmpireCtx, nation: Nation): EmpireForm {
  const tribes = nationTribes(s, nation, ctx);
  const capital = ctx.tribeById(s, nation.capitalTribeId);
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) /
    Math.max(tribes.length, 1);
  const ports = tribes.reduce((a, t) => a + (t.urban?.buildings.port ?? 0), 0);
  const temples = tribes.reduce((a, t) => a + (t.urban?.buildings.temple ?? 0), 0);
  if (nation.federationId != null) return "federation";
  if (nation.polity === "republic" && (marketAvg > 46 || ports >= 2)) {
    return "commercial";
  }
  if (nation.officialReligionId != null && temples >= 2 &&
      nation.religiousPolicy === "国教") return "theocracy";
  if (nation.polity === "aristocracy" ||
      tribes.some((t) => t.gov === "hereditary") && nation.tribeIds.length >= 4 &&
      (capital?.urban?.buildings.admin ?? 0) === 0) return "feudal";
  if (nation.tribeIds.length >= 5 &&
      new Set(tribes.map((t) => t.civId)).size > 1) return "union";
  return "central";
}

/** Yearly empire/administration tick for every living nation. Runs after
 *  the state economy tick so taxes are already collected; administrative
 *  cost, province budgets, autonomy drift, secession and imperial
 *  rise/fall all settle here against the real treasury. */
export function tickEmpireYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.provinces)) s.provinces = [];
  const nations = (s.states ?? []).filter((n) => n.alive);
  for (const nation of nations) {
    if (!nation.alive) continue;
    const tribes = nationTribes(s, nation, ctx);
    if (!tribes.length) continue;
    const provinces = syncProvinces(s, r, ctx, nation, true);
    const capital = ctx.tribeById(s, nation.capitalTribeId) ?? tribes[0] as Tribe;
    // ---- administrative cost: distance, terrain, culture, autonomy ----
    let totalAdmin = 0;
    for (const province of provinces) {
      const head = ctx.tribeById(s, province.capitalTribeId) ?? capital;
      const travel = governTravelCost(s, ctx, capital, head);
      const base = 2.2 + province.pop * 0.011 + province.landCells * 0.05;
      const distanceMul = 1 + travel.cost / 26 + province.governDifficulty / 130;
      const autonomyMul = 1 - province.autonomy / 260; // devolution is cheaper
      const competenceMul = 1.18 - province.govCompetence / 260;
      province.adminCost = r1(base * distanceMul * autonomyMul * competenceMul);
      // tax actually remitted falls with difficulty and disloyalty
      const grossTax = province.pop * nation.taxRate *
        (0.55 + (head.market ?? 0) / 130);
      const remitRate = clamp(1 - province.governDifficulty / 190 -
        Math.max(0, 55 - province.govLoyalty) / 220 -
        province.autonomy / 320, 0.18, 1);
      province.taxRemitted = r1(grossTax * remitRate);
      province.budget = r1(province.taxRemitted - province.adminCost);
      totalAdmin += province.adminCost;
      // loyalty / unrest dynamics
      const grievance =
        province.governDifficulty * 0.16 +
        Math.max(0, nation.taxRate - 0.13) * 160 +
        Math.max(0, 46 - nation.satisfaction) * 0.24 +
        (province.budget < -6 ? 5 : 0) +
        province.govAmbition * 0.05 -
        province.autonomy * 0.07 -
        province.govCompetence * 0.05;
      province.unrest = clamp(province.unrest +
        (grievance - 9) * 0.24 + r.range(-1.6, 1.6), 0, 100);
      province.loyalty = clamp(province.loyalty +
        (nation.legitimacy - 52) * 0.03 - province.unrest * 0.045 +
        (province.govLoyalty - 55) * 0.02 + r.range(-1, 1), 0, 100);
      // governor ages in office: loyalty and ambition drift with treatment
      province.govLoyalty = clamp(province.govLoyalty +
        (nation.treasury > 0 ? 0.5 : -1.4) +
        (province.autonomy > 55 ? 0.7 : -0.2) + r.range(-1.2, 1.2), 2, 98);
      province.govAmbition = clamp(province.govAmbition +
        (province.unrest > 55 ? 1.6 : -0.3) + r.range(-0.8, 1), 2, 98);
      // devolution: the centre trades control for calm when it must
      if (province.unrest > 62 && province.autonomy < 78 &&
          nation.stability > 34 && r.chance(0.4)) {
        province.autonomy = clamp(province.autonomy + 16, 0, 92);
        province.unrest = clamp(province.unrest - 18, 0, 100);
        province.loyalty = clamp(province.loyalty + 7, 0, 100);
        if (province.kind === "province" || province.kind === "frontier") {
          province.kind = "autonomous";
        }
        province.history.push(`${s.year}年获授自治`);
        ctx.addEvent(s, "国家", `${nation.name}授予${province.name}自治`,
          `${province.name}的怨气已难以靠政令压服，${nation.rulerName}选择权力下放：地方长官${province.governorName}获得征税与司法上的更大自主，换取对中央的效忠。帝国的缰绳松了一扣，疆域暂时保住了。`,
          nation.civId, { nationId: nation.id, entityKind: "province",
            entityId: province.id });
      }
      // administrative reform: a capable centre recentralises
      if (nation.form === "central" && province.autonomy > 40 &&
          nation.stability > 62 && province.govLoyalty > 62 &&
          r.chance(0.16)) {
        province.autonomy = clamp(province.autonomy - 14, 4, 92);
        province.history.push(`${s.year}年行政改革，中央收回部分权力`);
        ctx.addEvent(s, "国家", `${nation.name}在${province.name}推行行政改革`,
          `国势正盛，${nation.rulerName}派遣钦差整顿${province.name}的税册与官制，地方长官${province.governorName}交出了部分征税权。中央的政令第一次能直达这片土地的每个村落。`,
          nation.civId, { nationId: nation.id, entityKind: "province",
            entityId: province.id });
      }
    }
    nation.adminCost = r1(totalAdmin);
    nation.treasury -= totalAdmin;
    nation.budget.admin = Math.round((nation.budget.admin ?? 0) + totalAdmin);
    // fiscal strain from overextension feeds back into stability
    const overextension = provinces.reduce((a, p) =>
      a + Math.max(0, p.governDifficulty - 52), 0) / Math.max(provinces.length, 1);
    if (overextension > 16) {
      nation.stability = clamp(nation.stability - overextension * 0.03, 0, 100);
      nation.satisfaction = clamp(nation.satisfaction - 0.7, 0, 100);
    }
    // ---- imperial formation / loss ----
    const score = empireScore(s, ctx, nation);
    nation.empireScore = r1(score.total);
    const qualifies = score.total >= 62 && score.land >= 42 &&
      score.pop >= 48 && score.admin >= 44 && nation.pop >= 1500 &&
      provinces.length >= 3;
    nation.empireStreak = qualifies ? (nation.empireStreak ?? 0) + 1 : 0;
    if (!nation.isEmpire && (nation.empireStreak ?? 0) >= 4) {
      nation.isEmpire = true;
      nation.empireSince = s.year;
      nation.form = chooseForm(s, ctx, nation);
      const ruler = s.residents.find((p) => p.id === nation.rulerId);
      if (ruler) {
        ruler.title = nation.form === "commercial" ? "共和国执政官"
          : nation.form === "theocracy" ? "神权君主" : "皇帝";
        ruler.notable = true;
        ruler.fame = clamp((ruler.fame ?? 0) + 14, 0, 100);
        ctx.addDeed(ruler, `${s.year}年将${nation.name}升格为${FORM_LABELS[nation.form]}`);
        ctx.promoteFigure(s, ruler, "君主", ruler.title, nation.name);
      }
      ctx.addEvent(s, "国家", `${nation.name}成为${FORM_LABELS[nation.form]}`,
        `疆域${nation.landCells}格、人口约${Math.round(nation.pop).toLocaleString()}、${provinces.length}个行政区域，行政、经济与文化影响力共同跨过门槛（帝国评分${score.total.toFixed(0)}：领土${score.land.toFixed(0)}、人口${score.pop.toFixed(0)}、行政${score.admin.toFixed(0)}、经济${score.econ.toFixed(0)}、文化${score.culture.toFixed(0)}）。${nation.rulerName}在${nation.capitalName}接受各省长官的朝觐——这不是改个名字，而是治理机器真正覆盖了这片疆域。`,
        nation.civId, { nationId: nation.id, entityKind: "nation",
          entityId: nation.id });
      ctx.addChronicle(s, "国家",
        `${nation.name}升格为${FORM_LABELS[nation.form]}`);
      nation.history.push(`${s.year}年升格为${FORM_LABELS[nation.form]}`);
      if (nation.history.length > 26) {
        nation.history.splice(0, nation.history.length - 26);
      }
    } else if (nation.isEmpire && score.total < 44 &&
        nation.stability < 40) {
      // imperial title lapses when the substance is gone
      nation.isEmpire = false;
      ctx.addEvent(s, "国家", `${nation.name}的帝国光环褪去`,
        `疆域收缩、财政枯竭、行省离心，${nation.name}已无力维持帝国的治理机器（帝国评分跌至${score.total.toFixed(0)}）。史官在编年史里悄悄划掉了「帝国」二字。`,
        nation.civId, { nationId: nation.id, entityKind: "nation",
          entityId: nation.id });
      nation.history.push(`${s.year}年帝国解体为普通国家`);
    }
    if (nation.isEmpire && !nation.form) {
      nation.form = chooseForm(s, ctx, nation);
    }
    // ---- lifecycle ----
    const age = s.year - nation.foundedYear;
    const prevPower = nation.powerScore ?? 0;
    const power = nationPower(s, ctx, nation).power;
    nation.powerScore = r1(power);
    nation.peakPower = Math.max(nation.peakPower ?? 0, power);
    const trend = power - prevPower;
    nation.lifecycle =
      nation.stability < 26 || nation.crisisYears > 3 ? "collapsing"
      : age < 12 ? "founding"
      : nation.declineYears > 2 && trend > 1.2 ? "reforming"
      : power >= (nation.peakPower ?? power) * 0.94 && nation.stability > 58
        ? (age > 60 ? "peak" : "prosperous")
      : trend > 1.4 ? "growing"
      : trend < -1.6 || nation.declineYears > 3 ? "declining"
      : "stagnant";
    // ---- province secession ----
    for (const province of provinces) {
      if (province.kind === "core" || !nation.alive) continue;
      const secessionPressure =
        province.unrest * 0.55 + (100 - province.loyalty) * 0.4 +
        province.govAmbition * 0.34 + province.governDifficulty * 0.22 +
        (nation.stability < 38 ? 16 : 0) +
        (nation.treasury < -nation.pop * 0.4 ? 12 : 0) -
        province.autonomy * 0.16;
      if (secessionPressure < 96 || !r.chance(0.34)) continue;
      const leaving = province.tribeIds
        .map((id) => ctx.tribeById(s, id))
        .filter((t): t is Tribe => !!t && t.alive);
      if (!leaving.length || leaving.length >= nation.tribeIds.length) continue;
      const governor = s.residents.find((p) => p.id === province.governorId);
      for (const t of leaving) ctx.detachTribeFromState(s, t, "行省独立");
      province.dissolvedYear = s.year;
      province.history.push(`${s.year}年独立建国`);
      const successor = ctx.foundNation(s, r, leaving, {
        successorOf: nation.id,
      });
      if (governor) {
        governor.fame = clamp((governor.fame ?? 0) + 12, 0, 100);
        ctx.addDeed(governor,
          `${s.year}年率${province.name}脱离${nation.name}独立`);
        ctx.promoteFigure(s, governor, "君主",
          successor ? `${successor.name}开国者` : "独立运动领袖",
          successor?.name);
      }
      const rel = successor
        ? ctx.stateRelBetween(s, nation.id, successor.id) : null;
      if (rel) {
        rel.score = clamp(rel.score - 34, -100, 100);
        rel.grievance = clamp(rel.grievance + 30, 0, 100);
      }
      nation.stability = clamp(nation.stability - 9, 0, 100);
      nation.legitimacy = clamp(nation.legitimacy - 7, 0, 100);
      ctx.addEvent(s, "国家", `${province.name}脱离${nation.name}独立`,
        `政令难达、税赋沉重、长官${province.governorName}的野心与地方认同共同发酵：${province.name}（约${Math.round(province.pop).toLocaleString()}人）宣布脱离${nation.name}` +
        `${successor ? `，建立${successor.name}，继承了母国的律法、文字与部分制度` : "，重归部落自治"}。${nation.name}的地图上少了一块颜色。`,
        nation.civId, { nationId: successor?.id ?? nation.id,
          entityKind: "province", entityId: province.id });
      ctx.addChronicle(s, "国家",
        `${province.name}独立${successor ? `，${successor.name}建国` : ""}`);
      break; // one secession per nation per year keeps cascades readable
    }
  }
  // prune dissolved provinces into the archive (bounded state)
  const dissolved = s.provinces.filter((p) => p.dissolvedYear != null);
  if (s.provinces.length > MAX_PROVINCES && dissolved.length) {
    const keep = new Set(
      dissolved.slice(-40).map((p) => p.id));
    s.provinces = s.provinces.filter((p) =>
      p.dissolvedYear == null || keep.has(p.id));
  }
  updateWorldOrder(s, ctx);
}

/** Composite national power: not just population. */
export function nationPower(s: WorldState, ctx: EmpireCtx, nation: Nation): PowerEntry {
  const tribes = nationTribes(s, nation, ctx);
  const armies = (s.armies ?? []).filter((a) => a.nationId === nation.id);
  const armySize = armies.reduce((a, u) => a + u.size, 0);
  const armyQuality = armies.length
    ? armies.reduce((a, u) => a + (u.training + u.morale + u.equipment) / 3, 0) /
      armies.length
    : 24;
  const ships = (s.ships ?? []).filter((sh) =>
    sh.nationId === nation.id && sh.phase !== "building" && sh.phase !== "wrecked");
  const companies = (s.companies ?? []).filter((c) =>
    c.nationId === nation.id && c.alive);
  const econ = clamp(
    Math.log10(Math.max(nation.pop, 10)) * 13 +
    tribes.reduce((a, t) => a + (t.market ?? 0), 0) /
      Math.max(tribes.length, 1) * 0.34 +
    Math.max(0, nation.treasury) / Math.max(nation.pop, 1) * 7 +
    companies.reduce((a, c) => a + Math.max(0, c.assets), 0) / 260 +
    ships.length * 1.1, 0, 100);
  const tech = clamp(Math.max(0, ...tribes.map((t) => {
    const slots = Object.values(t.advTechs ?? {});
    return slots.length
      ? slots.reduce((a, v) => a + v.m, 0) / Math.max(slots.length, 1) * 1.5
      : 0;
  })), 0, 100);
  const military = clamp(
    Math.log10(armySize + 10) * 17 + armyQuality * 0.34 +
    ships.filter((sh) => sh.kind === "warship").length * 2.4, 0, 100);
  const governance = clamp(
    nation.stability * 0.42 + nation.legitimacy * 0.3 +
    nation.satisfaction * 0.28 -
    Math.max(0, (nation.adminCost ?? 0) - nation.pop * 0.05) * 0.04, 0, 100);
  const civ = s.civs.find((c) => c.id === nation.civId);
  const influence = clamp(
    Math.min(30, Math.log10((civ?.culture ?? 10) + 2) * 10) +
    companies.length * 3.4 + ships.length * 1.6 +
    (s.stateRelations ?? []).filter((rel) =>
      (rel.a === nation.id || rel.b === nation.id) &&
      (rel.alliance || rel.tradePact)).length * 4 +
    ((s.provinces ?? []).filter((p) => p.nationId === nation.id &&
      p.kind === "overseas" && p.dissolvedYear == null).length) * 5, 0, 100);
  const power = econ * 0.24 + military * 0.2 + tech * 0.18 +
    governance * 0.16 +
    clamp(12 + Math.log10(Math.max(nation.pop, 10) / 120) * 46, 0, 100) * 0.12 +
    clamp(nation.landCells / 4.6, 0, 100) * 0.1;
  return {
    nationId: nation.id, name: nation.name,
    power: r1(power), influence: r1(influence),
    econ: r1(econ), tech: r1(tech), military: r1(military),
    governance: r1(governance), tags: [],
  };
}

/** Dynamic world order: hegemons, regional powers, centres of culture /
 *  commerce / technology / sea power. Recomputed yearly, stored small. */
export function updateWorldOrder(s: WorldState, ctx: EmpireCtx) {
  const nations = (s.states ?? []).filter((n) => n.alive);
  const entries = nations.map((n) => nationPower(s, ctx, n))
    .sort((a, b) => b.power - a.power);
  const top = entries[0];
  const second = entries[1];
  for (const entry of entries) {
    const nation = nations.find((n) => n.id === entry.nationId) as Nation;
    nation.powerScore = entry.power;
    nation.influence = entry.influence;
    const tags: string[] = [];
    if (top && entry.nationId === top.nationId && entries.length > 1 &&
        entry.power > (second?.power ?? 0) * 1.32 && entry.power > 46) {
      tags.push("世界霸权");
    } else if (entry.power >= 42) tags.push("地区强国");
    if (entry.influence >= 46) tags.push("文化中心");
    if (entry.econ >= 52) tags.push("商业中心");
    if (entry.tech >= 54) tags.push("科技中心");
    const warships = (s.ships ?? []).filter((sh) =>
      sh.nationId === entry.nationId && sh.kind === "warship" &&
      sh.phase !== "wrecked").length;
    const overseas = (s.provinces ?? []).filter((p) =>
      p.nationId === entry.nationId && p.kind === "overseas" &&
      p.dissolvedYear == null).length;
    if (warships >= 2 || overseas >= 2) tags.push("海洋强国");
    entry.tags = tags;
    nation.powerTags = tags;
  }
  s.worldOrder = { year: s.year, entries: entries.slice(0, 24) };
}

/** When an empire/nation dies, its provinces may continue as successor
 *  states inheriting culture, institutions and part of the treasury.
 *  Called from sim glue before dissolveState wipes membership. */
export function spawnSuccessors(
  s: WorldState, r: RngLike, ctx: EmpireCtx, nation: Nation,
): Nation[] {
  const provinces = (s.provinces ?? []).filter((p) =>
    p.nationId === nation.id && p.dissolvedYear == null &&
    p.kind !== "core");
  const successors: Nation[] = [];
  for (const province of provinces) {
    if (province.pop < 260 || !r.chance(0.62)) continue;
    const tribes = province.tribeIds
      .map((id) => ctx.tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive);
    if (!tribes.length) continue;
    for (const t of tribes) ctx.detachTribeFromState(s, t, "帝国灭亡后继承");
    province.dissolvedYear = s.year;
    const successor = ctx.foundNation(s, r, tribes, {
      successorOf: nation.id,
    });
    if (successor) {
      // inherit a share of institutions and treasury
      successor.laws = nation.laws.map((l) => ({ ...l }));
      successor.currencyKind = nation.currencyKind;
      successor.currencyName = nation.currencyName;
      successor.officialReligionId = nation.officialReligionId ?? null;
      successor.officialLanguageId = nation.officialLanguageId ?? null;
      const share = clamp(province.pop / Math.max(nation.pop, 1), 0.05, 0.5);
      const inherited = Math.max(0, nation.treasury) * share * 0.7;
      successor.treasury += inherited;
      nation.treasury -= inherited;
      successor.history.push(
        `${s.year}年作为${nation.name}的继承国立国，继承其律法与${nation.currencyName || "货币"}`);
      successors.push(successor);
      ctx.addEvent(s, "国家", `${successor.name}作为继承国立国`,
        `${nation.name}崩塌之际，${province.name}的长官${province.governorName}稳住了地方：${successor.name}继承了母国的律法、${nation.currencyName || "货币"}与行政档案，约${Math.round(province.pop).toLocaleString()}人的生活得以延续。帝国死了，它的制度活了下来。`,
        successor.civId, { nationId: successor.id, entityKind: "nation",
          entityId: successor.id });
    }
  }
  return successors;
}

export { cellOf, cellX, cellY, isCoastalCell };

// ---------------- discovery timeline & first contact ----------------
export interface GeoDiscovery {
  id: number;
  year: number;
  civId: number;
  kind: string; // 新大陆/新岛屿/首次接触/首次远洋/海外聚落/海外独立/探险归来
  title: string;
  body: string;
  x: number; y: number;
}

export const MAX_GEO_TIMELINE = 220;

export function pushGeoDiscovery(
  s: WorldState,
  entry: { civId: number; kind: string; title: string; body: string;
    x: number; y: number },
) {
  if (!Array.isArray(s.geoTimeline)) s.geoTimeline = [];
  s.geoTimeline.push({ id: s.nextId++, year: s.year, ...entry });
  if (s.geoTimeline.length > MAX_GEO_TIMELINE) {
    s.geoTimeline.splice(0, s.geoTimeline.length - MAX_GEO_TIMELINE);
  }
}

/** Register first contact between two civilizations (once per pair).
 *  Contact is what unlocks diplomacy/trade knowledge between peoples
 *  who previously did not know each other existed. */
export function noteContact(
  s: WorldState, ctx: EmpireCtx, civAId: number, civBId: number,
  x: number, y: number, via: string,
) {
  if (civAId === civBId) return;
  const a = s.civs.find((c) => c.id === civAId);
  const b = s.civs.find((c) => c.id === civBId);
  if (!a?.alive || !b?.alive) return;
  if (!Array.isArray(a.contactCivs)) a.contactCivs = [];
  if (!Array.isArray(b.contactCivs)) b.contactCivs = [];
  if (a.contactCivs.includes(civBId)) return;
  a.contactCivs.push(civBId);
  b.contactCivs.push(civAId);
  // each side learns where the other's homeland roughly is
  ctx.addEvent(s, "外交", `${a.name}与${b.name}首次接触`,
    `通过${via}，${a.name}与${b.name}第一次确认了彼此的存在。陌生的语言、图腾与货物在篝火旁交换——从今天起，两个文明的历史开始交织，贸易、外交、融合或冲突都成为可能。`,
    a.id, { entityKind: "contact", entityId: b.id });
  ctx.addChronicle(s, "外交", `${a.name}与${b.name}首次接触`);
  pushGeoDiscovery(s, {
    civId: a.id, kind: "首次接触",
    title: `${a.name}与${b.name}首次接触`,
    body: `通过${via}相遇`, x, y,
  });
}
