// Civilization observatory + conservation audit (stability layer).
//
// Everything here is computed from the real simulation state, the
// engine statistics counters and the permanent archive aggregates the
// action layer passes in. Nothing is sampled, estimated from thin air
// or hard-coded: rates come from counted births/deaths/migrations,
// trends from recorded yearly snapshots, era gaps from the same gates
// judgeEras() applies.

import {
  ERAS, ERA_SCORE, RESOURCE_LABELS, TECH_DEFS, W, H,
  ensureStats, hasAdv, medievalTechCount, renaissanceTechCount,
  residentPop, totalPop,
  type Civ, type ResourceKind, type Tribe, type WorldState,
} from "./sim";

const STORE_KINDS = Object.keys(RESOURCE_LABELS) as ResourceKind[];
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface AuditIssue {
  level: "ok" | "warn" | "error";
  label: string;
  detail: string;
}

export interface ConservationAudit {
  ok: boolean;
  residentPop: number;
  civPop: number;
  popDiff: number;
  agents: number;
  issues: AuditIssue[];
  caps: { label: string; count: number; cap: number }[];
}

/** Unified conservation / integrity audit over population, resources,
 *  currency and entity references. */
export function auditWorld(s: WorldState): ConservationAudit {
  const issues: AuditIssue[] = [];
  const residents = s.residents ?? [];
  const tribes = s.tribes ?? [];
  const tribeById = new Map(tribes.map((t) => [t.id, t]));
  const civById = new Map((s.civs ?? []).map((c) => [c.id, c]));
  const rPop = residentPop(s);
  const civPop = (s.civs ?? []).filter((c) => c.alive)
    .reduce((a, c) => a + c.pop, 0);
  const popDiff = r2(rPop - civPop);
  const tolerance = Math.max(2, rPop * 0.005);
  issues.push(Math.abs(popDiff) <= tolerance
    ? { level: "ok", label: "人口守恒",
        detail: `居民总人口 ${Math.round(rPop).toLocaleString()} 与文明人口合计 ${Math.round(civPop).toLocaleString()} 一致（差 ${popDiff}）。` }
    : { level: "error", label: "人口守恒",
        detail: `居民总人口 ${Math.round(rPop).toLocaleString()} 与文明人口合计 ${Math.round(civPop).toLocaleString()} 相差 ${popDiff}，存在重复或漏计。` });

  const seen = new Set<number>();
  let dup = 0;
  for (const p of residents) { if (seen.has(p.id)) dup++; seen.add(p.id); }
  issues.push(dup === 0
    ? { level: "ok", label: "居民身份唯一", detail: `${residents.length} 名居民代理无重复 ID。` }
    : { level: "error", label: "居民身份唯一", detail: `发现 ${dup} 个重复居民 ID。` });

  let badAge = 0, badN = 0, orphanTribe = 0, deadTribeMembers = 0, orphanCiv = 0;
  let badService = 0;
  const armyIds = new Set((s.armies ?? []).filter((a) => a.size > 0).map((a) => a.id));
  const shipIds = new Set((s.ships ?? []).filter((sh) => sh.phase !== "wrecked").map((sh) => sh.id));
  const expeditionIds = new Set((s.expeditions ?? [])
    .filter((e) => e.phase === "out" || e.phase === "return").map((e) => e.id));
  for (const p of residents) {
    if (typeof p.ageQ !== "number" || Math.abs(p.age - p.ageQ / 4) > 0.001) badAge++;
    if (!(p.n > 0) || !Number.isFinite(p.n)) badN++;
    if (p.tribeId != null) {
      const t = tribeById.get(p.tribeId);
      if (!t) orphanTribe++;
      else if (!t.alive) deadTribeMembers++;
    }
    const civ = civById.get(p.civId);
    if (!civ || !civ.alive) orphanCiv++;
    if ((p.armyId != null && !armyIds.has(p.armyId)) ||
        (p.shipId != null && !shipIds.has(p.shipId)) ||
        (p.expeditionId != null && !expeditionIds.has(p.expeditionId))) badService++;
  }
  issues.push(badAge === 0
    ? { level: "ok", label: "季龄精确", detail: "全部居民年龄 = 整数季龄 / 4，四季恰好长一岁。" }
    : { level: "warn", label: "季龄精确", detail: `${badAge} 名居民季龄未对齐，将在下次迁移时修正。` });
  if (badN) issues.push({ level: "error", label: "人口数量有效", detail: `${badN} 名居民的人口数量异常。` });
  if (orphanTribe || deadTribeMembers) {
    issues.push({ level: "warn", label: "部落归属",
      detail: `${orphanTribe + deadTribeMembers} 名居民挂在已消亡/不存在的部落下，迁移清理会把他们并入最近的存活部落。` });
  } else {
    issues.push({ level: "ok", label: "部落归属", detail: "没有居民挂在已消亡的部落下继续工作。" });
  }
  if (orphanCiv) {
    issues.push({ level: "warn", label: "文明归属",
      detail: `${orphanCiv} 名居民所属文明已灭亡或不存在。` });
  }
  if (badService) {
    issues.push({ level: "warn", label: "服役归属",
      detail: `${badService} 名居民挂在已解散的军队/船只/探险队下。` });
  }

  let negativeStores = 0;
  for (const t of tribes) {
    for (const k of STORE_KINDS) if (t.store[k] < -0.01) negativeStores++;
  }
  for (const p of residents) {
    for (const k of STORE_KINDS) if ((p.stash?.[k] ?? 0) < -0.01) negativeStores++;
  }
  let nodeOverflow = 0, negativeNodes = 0;
  for (const nd of s.nodes ?? []) {
    if (nd.amount > nd.capacity + 1) nodeOverflow++;
    if (nd.amount < -0.01) negativeNodes++;
  }
  issues.push(negativeStores === 0 && negativeNodes === 0
    ? { level: "ok", label: "物资非负", detail: "部落仓库、居民私产与资源节点均无负数库存。" }
    : { level: "error", label: "物资非负",
        detail: `发现 ${negativeStores} 处负库存、${negativeNodes} 处负资源节点。` });
  if (nodeOverflow) {
    issues.push({ level: "warn", label: "资源节点容量",
      detail: `${nodeOverflow} 个资源节点储量超过容量上限。` });
  }

  const deadNations = (s.states ?? []).filter((n) => !n.alive);
  const deadNationArmies = (s.armies ?? []).filter((a) =>
    a.size > 0 && deadNations.some((n) => n.id === a.nationId)).length;
  const deadNationProvinces = (s.provinces ?? []).filter((p) =>
    p.dissolvedYear == null && deadNations.some((n) => n.id === p.nationId)).length;
  issues.push(deadNationArmies === 0 && deadNationProvinces === 0
    ? { level: "ok", label: "灭亡国家清理", detail: "已灭亡国家不再征税、养兵或持有行省。" }
    : { level: "warn", label: "灭亡国家清理",
        detail: `灭亡国家仍挂着 ${deadNationArmies} 支军队、${deadNationProvinces} 个行省，迁移清理会解散它们。` });

  const deadCaravans = (s.caravans ?? []).filter((c) =>
    !tribeById.get(c.fromTribe)?.alive || !tribeById.get(c.toTribe)?.alive).length;
  if (deadCaravans) {
    issues.push({ level: "warn", label: "商队归属",
      detail: `${deadCaravans} 支商队的一端部落已消亡，货物会退回存活一端。` });
  }

  let coinNegative = 0;
  for (const n of s.states ?? []) if ((n.coinSupply ?? 0) < -0.01) coinNegative++;
  issues.push(coinNegative === 0
    ? { level: "ok", label: "货币守恒", detail: "各国铸币量均非负，借贷与关税走统一账本。" }
    : { level: "error", label: "货币守恒", detail: `${coinNegative} 个国家铸币量为负。` });

  const caps = [
    { label: "居民代理", count: residents.length, cap: 1500 },
    { label: "存活部落", count: tribes.filter((t) => t.alive).length, cap: 72 },
    { label: "存活文明", count: (s.civs ?? []).filter((c) => c.alive).length, cap: 56 },
    { label: "行省", count: (s.provinces ?? []).filter((p) => p.dissolvedYear == null).length, cap: 240 },
    { label: "军队", count: (s.armies ?? []).length, cap: 170 },
    { label: "船只", count: (s.ships ?? []).filter((sh) => sh.phase !== "wrecked").length, cap: 150 },
    { label: "探险队", count: (s.expeditions ?? []).length, cap: 70 },
    { label: "海外聚落", count: (s.overseas ?? []).filter((o) => o.alive).length, cap: 90 },
    { label: "公司", count: (s.companies ?? []).length, cap: 90 },
    { label: "贷款", count: (s.loans ?? []).length, cap: 140 },
    { label: "账本", count: (s.ledger ?? []).length, cap: 260 },
    { label: "道路", count: (s.roads ?? []).length, cap: 1100 },
    { label: "待归档事件", count: (s.pendingArchive ?? []).length, cap: 80000 },
  ];
  return {
    ok: !issues.some((i) => i.level === "error"),
    residentPop: Math.round(rPop), civPop: Math.round(civPop),
    popDiff, agents: residents.length, issues, caps,
  };
}

// ---------- era gaps / stagnation ----------

function tribeHas(tribes: Tribe[], id: string): boolean {
  return tribes.some((t) =>
    TECH_DEFS.some((d) => d.id === id)
      ? (t.techs[id]?.m ?? 0) >= 22
      : hasAdv(t, id));
}

export interface EraGap {
  nextEra: string | null;
  score: number;
  neededScore: number | null;
  missing: string[];
  weakest: { label: string; value: number }[];
  stagnation: string[];
}

/** The real conditions standing between a civilization and the next
 *  era — the same score threshold and gates judgeEras() applies. */
export function eraGapOf(s: WorldState, civ: Civ): EraGap {
  const tribes = (s.tribes ?? []).filter((t) => t.civId === civ.id && t.alive);
  const nation = (s.states ?? []).find((n) => n.alive &&
    tribes.some((t) => n.tribeIds.includes(t.id)));
  const era = civ.eraIdx ?? 0;
  const parts = civ.eraParts ?? { tech: 0, prod: 0, pop: 0, econ: 0, culture: 0, inst: 0 };
  const partLabels: [string, number][] = [
    ["科技", parts.tech], ["生产力", parts.prod], ["人口", parts.pop],
    ["经济", parts.econ], ["文化", parts.culture], ["制度", parts.inst],
  ];
  const weakest = [...partLabels].sort((a, b) => a[1] - b[1])
    .slice(0, 3).map(([label, value]) => ({ label, value: Math.round(value) }));
  const missing: string[] = [];
  const next = era + 1;
  if (next <= 7) {
    const needed = ERA_SCORE[next] as number;
    if ((civ.eraScore ?? 0) < needed) {
      missing.push(`综合分 ${r1(civ.eraScore ?? 0)} / ${needed}（还差 ${r1(needed - (civ.eraScore ?? 0))} 分，最弱项：${weakest.map((w) => `${w.label}${w.value}`).join("、")}）`);
    }
    const has = (id: string, name: string) => {
      if (!tribeHas(tribes, id)) missing.push(`尚未掌握${name}`);
    };
    if (next === 1) has("agriculture", "农业");
    if (next === 2) has("bronze", "冶铜术");
    if (next === 3) has("iron", "冶铁术");
    if (next === 4) {
      has("writing", "文字");
      if (!nation) missing.push("尚未建立国家");
      if (!tribes.some((t) => (t.urban?.tier ?? 0) >= 3 || (t.urban?.buildings.admin ?? 0) >= 1)) {
        missing.push("尚无城市级聚落或官署建筑");
      }
    }
    if (next === 5) {
      if (!nation) missing.push("尚未建立国家");
      const best = Math.max(0, ...tribes.map((t) => medievalTechCount(t)));
      if (best < 5) missing.push(`中世纪科技 ${best} / 5 项`);
      const literacy = tribes.length
        ? tribes.reduce((a, t) => a + (t.edu?.literacy ?? 0), 0) / tribes.length : 0;
      if (!(literacy > 28 || tribes.some((t) =>
        (t.urban?.buildings.academy ?? 0) > 0 || (t.urban?.buildings.library ?? 0) > 0))) {
        missing.push(`识字率 ${Math.round(literacy)}%（需 >28%）且尚无学院/图书馆`);
      }
    }
    if (next === 6) {
      if (!nation) missing.push("尚未建立国家");
      const best = Math.max(0, ...tribes.map((t) => renaissanceTechCount(t)));
      if (best < 5) missing.push(`文艺复兴科技 ${best} / 5 项`);
      const literacy = tribes.length
        ? tribes.reduce((a, t) => a + (t.edu?.literacy ?? 0), 0) / tribes.length : 0;
      if (literacy <= 40) missing.push(`识字率 ${Math.round(literacy)}%（需 >40%）`);
      if (!tribeHas(tribes, "advPrinting") &&
          !tribeHas(tribes, "experimentalScience") &&
          !tribeHas(tribes, "advMath")) {
        missing.push("高级印刷术 / 实验科学 / 高等数学至少掌握一项");
      }
      if (!tribes.some((t) => (t.urban?.buildings.academy ?? 0) > 0 ||
          (t.urban?.buildings.library ?? 0) > 0 ||
          (t.urban?.buildings.institute ?? 0) > 0)) {
        missing.push("尚无学院、图书馆或研究院");
      }
    }
    if (next === 7) {
      if (!nation) missing.push("尚未建立国家");
      has("oceanSail", "远洋帆船");
      has("compass", "指南针");
      const known = (civ.knownCells ?? 0) / (W * H) * 100;
      if (known <= 30) missing.push(`已知世界 ${Math.round(known)}%（需 >30%，靠探险与海图传播）`);
      const overseas = (s.overseas ?? []).some((o) => o.alive && o.motherCivId === civ.id);
      const voyages = (s.ships ?? []).some((sh) => sh.civId === civ.id &&
        (sh.kind === "ocean" || sh.kind === "explorer") && sh.voyages >= 3);
      if (!overseas && !voyages) missing.push("尚无海外聚落，也没有完成 3 次远洋航行的船只");
      if ((civ.contactCivs ?? []).length < 2) {
        missing.push(`已接触文明 ${(civ.contactCivs ?? []).length} / 2 个`);
      }
    }
  }

  // stagnation: real pressures visible in the current state + trend
  const stagnation: string[] = [];
  const st = ensureStats(s);
  const series = st.yearly
    .map((y) => y.civs.find((c) => c[0] === civ.id))
    .filter((c): c is number[] => !!c);
  if (series.length >= 6) {
    const old = series[Math.max(0, series.length - 11)] as number[];
    const now = series[series.length - 1] as number[];
    const years = Math.min(10, series.length - 1);
    if ((now[6] ?? 0) - (old[6] ?? 0) < 0.5 && era < 7) {
      stagnation.push(`近 ${years} 年综合分几乎未涨（${old[6]} → ${now[6]}）`);
    }
    if ((now[1] ?? 0) < (old[1] ?? 0) * 0.92) {
      stagnation.push(`近 ${years} 年人口下降（${old[1]} → ${now[1]}）`);
    }
  }
  const pop = Math.max(civ.pop, 1);
  const foodPer = tribes.reduce((a, t) => a + t.store.food, 0) / pop;
  if (foodPer < 0.7) stagnation.push(`粮食储备仅够约 ${r1(foodPer)} 季（仓库 ${Math.round(foodPer * pop)} 份）`);
  const avgUnrest = tribes.length
    ? tribes.reduce((a, t) => a + (t.unrest ?? 0), 0) / tribes.length : 0;
  if (avgUnrest > 52) stagnation.push(`平均不满度 ${Math.round(avgUnrest)}，内耗拖累发展`);
  if (nation && nation.treasury < 0) {
    stagnation.push(`${nation.name}国库亏空 ${Math.round(nation.treasury)}，财政拖累建设与教育`);
  }
  if (nation && (nation.debt ?? 0) > Math.max(400, nation.treasury * 1.5)) {
    stagnation.push(`${nation.name}债务 ${Math.round(nation.debt ?? 0)} 偏高`);
  }
  const wars = (s.stateWars ?? []).filter((w) => w.phase === "war" &&
    nation && (w.a === nation.id || w.b === nation.id)).length;
  const conflicts = (s.conflicts ?? []).filter((c) => c.phase === "war" &&
    tribes.some((t) => t.id === c.a || t.id === c.b)).length;
  if (wars + conflicts > 0) stagnation.push(`正处于 ${wars + conflicts} 场战争/冲突中`);
  const hazards = (s.hazards ?? []).filter((h) =>
    tribes.some((t) => Math.hypot(t.x - h.x, t.y - h.y) <= h.radius + 3)).length;
  if (hazards > 0) stagnation.push(`领地正受 ${hazards} 处灾害影响`);
  const literacy = tribes.length
    ? tribes.reduce((a, t) => a + (t.edu?.literacy ?? 0), 0) / tribes.length : 0;
  if (era >= 3 && literacy < 22) stagnation.push(`识字率仅 ${Math.round(literacy)}%，知识传播缓慢`);
  if (!nation && era >= 2) stagnation.push("尚未建国，制度与财政能力受限");

  return {
    nextEra: next <= 7 ? (ERAS[next] as string) : null,
    score: r1(civ.eraScore ?? 0),
    neededScore: next <= 7 ? (ERA_SCORE[next] as number) : null,
    missing, weakest, stagnation,
  };
}

// ---------- observatory payload ----------

export interface ObservatoryExtras {
  worldId: number;
  rev: number;
  checksum: string | null;
  checksumOk: boolean | null;
  stateBytes: number;
  archiveTotal: number;
  archiveKinds: { kind: string; count: number }[];
  branchId: string;
  snapshots: { manual: number; auto: number; latestAutoYear: number | null };
  tasks: {
    id: string; kind: string; totalSeasons: number; doneSeasons: number;
    status: string; startedYear: number | null; updatedAt: string;
  }[];
  autoRemainingSeasons: number;
}

export function buildObservatory(s: WorldState, extras: ObservatoryExtras) {
  const st = ensureStats(s);
  const residents = s.residents ?? [];
  const tribes = (s.tribes ?? []).filter((t) => t.alive);
  const aliveCivs = (s.civs ?? []).filter((c) => c.alive);
  const nations = (s.states ?? []).filter((n) => n.alive);
  const pop = totalPop(s);
  const lastYear = [...st.yearly].reverse().find((y) => y.civs.length > 0) ??
    st.yearly[st.yearly.length - 1];
  const yearsObserved = Math.max(0.25,
    (s.seasonCount - st.startedSeasonCount) / 4);
  const rate = (n: number) => pop > 0 ? r1(n / yearsObserved / pop * 1000) : 0;
  const lastRate = (n: number | undefined) =>
    pop > 0 && n != null ? r1(n / pop * 1000) : null;

  const bands: [string, number, number][] = [
    ["0–1岁", 0, 2], ["2–12岁", 2, 13], ["13–17岁", 13, 18],
    ["18–44岁", 18, 45], ["45–57岁", 45, 58], ["58–69岁", 58, 70],
    ["70岁+", 70, 999],
  ];
  const ageStructure = bands.map(([label, lo, hi]) => ({
    label,
    pop: Math.round(residents.filter((p) => p.age >= lo && p.age < hi)
      .reduce((a, p) => a + p.n, 0)),
  }));
  const dependents = residents.filter((p) => p.age < 13 || p.age >= 58)
    .reduce((a, p) => a + p.n, 0);
  const workers = residents.filter((p) => p.age >= 13 && p.age < 58)
    .reduce((a, p) => a + p.n, 0);

  const civRows = aliveCivs.map((civ) => {
    const civTribes = tribes.filter((t) => t.civId === civ.id);
    const nation = nations.find((n) =>
      civTribes.some((t) => n.tribeIds.includes(t.id)));
    const trend = st.yearly
      .map((y) => ({ year: y.year, row: y.civs.find((c) => c[0] === civ.id) }))
      .filter((x) => x.row)
      .slice(-40)
      .map((x) => ({
        year: x.year, pop: x.row?.[1] ?? 0, tech: x.row?.[2] ?? 0,
        wealth: x.row?.[3] ?? 0, military: x.row?.[4] ?? 0,
        culture: x.row?.[5] ?? 0, eraScore: x.row?.[6] ?? 0,
      }));
    return {
      id: civ.id, name: civ.name, color: civ.color, symbol: civ.symbol,
      pop: Math.round(civ.pop), era: ERAS[civ.eraIdx ?? 0] as string,
      eraIdx: civ.eraIdx ?? 0, eraScore: r1(civ.eraScore ?? 0),
      parts: {
        tech: Math.round(civ.eraParts?.tech ?? 0),
        prod: Math.round(civ.eraParts?.prod ?? 0),
        pop: Math.round(civ.eraParts?.pop ?? 0),
        econ: Math.round(civ.eraParts?.econ ?? 0),
        culture: Math.round(civ.eraParts?.culture ?? 0),
        inst: Math.round(civ.eraParts?.inst ?? 0),
      },
      tech: r1(civ.tech), wealth: Math.round(civ.wealth),
      military: Math.round(civ.military), culture: Math.round(civ.culture),
      stability: Math.round(civ.stability),
      tribes: civTribes.length,
      nation: nation?.name ?? null,
      isEmpire: !!nation?.isEmpire,
      knownPct: Math.round((civ.knownCells ?? 0) / (W * H) * 100),
      foodPerPop: civ.pop > 0
        ? r2(civTribes.reduce((a, t) => a + t.store.food, 0) / civ.pop) : 0,
      literacy: civTribes.length
        ? Math.round(civTribes.reduce((a, t) => a + (t.edu?.literacy ?? 0), 0) / civTribes.length)
        : 0,
      gap: eraGapOf(s, civ),
      trend,
    };
  }).sort((a, b) => b.pop - a.pop);

  const resources = STORE_KINDS.map((kind) => {
    const inStores = tribes.reduce((a, t) => a + t.store[kind], 0);
    const inStash = residents.reduce((a, p) => a + (p.stash?.[kind] ?? 0), 0);
    const inReserves = nations.reduce((a, n) => a + (n.reserves?.[kind] ?? 0), 0);
    const inCargo = (s.caravans ?? []).reduce((a, c) => a + (c.cargo?.[kind] ?? 0), 0) +
      (s.ships ?? []).filter((sh) => sh.phase !== "wrecked")
        .reduce((a, sh) => a + (sh.cargo?.[kind] ?? 0), 0);
    const nodeKinds: Record<ResourceKind, string[]> = {
      food: ["food", "game", "fish"], water: ["water"], wood: ["wood"],
      stone: ["stone"], hide: ["game"], ore: ["ore"],
    };
    const nodes = (s.nodes ?? []).filter((nd) =>
      (nodeKinds[kind] as string[]).includes(nd.kind));
    const shortageTribes = tribes.filter((t) => {
      const tPop = residents.filter((p) => p.tribeId === t.id)
        .reduce((a, p) => a + p.n, 0);
      if (tPop <= 0) return false;
      const target = kind === "food" ? 0.9 : kind === "water" ? 0.5 : 0.12;
      return t.store[kind] / tPop < target;
    }).length;
    const prices = tribes.map((t) => t.prices?.[kind] ?? 0).filter((v) => v > 0);
    return {
      kind, label: RESOURCE_LABELS[kind],
      inventory: Math.round(inStores + inStash + inReserves + inCargo),
      inStores: Math.round(inStores), inStash: Math.round(inStash),
      inReserves: Math.round(inReserves), inCargo: Math.round(inCargo),
      produced: Math.round(st.produced[kind]),
      consumed: Math.round(st.consumed[kind]),
      spoiled: Math.round(st.spoiled[kind]),
      nodeStock: Math.round(nodes.reduce((a, nd) => a + nd.amount, 0)),
      nodeCapacity: Math.round(nodes.reduce((a, nd) => a + nd.capacity, 0)),
      knownNodes: nodes.filter((nd) => nd.known).length,
      totalNodes: nodes.length,
      shortageTribes,
      avgPrice: prices.length ? r2(prices.reduce((a, v) => a + v, 0) / prices.length) : null,
    };
  });

  const nationTimeline = [...(s.states ?? [])]
    .sort((a, b) => a.foundedYear - b.foundedYear)
    .slice(-40)
    .map((n) => ({
      id: n.id, name: n.name, alive: n.alive,
      foundedYear: n.foundedYear, diedYear: n.diedYear,
      isEmpire: !!n.isEmpire, lifecycle: n.lifecycle ?? null,
      pop: Math.round(n.pop), power: Math.round(n.powerScore ?? 0),
      treasury: Math.round(n.treasury),
      successorOf: n.successorOf ?? null,
    }));

  const majorKinds = new Set(["时代", "国家", "帝国", "灭亡", "独立", "战争",
    "冲突", "革命", "创世", "发现", "海外", "航海", "经济", "宗教"]);
  const majorEvents = [...(s.events ?? [])]
    .filter((e) => majorKinds.has(e.kind))
    .slice(-30).reverse()
    .map((e) => ({
      id: e.id, year: e.year, season: e.season ?? 0,
      kind: e.kind, title: e.title,
    }));

  return {
    runtime: {
      worldId: extras.worldId, name: s.name, seed: s.seed,
      year: s.year, season: s.season, seasonCount: s.seasonCount,
      pop, agents: residents.length,
      civs: aliveCivs.length, tribes: tribes.length, nations: nations.length,
      empires: nations.filter((n) => n.isEmpire).length,
      offlineEnabled: s.offlineEnabled,
      lastAutoAt: s.lastAutoAt, lastAutoSeasons: s.lastAutoSeasons,
      lastAutoLabel: s.lastAutoLabel,
      autoRemainingSeasons: extras.autoRemainingSeasons,
      advanceJob: s.advanceJob ? {
        id: s.advanceJob.id, totalSeasons: s.advanceJob.totalSeasons,
        doneSeasons: s.advanceJob.doneSeasons, status: s.advanceJob.status,
        startedYear: s.advanceJob.startedYear,
      } : null,
      lastSeasonMs: st.lastSeasonMs, avgSeasonMs: st.avgSeasonMs,
      lastAdvanceSeasons: st.lastAdvanceSeasons,
      lastAdvanceMs: st.lastAdvanceMs,
      statsSinceYear: st.startedYear,
      rev: extras.rev, stateBytes: extras.stateBytes,
      checksum: extras.checksum, checksumOk: extras.checksumOk,
      branchId: extras.branchId,
    },
    demography: {
      pop, agents: residents.length,
      birthsTotal: Math.round(st.births), deathsTotal: Math.round(st.deaths),
      migrantsTotal: Math.round(st.migrants),
      warDeathsTotal: Math.round(st.warDeaths),
      recruitedTotal: Math.round(st.recruited),
      colonistsTotal: Math.round(st.colonists),
      godAddedTotal: Math.round(st.godAdded),
      birthRate: rate(st.births), deathRate: rate(st.deaths),
      migrationRate: rate(st.migrants),
      lastYear: lastYear ? {
        year: lastYear.year, pop: lastYear.pop,
        births: lastYear.births, deaths: lastYear.deaths,
        migrants: lastYear.migrants, warDeaths: lastYear.warDeaths,
        birthRate: lastRate(lastYear.births),
        deathRate: lastRate(lastYear.deaths),
        migrationRate: lastRate(lastYear.migrants),
      } : null,
      ageStructure,
      avgAge: residents.length
        ? r1(residents.reduce((a, p) => a + p.age * p.n, 0) / Math.max(residentPop(s), 1))
        : 0,
      dependencyRatio: workers > 0 ? r2(dependents / workers) : 0,
      femaleShare: residentPop(s) > 0
        ? Math.round(residents.filter((p) => p.sex === "女")
          .reduce((a, p) => a + p.n, 0) / residentPop(s) * 100)
        : 0,
      sick: Math.round(residents.filter((p) => p.sick > 0)
        .reduce((a, p) => a + p.n, 0)),
      serving: {
        army: Math.round(residents.filter((p) => p.armyId)
          .reduce((a, p) => a + p.n, 0)),
        ship: Math.round(residents.filter((p) => p.shipId)
          .reduce((a, p) => a + p.n, 0)),
        expedition: Math.round(residents.filter((p) => p.expeditionId)
          .reduce((a, p) => a + p.n, 0)),
        wanderers: Math.round(residents.filter((p) => p.tribeId == null)
          .reduce((a, p) => a + p.n, 0)),
      },
      yearly: st.yearly.slice(-60).map((y) => ({
        year: y.year, pop: y.pop, births: y.births, deaths: y.deaths,
        migrants: y.migrants,
      })),
    },
    civs: civRows,
    resources,
    nationTimeline,
    majorEvents,
    archive: {
      total: extras.archiveTotal, kinds: extras.archiveKinds,
      branchId: extras.branchId,
    },
    snapshots: extras.snapshots,
    tasks: extras.tasks,
    audit: auditWorld(s),
  };
}

export type ObservatoryData = ReturnType<typeof buildObservatory>;
