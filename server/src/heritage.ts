// Wonders, heritage ruins and archaeology.
//
// Wonders are planned by real rulers/leaders when economy, technology,
// faith and ambition align; they pass through planning, material
// gathering/transport (deducted from real stores, hauled at a rate set
// by roads, wheels, ports and builders), construction (builder labour),
// maintenance, decay, damage, repair and ruin. Finished wonders stand
// on the planet map and move cohesion, education, defence, farming or
// prestige every year.
//
// Ruins come from real history: fallen nations, dead cities, abandoned
// temples and ruined wonders join the precursor sites. Later residents
// excavate them at real cost, recover artifacts, decipher lost
// languages, restore lost technology and works, adopt traditions, and
// sometimes revive a dead civilization's identity —断代与复兴.

import { pushArchive } from "./archive";
import {
  clamp, distW, dominantReligionId, histPush, languageById,
  religionById, type Artifact, type RngLike, type SimCtx,
  type Wonder, type WonderKind, WONDER_LABELS,
} from "./culture";
import type { Resident, Ruin, Tribe, WorldState } from "./sim";

interface WonderDef {
  cost: Record<string, number>; needed: number;
  prereq: string[]; minPop: number; desc: string;
}
const WONDER_DEFS: Record<WonderKind, WonderDef> = {
  temple: { cost: { stone: 720, wood: 260, food: 300 }, needed: 2400, prereq: ["masonry"], minPop: 520, desc: "通天神庙凝聚信仰，祭祀与历法在此统一" },
  tomb: { cost: { stone: 860, wood: 180, ore: 60 }, needed: 2600, prereq: ["masonry"], minPop: 560, desc: "皇家陵墓彰显王朝威严，祖先崇拜有了圣地" },
  palace: { cost: { stone: 640, wood: 420, hide: 120 }, needed: 2200, prereq: ["masonry"], minPop: 600, desc: "大型宫殿是统治与礼仪的中心" },
  library: { cost: { stone: 420, wood: 520, hide: 240 }, needed: 1900, prereq: ["writing"], minPop: 520, desc: "古代图书馆收藏抄本，学者云集" },
  statue: { cost: { stone: 780, ore: 90, wood: 160 }, needed: 2300, prereq: ["bronze"], minPop: 480, desc: "巨型雕像俯瞰大地，是文明的象征" },
  observatory: { cost: { stone: 560, wood: 240, ore: 40 }, needed: 2000, prereq: ["astronomy"], minPop: 460, desc: "天文观测建筑校准历法与航海" },
  wall: { cost: { stone: 1250, wood: 320, food: 420 }, needed: 3200, prereq: ["masonry"], minPop: 640, desc: "巨型城墙守护城市与商路" },
  monument: { cost: { stone: 520, wood: 140 }, needed: 1500, prereq: ["masonry"], minPop: 420, desc: "纪念碑铭刻开国与胜利的记忆" },
  irrigation: { cost: { stone: 580, wood: 380, food: 260 }, needed: 2400, prereq: ["irrigation"], minPop: 520, desc: "大型水利工程引水灌田，旱涝有备" },
};

function storeValue(tribe: Tribe): number {
  return tribe.store.food * 0.6 + tribe.store.wood * 0.8 +
    tribe.store.stone * 1.1 + tribe.store.hide * 1.7 + tribe.store.ore * 3.4;
}

export function tickHeritageYear(s: WorldState, r: RngLike, ctx: SimCtx) {
  const tribes = ctx.aliveTribes(s);
  planWonders(s, r, ctx, tribes);
  tickWonders(s, r, ctx);
  memorializeFallen(s, r, ctx);
  tickArchaeology(s, r, ctx, tribes);
}

function planWonders(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
) {
  for (const tribe of tribes) {
    const members = ctx.members(s, tribe.id);
    const pop = ctx.popOf(members);
    if (pop < 420) continue;
    const nation = ctx.nationOf(s, tribe);
    const isCapital = nation?.capitalTribeId === tribe.id;
    if (nation && !isCapital && pop < 760) continue;
    if (s.wonders.some((w) => w.tribeId === tribe.id &&
        ["planning", "gathering", "building", "repairing"].includes(w.phase))) continue;
    if (s.wonders.filter((w) => w.civId === tribe.civId &&
        w.phase === "done").length >= 4) continue;
    const wealth = storeValue(tribe) + (nation?.treasury ?? 0);
    if (wealth < pop * 2.6 || tribe.store.food < pop * 1.5) continue;
    const ruler = nation
      ? s.residents.find((p) => p.id === nation.rulerId)
      : members.find((p) => p.id === tribe.leaderId);
    if (!ruler) continue;
    const ambition = (ruler.pers?.ambitious ?? 50) + (ruler.fame ?? 0) * 0.4;
    const domShare = tribe.religionShares?.[dominantReligionId(tribe) ?? -1] ?? 0;
    const academia = tribe.edu?.academia ?? 0;
    const scores: [WonderKind, number][] = [
      ["temple", domShare * 62 + (tribe.culture?.cohesion ?? 50) * 0.3],
      ["tomb", nation?.polity === "monarchy" ? 44 + ambition * 0.35 : 8],
      ["palace", nation ? 40 + ambition * 0.4 : 6],
      ["library", academia * 0.95 + (tribe.edu?.literacy ?? 0) * 0.4],
      ["statue", ambition * 0.55 + (ruler.fame ?? 0) * 0.3],
      ["observatory", academia * 0.7 + (ctx.hasAdv(tribe, "astronomy") ? 26 : 0)],
      ["wall", (tribe.warExhaustion ?? 0) * 1.1 + (isCapital ? 26 : 10)],
      ["monument", nation ? 34 + (s.year - nation.foundedYear > 40 ? 18 : 0) : 16],
      ["irrigation", tribe.buildings.farms > 4 ? 42 + pop / 26 : 8],
    ];
    const viable = scores
      .filter(([kind, score]) => score > 52 &&
        pop >= WONDER_DEFS[kind].minPop &&
        WONDER_DEFS[kind].prereq.every((pre) => ctx.hasAdv(tribe, pre, 20)) &&
        !s.wonders.some((w) => w.tribeId === tribe.id && w.kind === kind &&
          w.phase !== "ruined"))
      .sort((a, b) => b[1] - a[1]);
    const pick = viable[0];
    if (!pick || !r.chance(0.16)) continue;
    const kind = pick[0];
    const def = WONDER_DEFS[kind];
    const religion = religionById(s, dominantReligionId(tribe));
    const name = kind === "temple" && religion
      ? `${tribe.cityName}${religion.name}大神庙`
      : kind === "tomb" ? `${ruler.house}氏皇陵`
      : kind === "palace" ? `${nation?.name ?? tribe.name}大宫殿`
      : kind === "library" ? `${tribe.cityName}大图书馆`
      : kind === "statue" ? `${tribe.cityName}巨像`
      : kind === "observatory" ? `${tribe.cityName}观星台`
      : kind === "wall" ? `${tribe.cityName}长城`
      : kind === "irrigation" ? `${tribe.cityName}大渠`
      : `${tribe.cityName}纪念碑`;
    const civ = s.civs.find((c) => c.id === tribe.civId);
    const wonder: Wonder = {
      id: s.nextId++, kind, name,
      x: clamp(tribe.x + ((wonderOffset(s.nextId) % 3) - 1), 1, 74),
      y: clamp(tribe.y + ((wonderOffset(s.nextId + 7) % 3) - 1), 1, 44),
      tribeId: tribe.id, civId: tribe.civId,
      nationId: nation?.id ?? null,
      builderId: ruler.id, builderName: ruler.name,
      era: ctx.eraName(civ?.eraIdx ?? 0),
      startedYear: s.year, completedYear: null,
      phase: "planning", progress: 0, needed: def.needed,
      cost: { ...def.cost }, paid: {},
      condition: 100, culturalValue: 20,
      religionId: kind === "temple" || kind === "tomb"
        ? dominantReligionId(tribe) : null,
      ruinId: null,
      history: [`${s.year}年，${ruler.name}在${tribe.cityName}立项：${def.desc}`],
    };
    s.wonders.push(wonder);
    ruler.notable = true;
    ctx.addDeed(ruler, `${s.year}年主持兴建${name}`);
    ctx.addEvent(s, "奇观", `${name}立项`,
      `${ruler.name}召集建筑师与祭司，规划在${tribe.cityName}兴建${WONDER_LABELS[kind]}「${name}」。需筹集${Object.entries(def.cost).map(([k, v]) => `${v}份${k === "stone" ? "石料" : k === "wood" ? "木材" : k === "food" ? "食物" : k === "hide" ? "兽皮" : "矿石"}`).join("、")}，工程将持续多年，成败系于国力与民心。`,
      tribe.civId, { tribeId: tribe.id, nationId: nation?.id ?? null, residentId: ruler.id, entityKind: "wonder", entityId: wonder.id });
    pushArchive(s, "奇观", `${name}立项`,
      `${s.year}年，${ruler.name}在${tribe.cityName}（坐标${wonder.x},${wonder.y}）立项兴建${WONDER_LABELS[kind]}「${name}」，所属时代${wonder.era}。`,
      { civId: tribe.civId, tribeId: tribe.id, nationId: nation?.id ?? null, residentId: ruler.id, entityKind: "wonder", entityId: wonder.id });
  }
}
function wonderOffset(id: number): number { return (id * 37) % 9; }

function tickWonders(s: WorldState, r: RngLike, ctx: SimCtx) {
  for (const wonder of s.wonders) {
    const tribe = ctx.tribeById(s, wonder.tribeId);
    const nation = wonder.nationId != null
      ? (s.states ?? []).find((n) => n.id === wonder.nationId && n.alive)
      : undefined;
    if (wonder.phase === "planning") {
      wonder.phase = "gathering";
      histPush(wonder.history, `${s.year}年，规划完成，开始筹集运输材料`);
      continue;
    }
    if (wonder.phase === "gathering" || wonder.phase === "repairing") {
      if (!tribe?.alive) { ruinWonder(s, ctx, wonder, "主持的部落消亡，工程烂尾"); continue; }
      const members = ctx.members(s, tribe.id);
      const builders = members.filter((p) => p.job === "builder").length;
      let capacity = 90 + (tribe.urban?.buildings.road ?? 0) * 46 +
        (tribe.urban?.buildings.port ?? 0) * 52 + builders * 9 +
        (ctx.hasAdv(tribe, "wheel") ? 55 : 0) +
        (ctx.hasAdv(tribe, "archEng") ? 40 : 0);
      if (nation && nation.treasury > 40 && nation.currencyKind !== "none") {
        const hire = Math.min(nation.treasury * 0.06, 90);
        nation.treasury -= hire;
        capacity += hire * 1.1;
        const carriers = members.filter((p) => p.age >= 16 && p.age < 55).slice(0, 10);
        for (const c of carriers) {
          c.goods = Math.round(((c.goods ?? 0) +
            hire / Math.max(carriers.length, 1) * 0.5) * 10) / 10;
        }
      }
      const factor = wonder.phase === "repairing" ? 0.34 : 1;
      let remaining = 0;
      for (const [k, v] of Object.entries(wonder.cost)) {
        const owed = v * factor - (wonder.paid[k] ?? 0);
        if (owed <= 0) continue;
        const store = tribe.store as unknown as Record<string, number>;
        const move = Math.min(owed, store[k] ?? 0, capacity);
        store[k] = (store[k] ?? 0) - move;
        wonder.paid[k] = (wonder.paid[k] ?? 0) + move;
        capacity -= move;
        remaining += owed - move;
      }
      if (remaining <= 1) {
        if (wonder.phase === "repairing") {
          wonder.condition = clamp(wonder.condition + 46, 0, 100);
          wonder.phase = "done";
          wonder.paid = {};
          histPush(wonder.history, `${s.year}年，修复完成`);
          ctx.addEvent(s, "奇观", `${wonder.name}修复完成`,
            `工匠们用运来的木石修复了${wonder.name}，它重新矗立在${tribe.cityName}的天际线上。`,
            wonder.civId, { tribeId: tribe.id, entityKind: "wonder", entityId: wonder.id });
        } else {
          wonder.phase = "building";
          histPush(wonder.history, `${s.year}年，材料齐备，正式施工`);
          ctx.addEvent(s, "奇观", `${wonder.name}材料齐备开始施工`,
            `石料、木材与粮草源源不断运抵${tribe.cityName}工地，建筑师带着工匠正式动工。`,
            wonder.civId, { tribeId: tribe.id, entityKind: "wonder", entityId: wonder.id });
        }
      } else if (tribe.store.food < ctx.popOf(members) * 0.55 && r.chance(0.3)) {
        histPush(wonder.history, `${s.year}年，饥荒与材料短缺使工程停滞`);
      }
      continue;
    }
    if (wonder.phase === "building") {
      if (!tribe?.alive) { ruinWonder(s, ctx, wonder, "主持的部落消亡，工程烂尾"); continue; }
      const members = ctx.members(s, tribe.id);
      const builders = members.filter((p) => p.job === "builder")
        .reduce((a, p) => a + p.n, 0);
      const labor = tribe.labor.build ?? builders;
      const pace = Math.max(14, labor * 6.2) *
        (1 + (ctx.hasAdv(tribe, "geometry") ? 0.22 : 0) +
          (ctx.hasAdv(tribe, "archEng") ? 0.34 : 0) +
          (ctx.hasAdv(tribe, "mechEng") ? 0.18 : 0) +
          tribe.tools / 420) *
        (tribe.envFx?.hazard ? 0.5 : 1);
      // workers must eat: construction draws on the food store
      const ration = Math.min(tribe.store.food, 26 + labor * 0.4);
      tribe.store.food -= ration;
      wonder.progress += pace * (ration > 8 ? 1 : 0.35);
      if (wonder.progress >= wonder.needed) {
        wonder.phase = "done";
        wonder.completedYear = s.year;
        wonder.culturalValue = clamp(46 + (s.year - wonder.startedYear) * 0.7 +
          (nation ? 12 : 0), 20, 100);
        histPush(wonder.history,
          `${s.year}年建成，历时${s.year - wonder.startedYear}年`);
        const civ = s.civs.find((c) => c.id === wonder.civId);
        if (civ) civ.culture += 14;
        ctx.addEvent(s, "奇观", `${wonder.name}建成`,
          `历经立项、筹集、运输与施工，${WONDER_LABELS[wonder.kind]}「${wonder.name}」在${tribe.cityName}落成。${wonder.builderName}的名字与这座建筑一起被刻进历史，它将在360°星球上长久矗立。`,
          wonder.civId, { tribeId: tribe.id, nationId: wonder.nationId, entityKind: "wonder", entityId: wonder.id });
        ctx.addChronicle(s, "奇观", `${wonder.name}建成`);
        pushArchive(s, "奇观", `${wonder.name}建成`,
          `${wonder.name}（${WONDER_LABELS[wonder.kind]}，${wonder.builderName}主持，${wonder.startedYear}年立项）于${s.year}年在坐标(${wonder.x},${wonder.y})建成，文化价值${Math.round(wonder.culturalValue)}。`,
          { civId: wonder.civId, tribeId: tribe.id, nationId: wonder.nationId, residentId: wonder.builderId, entityKind: "wonder", entityId: wonder.id });
      }
      continue;
    }
    if (wonder.phase === "done") {
      // maintenance & decay; neglect and disaster wear it down
      const maintained = tribe?.alive &&
        tribe.store.wood > 12 && tribe.store.food > 30;
      if (maintained && tribe) {
        tribe.store.wood -= 4;
        tribe.store.food -= 7;
        wonder.condition = clamp(wonder.condition + 0.7, 0, 100);
      } else {
        wonder.condition = clamp(wonder.condition - 1.5, 0, 100);
      }
      if (tribe?.envFx?.hazard && r.chance(0.24)) {
        wonder.condition = clamp(wonder.condition - r.range(6, 17), 0, 100);
        histPush(wonder.history, `${s.year}年，在${tribe.envFx.hazard}中受损`);
      }
      wonder.culturalValue = clamp(wonder.culturalValue +
        (wonder.condition > 60 ? 0.34 : -0.5), 4, 100);
      applyWonderEffects(s, ctx, wonder, tribe);
      if (wonder.condition < 52 && tribe?.alive &&
          storeValue(tribe) > ctx.popOf(ctx.members(s, tribe.id)) * 1.7 &&
          r.chance(0.3)) {
        wonder.phase = "repairing";
        wonder.paid = {};
        histPush(wonder.history, `${s.year}年，启动修复工程`);
        ctx.addEvent(s, "奇观", `${wonder.name}启动修复`,
          `岁月侵蚀了${wonder.name}（完好度${Math.round(wonder.condition)}%），${tribe.name}筹集木石进行修复。`,
          wonder.civId, { tribeId: tribe.id, entityKind: "wonder", entityId: wonder.id });
      } else if (wonder.condition <= 9) {
        ruinWonder(s, ctx, wonder, "年久失修，主体坍塌");
      }
    }
  }
}

function applyWonderEffects(
  s: WorldState, _ctx: SimCtx, wonder: Wonder, tribe: Tribe | undefined,
) {
  if (!tribe?.alive) return;
  const strength = wonder.condition / 100;
  switch (wonder.kind) {
    case "temple": {
      if (tribe.culture) tribe.culture.cohesion = clamp(
        tribe.culture.cohesion + 0.55 * strength, 5, 100);
      if (wonder.religionId != null) {
        const shares = tribe.religionShares ?? (tribe.religionShares = {});
        shares[wonder.religionId] = clamp(
          (shares[wonder.religionId] ?? 0) + 0.004 * strength, 0, 0.97);
      }
      const civ = s.civs.find((c) => c.id === wonder.civId);
      if (civ) civ.faith = clamp(civ.faith + 0.24 * strength, 0, 100);
      break;
    }
    case "tomb": case "monument":
      if (tribe.culture) tribe.culture.cohesion = clamp(
        tribe.culture.cohesion + 0.42 * strength, 5, 100);
      tribe.morale = clamp(tribe.morale + 0.3 * strength, 0, 100);
      break;
    case "palace": {
      const nation = (s.states ?? []).find((n) => n.id === wonder.nationId && n.alive);
      if (nation) {
        nation.legitimacy = clamp(nation.legitimacy + 0.5 * strength, 0, 100);
        nation.satisfaction = clamp(nation.satisfaction + 0.22 * strength, 0, 100);
      }
      break;
    }
    case "library":
      if (tribe.edu) {
        tribe.edu.literacy = clamp(tribe.edu.literacy + 0.5 * strength, 0, 100);
        tribe.edu.academia = clamp(tribe.edu.academia + 0.65 * strength, 0, 100);
      }
      break;
    case "statue": {
      const civ = s.civs.find((c) => c.id === wonder.civId);
      if (civ) civ.culture += 0.5 * strength;
      tribe.market = clamp((tribe.market ?? 0) + 0.14 * strength, 0, 100);
      break;
    }
    case "observatory": {
      if (tribe.edu) tribe.edu.academia = clamp(
        tribe.edu.academia + 0.5 * strength, 0, 100);
      const slot = tribe.advTechs?.astronomy;
      if (slot && slot.m < 60) slot.xp += 90 * strength;
      break;
    }
    case "wall":
      tribe.defenseBonus = clamp((tribe.defenseBonus ?? 0) * 0.6 +
        14 * strength, 0, 22);
      tribe.warExhaustion = clamp((tribe.warExhaustion ?? 0) - 0.5 * strength, 0, 100);
      break;
    case "irrigation":
      tribe.irrigationBonus = clamp((tribe.irrigationBonus ?? 0) * 0.6 +
        0.16 * strength, 0, 0.3);
      break;
  }
}

function ruinWonder(
  s: WorldState, ctx: SimCtx, wonder: Wonder, why: string,
) {
  if (wonder.phase === "ruined") return;
  wonder.phase = "ruined";
  wonder.condition = clamp(wonder.condition * 0.55, 4, 58);
  histPush(wonder.history, `${s.year}年损毁：${why}`);
  ctx.addEvent(s, "奇观", `${wonder.name}成为遗迹`,
    `${why}。${WONDER_LABELS[wonder.kind]}「${wonder.name}」的残垣留在大地上，后世的考古者或许能从中读出${wonder.builderName}时代的故事。`,
    wonder.civId, { tribeId: wonder.tribeId, entityKind: "wonder", entityId: wonder.id });
  pushArchive(s, "奇观", `${wonder.name}损毁`,
    `${wonder.name}（${wonder.startedYear}年立项${wonder.completedYear ? `，${wonder.completedYear}年建成` : "，未建成"}）于${s.year}年成为遗迹：${why}。`,
    { civId: wonder.civId, tribeId: wonder.tribeId, entityKind: "wonder", entityId: wonder.id,
      payload: JSON.stringify(wonder) });
  if (wonder.ruinId == null) {
    const ruin = makeRuin(s, ctx, {
      x: wonder.x, y: wonder.y, name: `${wonder.name}遗址`,
      kind: WONDER_LABELS[wonder.kind], heritageKind: WONDER_LABELS[wonder.kind],
      originCivId: wonder.civId, foundedYear: wonder.startedYear,
      condition: wonder.condition,
    });
    wonder.ruinId = ruin.id;
  }
}

// ---------------- heritage ruins from real history ----------------
const ARTIFACT_MATERIALS = ["石器", "陶器", "骨器", "青铜器", "铁器", "玉器", "金银器", "铭文石板", "竹简残卷", "壁画残片"];

export function makeRuin(
  s: WorldState, ctx: SimCtx,
  opts: {
    x: number; y: number; name: string; kind: string; heritageKind: string;
    originCivId: number | null; foundedYear: number; condition?: number;
  },
): Ruin {
  const civ = opts.originCivId != null
    ? s.civs.find((c) => c.id === opts.originCivId) : undefined;
  const eraIdx = civ?.eraIdx ?? 2;
  const artifacts: Artifact[] = [];
  const count = 2 + Math.min(5, eraIdx + 1);
  for (let i = 0; i < count; i++) {
    const material = ARTIFACT_MATERIALS[
      Math.min(ARTIFACT_MATERIALS.length - 1,
        Math.max(0, eraIdx * 2 + ((s.nextId + i * 3) % 3) - 1))] as string;
    artifacts.push({
      id: s.nextId++,
      name: `${civ?.name ?? "远古"}${material}`,
      material,
      year: opts.foundedYear + ((s.nextId * 13) % Math.max(8, s.year - opts.foundedYear)),
      civId: opts.originCivId,
      condition: clamp(38 + ((s.nextId * 29) % 52), 8, 96),
      foundById: null, foundByName: null, foundYear: null,
    });
  }
  // knowledge sleeping in the ruin: a technique the origin civ had mastered
  let knowledgeTechId: string | null = null;
  if (civ) {
    const known = ctx.advDefs.filter((d) => civ.inventions.includes(d.name));
    knowledgeTechId = known[known.length - 1]?.id ?? null;
  }
  const originLang = opts.originCivId != null
    ? (s.languages ?? []).find((l) => l.civId === opts.originCivId)
    : undefined;
  const ruin: Ruin = {
    id: s.nextId++, x: opts.x, y: opts.y, name: opts.name, kind: opts.kind,
    discovered: false, discoveredYear: null,
    originCivId: opts.originCivId,
    originName: civ?.name ?? "无名远古文明",
    foundedYear: opts.foundedYear,
    condition: opts.condition ?? 72,
    artifacts, excavation: 0,
    excavatedByTribeId: null, reusedByTribeId: null,
    knowledgeTechId,
    knowledgeLanguageId: originLang?.id ?? null,
    heritageKind: opts.heritageKind,
  };
  s.ruins.push(ruin);
  pushArchive(s, "遗迹", `${ruin.name}形成`,
    `${s.year}年，${ruin.name}（${opts.heritageKind}，源于${ruin.originName}，始建于${opts.foundedYear}年）成为遗迹，埋藏着${artifacts.length}件文物。`,
    { civId: opts.originCivId, entityKind: "ruin", entityId: ruin.id });
  return ruin;
}

function memorializeFallen(s: WorldState, r: RngLike, ctx: SimCtx) {
  // fallen nations leave their capital / temples / palaces behind
  for (const n of (s.states ?? []).filter((x) => !x.alive)) {
    if (n.heritageDone) continue;
    n.heritageDone = true;
    const cap = ctx.tribeById(s, n.capitalTribeId);
    const x = cap?.x ?? s.civs.find((c) => c.id === n.civId)?.x ?? 38;
    const y = cap?.y ?? s.civs.find((c) => c.id === n.civId)?.y ?? 23;
    makeRuin(s, ctx, {
      x, y, name: `${n.capitalName}古城遗址`, kind: "古城遗迹",
      heritageKind: "古城", originCivId: n.civId, foundedYear: n.foundedYear,
    });
    ctx.addEvent(s, "遗迹", `${n.name}的都城成为遗迹`,
      `${n.name}灭亡后，${n.capitalName}的宫殿、神庙与城墙在风雨中剥落。律法石碑与王朝档案埋入尘土，等待后世发掘——文明断代了，遗产还在。`,
      n.civId, { nationId: n.id });
    void r;
  }
  // dead tribes with real cities leave settlements behind
  for (const tribe of (s.tribes ?? []).filter((t) => !t.alive)) {
    if (tribe.heritageDone) continue;
    const tier = tribe.urban?.tier ?? 0;
    const notable = tier >= 2 || (tribe.urban?.buildings.temple ?? 0) > 0 ||
      (tribe.urban?.buildings.admin ?? 0) > 0;
    if (!notable) { tribe.heritageDone = true; continue; }
    tribe.heritageDone = true;
    makeRuin(s, ctx, {
      x: tribe.x, y: tribe.y, name: `${tribe.cityName}遗址`,
      kind: (tribe.urban?.buildings.temple ?? 0) > 0 ? "神庙遗迹" : "聚落遗迹",
      heritageKind: (tribe.urban?.buildings.temple ?? 0) > 0 ? "神庙" : "古城",
      originCivId: tribe.civId, foundedYear: tribe.foundedYear,
    });
  }
  // extinct civilizations: the capital itself becomes a heritage site
  for (const civ of s.civs.filter((c) => !c.alive)) {
    if (civ.heritageDone) continue;
    civ.heritageDone = true;
    if ((s.ruins ?? []).some((x) => x.originCivId === civ.id)) continue;
    makeRuin(s, ctx, {
      x: civ.x, y: civ.y, name: `${civ.cities[0]?.name ?? civ.name}废墟`,
      kind: "文明遗迹", heritageKind: "古城",
      originCivId: civ.id, foundedYear: civ.foundedYear,
    });
  }
  // ruins decay very slowly; reused ones are maintained
  for (const ruin of s.ruins) {
    ruin.condition = clamp((ruin.condition ?? 70) -
      (ruin.reusedByTribeId != null ? 0.04 : 0.16), 3, 100);
  }
  // bounded map record: fully excavated, collapsed precursor sites retire
  // to the archive; heritage ruins of named civilizations are kept.
  if (s.ruins.length > 90) {
    const retire = s.ruins.filter((x) => x.originCivId == null &&
      (x.excavation ?? 0) >= 100 && (x.condition ?? 0) < 18);
    for (const ruin of retire.slice(0, s.ruins.length - 90)) {
      pushArchive(s, "遗迹", `${ruin.name}归档`,
        `${ruin.name}已发掘完毕并坍塌，转入永久档案。`,
        { entityKind: "ruin", entityId: ruin.id, payload: JSON.stringify(ruin) });
    }
    const ids = new Set(retire.slice(0, Math.max(0, s.ruins.length - 90)).map((x) => x.id));
    s.ruins = s.ruins.filter((x) => !ids.has(x.id));
  }
}

// ---------------- archaeology ----------------
function tickArchaeology(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
) {
  for (const ruin of s.ruins) {
    if ((ruin.excavation ?? 0) >= 100) continue;
    // nearest capable tribe: explorers/scholars, surplus, curiosity
    const candidates = tribes
      .map((t) => ({ t, d: distW(t.x, t.y, ruin.x, ruin.y) }))
      .filter(({ d }) => d < 15)
      .sort((a, b) => a.d - b.d);
    const host = candidates[0]?.t;
    if (!host) continue;
    const members = ctx.members(s, host.id);
    const diggers = members.filter((p) =>
      ["explorer", "scholar", "teacher", "scribe", "philosopher"].includes(p.job) &&
      p.age >= 18 && p.age <= 68);
    if (!diggers.length) continue;
    const academia = host.edu?.academia ?? 0;
    const interest = ruin.discovered ? 0.5 : 0.16;
    if (!r.chance(clamp(interest + academia / 260 +
      diggers.length * 0.03, 0, 0.85))) continue;
    // excavation costs real supplies
    const costFood = Math.min(host.store.food, 16);
    const costWood = Math.min(host.store.wood, 9);
    if (costFood < 6) continue;
    host.store.food -= costFood;
    host.store.wood -= costWood;
    const leader = [...diggers].sort((a, b) =>
      ((b.pers?.curious ?? 50) + (b.literacy ?? 0)) -
      ((a.pers?.curious ?? 50) + (a.literacy ?? 0)))[0] as Resident;
    if (!ruin.discovered) {
      ruin.discovered = true;
      ruin.discoveredYear = s.year;
      ruin.excavatedByTribeId = host.id;
      if (!s.discoveries.some((d) => d.includes(ruin.name))) {
        s.discoveries.push(`${ruin.name}（${s.year}年 · ${host.name}）`);
      }
      ctx.addEvent(s, "遗迹", `${host.name}发现${ruin.name}`,
        `${leader.name}带领探索者在${ruin.heritageKind ?? ruin.kind}的残垣间扎营发掘。${ruin.originName}的痕迹重见天日——断代的文明开始向后世说话。`,
        host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
    }
    ruin.excavation = clamp((ruin.excavation ?? 0) +
      7 + academia * 0.16 + diggers.length * 1.6, 0, 100);
    leader.fame = clamp((leader.fame ?? 0) + 2.2, 0, 100);
    leader.notable = true;
    // artifact finds
    const buried = (ruin.artifacts ?? []).filter((a) => a.foundYear == null);
    if (buried.length && r.chance(0.62)) {
      const artifact = buried[0] as Artifact;
      artifact.foundYear = s.year;
      artifact.foundById = leader.id;
      artifact.foundByName = leader.name;
      const civ = s.civs.find((c) => c.id === host.civId);
      if (civ) civ.culture += 2.4;
      ctx.addEvent(s, "遗迹", `${host.name}在${ruin.name}出土${artifact.name}`,
        `${leader.name}的队伍掘出${artifact.year}年前后的${artifact.material}「${artifact.name}」（保存度${Math.round(artifact.condition)}%），鉴定为${ruin.originName}遗物。文物被送往${host.cityName}收藏研究。`,
        host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
      pushArchive(s, "遗迹", `${artifact.name}出土`,
        `${s.year}年，${leader.name}在${ruin.name}发掘出${artifact.material}「${artifact.name}」（${artifact.year}年，${ruin.originName}）。`,
        { civId: host.civId, tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
    }
    // deep excavation recovers knowledge, language, works, traditions
    if ((ruin.excavation ?? 0) >= 55 && !ruin.knowledgeRecovered) {
      ruin.knowledgeRecovered = true;
      recoverHeritage(s, r, ctx, host, ruin, leader);
    }
    // reuse: a nearby tribe adopts and maintains the site
    if (ruin.reusedByTribeId == null && candidates[0] && candidates[0].d < 4.5 &&
        r.chance(0.2)) {
      ruin.reusedByTribeId = host.id;
      if (host.culture) host.culture.cohesion = clamp(host.culture.cohesion + 2.4, 5, 100);
      ctx.addEvent(s, "遗迹", `${host.name}重新利用${ruin.name}`,
        `${host.name}修缮了${ruin.name}的残垣，将其用作祭坛与集会地。古代遗产在新文明手中获得第二次生命。`,
        host.civId, { tribeId: host.id, entityKind: "ruin", entityId: ruin.id });
    }
  }
}

function recoverHeritage(
  s: WorldState, r: RngLike, ctx: SimCtx, host: Tribe, ruin: Ruin,
  leader: Resident,
) {
  const originCiv = ruin.originCivId != null
    ? s.civs.find((c) => c.id === ruin.originCivId) : undefined;
  // decipher a lost/ancient language
  const lang = languageById(s, ruin.knowledgeLanguageId);
  if (lang && (lang.status === "ancient" || lang.status === "lost") &&
      (host.edu?.literacy ?? 0) > 12) {
    lang.status = "deciphered";
    lang.decipheredYear = s.year;
    lang.decipheredByTribeId = host.id;
    leader.fame = clamp((leader.fame ?? 0) + 13, 0, 100);
    ctx.addDeed(leader, `${s.year}年破译${lang.name}`);
    ctx.addEvent(s, "语言", `${host.name}破译了${lang.name}`,
      `${leader.name}对照铭文、文物与邻族歌谣，终于读懂${lang.name}。${ruin.originName}的律法、史诗与账目第一次向后世敞开。`,
      host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "language", entityId: lang.id });
    pushArchive(s, "语言", `${lang.name}被破译`,
      `${s.year}年，${leader.name}（${host.name}）在${ruin.name}破译${lang.name}。`,
      { civId: host.civId, tribeId: host.id, residentId: leader.id, entityKind: "language", entityId: lang.id });
  }
  // restore a lost technique from records and artifacts
  if (ruin.knowledgeTechId) {
    const slot = host.advTechs?.[ruin.knowledgeTechId];
    const def = ctx.advDefs.find((d) => d.id === ruin.knowledgeTechId);
    if (slot && def && slot.m < 22) {
      slot.xp += def.threshold * 0.72;
      if (slot.xp >= def.threshold * 0.9) slot.m = Math.max(slot.m, 24);
      ctx.addEvent(s, "遗迹", `${host.name}从${ruin.name}恢复${def.name}知识`,
        `铭文与器物拼凑出失传的${def.name}。${host.name}的匠人按古法复原，断代的技术在后世手中复活。`,
        host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
      pushArchive(s, "科技", `${def.name}经考古恢复`,
        `${s.year}年，${host.name}在${ruin.name}恢复${ruin.originName}的${def.name}知识。`,
        { civId: host.civId, tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
    }
  }
  // rediscover a lost work of the origin civilization
  const lostWork = (s.works ?? []).find((w) => w.status === "lost" &&
    w.civId === ruin.originCivId);
  if (lostWork) {
    lostWork.status = "rediscovered";
    lostWork.condition = clamp(lostWork.condition + 34, 0, 92);
    lostWork.copies += 1;
    if (!lostWork.locationTribeIds.includes(host.id)) {
      lostWork.locationTribeIds.push(host.id);
    }
    histPush(lostWork.history,
      `${s.year}年，在${ruin.name}被${leader.name}重新发现`);
    ctx.addEvent(s, "文化", `${lostWork.title}重见天日`,
      `失传的${lostWork.title}（${lostWork.authorName}，${lostWork.year}年作）在${ruin.name}的密封石室中被发现。作者早已作古，文字却跨越断代活了下来。`,
      host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "work", entityId: lostWork.id });
  }
  // tradition adoption & civilization revival
  if (originCiv && !originCiv.alive && host.culture && r.chance(0.55)) {
    const tradition = `${originCiv.religion}的祭仪`;
    if (!host.adopted?.includes(tradition)) {
      host.adopted = [...(host.adopted ?? []), tradition].slice(-8);
      host.culture.cohesion = clamp(host.culture.cohesion + 3.2, 5, 100);
      host.culture.origin = `${host.culture.origin} 后来继承了${originCiv.name}的部分传统。`;
      ctx.addEvent(s, "文化", `${host.name}继承${originCiv.name}的传统`,
        `考古发现让${host.name}重新认识灭亡于${originCiv.diedYear ?? "?"}年的${originCiv.name}。他们复原其祭仪、借用其词汇、讲述其史诗——一个消亡数百年的文明以这种方式复兴。`,
        host.civId, { tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
      pushArchive(s, "文化", `${originCiv.name}传统复兴`,
        `${s.year}年，${host.name}经${ruin.name}考古继承${originCiv.name}传统，文明断代被重新接续。`,
        { civId: host.civId, tribeId: host.id, residentId: leader.id, entityKind: "ruin", entityId: ruin.id });
    }
  }
  const civ = s.civs.find((c) => c.id === host.civId);
  if (civ) { civ.culture += 5; civ.tech += 2.2; }
}
