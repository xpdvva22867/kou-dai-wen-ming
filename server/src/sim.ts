// 口袋文明 simulation engine — deterministic, seeded, causal.
// All world state lives in one JSON document per world; every event
// mutates real state (population, food, wealth, tech, relations...).
// Newer layers live in dedicated modules and are wired in here:
//   culture.ts  — religions, languages, ideologies
//   academia.ts — education, research, schools of thought, works
//   heritage.ts — wonders, heritage ruins, archaeology
//   archive.ts  — permanent history archive queue (flushed to the DB)
import { pushArchive, type ArchiveEntry, type ArchiveIds } from "./archive";
import {
  allocateExact, agentShares, ageOneSeason, ageQOf, ageYears, ensureAgeQ,
  setMergedAge, validateCreation,
} from "./population";
export { validateCreation } from "./population";
import {
  ensureCultureLayer, godReligionShock, languageDistance, tickCultureYear,
  type Artifact, type EduState, type Idea, type Language, type Religion, type ResearchProject,
  type SimCtx, type ThoughtSchool, type Work, type Wonder,
} from "./culture";
import { tickAcademiaYear } from "./academia";
import { tickHeritageYear } from "./heritage";
import {
  findPath, pathPosition, cellOf, isCoastalCell, landmasses,
} from "./geography";
import {
  tickTransportYear, recordTraffic, roadQualityMap, roadVersion,
  type RoadCell,
} from "./transport";
import {
  tickEmpireYear, spawnSuccessors, updateWorldOrder,
  type EmpireCtx, type EmpireForm, type GeoDiscovery, type Lifecycle,
  type PowerEntry, type Province,
} from "./empire";
import {
  tickMilitaryYear, pruneArmyRolls, type ArmyUnit, type StateWar,
} from "./military";
import {
  tickMaritimeYear, tickMaritimeSeason, type Ship,
} from "./maritime";
import {
  tickKnowledgeYear, tickExpeditionsYear, tickExpeditionsSeason,
  tickOverseasYear, seedKnownWorld, learnFromPath,
  type Expedition, type OverseasSettlement,
} from "./exploration";
import {
  tickCommerceYear, pushLedger, collectTariff,
  type Company, type EconCrisis, type LedgerEntry, type Loan,
} from "./commerce";
export {
  FORM_LABELS, PROVINCE_KIND_LABELS, LIFECYCLE_LABELS,
} from "./empire";
export { ARMY_KIND_LABELS } from "./military";
export { SHIP_KIND_LABELS } from "./maritime";
export { OVERSEAS_KIND_LABELS } from "./exploration";
export { COMPANY_KIND_LABELS } from "./commerce";
export type {
  Province, PowerEntry, GeoDiscovery, EmpireForm, Lifecycle,
} from "./empire";
export type { ArmyUnit, StateWar } from "./military";
export type { Ship } from "./maritime";
export type { Expedition, OverseasSettlement } from "./exploration";
export type { Company, Loan, LedgerEntry, EconCrisis } from "./commerce";
export type { RoadCell } from "./transport";
export {
  RELIGION_KIND_LABELS, LANGUAGE_STATUS_LABELS, SCRIPT_LABELS, IDEA_LABELS,
  WORK_KIND_LABELS, WONDER_LABELS, WONDER_PHASE_LABELS,
  dominantReligionId, religionById, languageById, languageDistance,
} from "./culture";
export type {
  Religion, Language, Idea, ThoughtSchool, ResearchProject, Work, Wonder,
  Artifact, EduState, ReligionKind, LanguageStatus, IdeaKind, WorkKind,
  WonderKind, WonderPhase,
} from "./culture";
export type { ArchiveEntry } from "./archive";

export const W = 76;
export const H = 46;

// Era judgement (state layer): five eras scored jointly from technology,
// productivity, population, economy, culture and institutions — never from
// the calendar or a single metric. Civs advance independently and can
// regress when the score collapses. `civ.tech` remains the underlying
// knowledge stock that feeds the technology component.
export const ERAS = [
  "原始时代", "新石器时代", "青铜时代", "铁器时代", "古典文明时代", "中世纪时代",
  "文艺复兴时代", "大航海时代",
] as const;
// Composite thresholds. Medieval stays 91: long-run diagnosis (multiple
// seeds, 1000+ years) showed healthy worlds clear it once medieval tech,
// literacy and institutions mature; the bottleneck was knowledge spread,
// addressed by printing/education/shipping mechanisms, not by lowering
// the bar. Renaissance/age-of-sail add real-condition gates on top.
export const ERA_SCORE = [0, 32, 52, 68, 82, 91, 96, 99];
export const ERA_TECH = ERA_SCORE;

const INVENTIONS: Record<number, string[]> = {
  0: ["石器打磨", "火的保存", "洞穴壁画", "骨针缝制", "陷阱狩猎"],
  1: ["谷物驯化", "陶器烧制", "编织术", "磨制石斧", "晒盐法"],
  2: ["青铜冶炼", "车轮", "文字雏形", "帆船", "历法"],
  3: ["铁器锻造", "水车", "拱桥", "排水渠", "油灯"],
  4: ["几何学", "图书馆", "剧场", "输水道", "天文台"],
  5: ["纸张", "印刷术", "水力磨坊", "航海图", "城市卫生"],
  6: ["活字印刷", "透视法", "人体解剖图", "精密钟表", "复式账簿"],
  7: ["远洋帆船", "星盘与六分仪", "全球海图", "洋流图", "航海日志"],
};

export type Biome = "deep" | "sea" | "beach" | "grass" | "forest" | "desert" | "hill" | "mountain" | "snow" | "swamp";
const BIOME_CODE: Record<Biome, string> = {
  deep: "D", sea: "S", beach: "B", grass: "G", forest: "F",
  desert: "d", hill: "H", mountain: "M", snow: "N", swamp: "W",
};
export const CODE_BIOME: Record<string, Biome> = Object.fromEntries(
  Object.entries(BIOME_CODE).map(([k, v]) => [v, k as Biome]),
);

export interface City { id: number; name: string; x: number; y: number; pop: number; foundedYear: number; capital: boolean; tier?: number }
export interface Civ {
  id: number; name: string; color: string; symbol: string;
  x: number; y: number; pop: number; food: number; wealth: number;
  tech: number; stability: number; military: number; culture: number;
  faith: number; // belief in the Creator 0..100
  language: string; religion: string; government: string; traits: string[];
  leaderId: number; cities: City[]; inventions: string[];
  alive: boolean; foundedYear: number; diedYear: number | null; peakPop: number;
  territory: number; // radius-ish influence
  special: string | null; // hidden tech branch
  parentId: number | null;
  // era judgement (state layer; migrated for old saves)
  eraIdx: number; eraScore: number;
  eraParts: { tech: number; prod: number; pop: number; econ: number; culture: number; inst: number };
  // culture layer: dominant faith/tongue of the living tribes
  religionId?: number | null; languageId?: number | null;
  heritageDone?: boolean;
  // empire/discovery layer: this civilization's own known world
  // (base64 bitset over the 76x46 grid), landmasses it has confirmed,
  // civilizations it has actually met, geographical knowledge score
  knownMap?: string; knownCells?: number; knownLand?: number[];
  contactCivs?: number[]; geoKnowledge?: number;
  firstOceanYear?: number | null;
}
export interface Person {
  id: number; name: string; civId: number; age: number; role: string;
  traits: string[]; talent: string; goal: string;
  spouse: string | null; children: number; memories: string[]; achievements: string[];
  alive: boolean; bornYear: number; diedYear: number | null; attitude: string;
}
export interface WorldEvent {
  id: number; year: number; kind: string; title: string; body: string; civId: number | null;
  // stability layer: precise position on the timeline, so briefings and
  // history branches can cut at a season / event sequence, not a year
  season?: number; seasonCount?: number;
}
export interface Ruin {
  id: number; x: number; y: number; name: string; kind: string;
  discovered: boolean; discoveredYear: number | null;
  // heritage layer: ruins of real fallen cities/temples/wonders carry
  // their origin, artifacts and sleeping knowledge for archaeology
  originCivId?: number | null; originName?: string; foundedYear?: number;
  condition?: number; heritageKind?: string;
  artifacts?: Artifact[];
  excavation?: number; excavatedByTribeId?: number | null;
  reusedByTribeId?: number | null;
  knowledgeTechId?: string | null; knowledgeLanguageId?: number | null;
  knowledgeRecovered?: boolean;
}

// ---------- primitive resident layer ----------
// Individual residents live in tribes (sub-units of civilizations). Tribe
// stores / population / knowledge aggregate up into the owning Civ, and
// civ-level events (war, disaster, god actions) are applied back down to
// residents, stores and buildings. Resources enter stores only through
// resident labour depleting finite, regenerating natural nodes; primitive
// technologies are discovered only from accumulated practice experience.
export type ResourceKind = "food" | "water" | "wood" | "stone" | "hide" | "ore";
export type Store = Record<ResourceKind, number>;
export type NodeKind = "food" | "game" | "fish" | "water" | "wood" | "stone" | "ore";
export type SkillKind = "gather" | "hunt" | "fish" | "build" | "craft" | "farm" | "social" | "explore";
export type ActionKind =
  | "gather" | "hunt" | "fish" | "water" | "wood" | "stone" | "ore"
  | "build" | "craft" | "farm" | "herd" | "explore" | "teach" | "social"
  | "learn" | "care" | "research" | "rest" | "wander" | "trade"
  | "serve" | "sail";

export const RESOURCE_LABELS: Record<ResourceKind, string> = {
  food: "食物", water: "淡水", wood: "木材", stone: "石料", hide: "兽皮", ore: "矿石",
};
export const NODE_LABELS: Record<NodeKind, string> = {
  food: "野果与根茎", game: "猎场", fish: "渔场", water: "水源",
  wood: "林地", stone: "石场", ore: "矿脉",
};
export const SKILL_LABELS: Record<SkillKind, string> = {
  gather: "采集", hunt: "狩猎", fish: "捕鱼", build: "建造",
  craft: "手艺", farm: "农耕", social: "社交", explore: "探索",
};
export const ACTION_LABELS: Record<ActionKind, string> = {
  gather: "采集食物", hunt: "狩猎", fish: "捕鱼", water: "取水", wood: "伐木",
  stone: "采石", ore: "采矿", build: "建造", craft: "制作工具", farm: "耕作",
  herd: "放牧", explore: "探索", teach: "传授技艺", social: "社交",
  learn: "学习", care: "照料幼儿", research: "钻研", rest: "休养", wander: "迁徙寻找家园",
  trade: "行商远行", serve: "军中服役", sail: "随船航行",
};

export interface TechDef {
  id: string; name: string; domain: SkillKind; threshold: number;
  prereq: string[]; desc: string;
}
export const TECH_DEFS: TechDef[] = [
  { id: "language", name: "基础语言交流", domain: "social", threshold: 800, prereq: [], desc: "手势与呼喊变成能传承经验的语言，教学与协作效率提升。" },
  { id: "stoneTools", name: "石器制作", domain: "craft", threshold: 2500, prereq: [], desc: "打磨石刃与石斧，采集、狩猎与采石效率提升。" },
  { id: "fire", name: "火种保存", domain: "craft", threshold: 1250, prereq: [], desc: "篝火不再熄灭，冬季取暖、熟食与驱兽成为可能。" },
  { id: "woodTools", name: "木制工具", domain: "craft", threshold: 1500, prereq: ["stoneTools"], desc: "木矛、木锄与框架结构，伐木与建造效率提升。" },
  { id: "hunting", name: "狩猎技巧", domain: "hunt", threshold: 1600, prereq: [], desc: "追踪、陷阱与围猎，猎物与兽皮产量提升。" },
  { id: "fishing", name: "捕鱼技巧", domain: "fish", threshold: 1500, prereq: [], desc: "渔网、鱼叉与潮汐知识，渔获更稳定。" },
  { id: "hut", name: "茅屋建造", domain: "build", threshold: 1750, prereq: ["woodTools"], desc: "坚固的茅屋容纳更多家庭，疾病与严寒威胁下降。" },
  { id: "hideWorking", name: "兽皮加工", domain: "craft", threshold: 1700, prereq: ["hunting"], desc: "鞣制兽皮做衣物与容器，冬季健康与携带能力提升。" },
  { id: "storage", name: "原始储存技术", domain: "build", threshold: 1950, prereq: [], desc: "地窖与储藏室让食物熬过冬天，腐损大幅减少。" },
  { id: "pottery", name: "陶器制造", domain: "craft", threshold: 1000, prereq: ["fire"], desc: "陶罐储水存粮、烹煮食物，仓库容量与卫生提升。" },
  { id: "agriculture", name: "原始农业", domain: "farm", threshold: 3600, prereq: ["storage"], desc: "驯化谷物、开垦田地，食物从靠天吃饭变成计划生产。" },
  { id: "domestication", name: "动物驯养", domain: "hunt", threshold: 3900, prereq: ["hunting", "hideWorking"], desc: "圈养牲畜提供稳定的肉、皮与劳力。" },
];
export const techName = (id: string) => TECH_DEFS.find((t) => t.id === id)?.name ?? id;

// ---------- tribal society layer ----------
// Personality, sparse social bonds, professions, governance, personal
// property, culture and knowledge transmission. Everything here is driven
// by resident state (skills, hunger, wealth, bonds, environment, history),
// never by standalone random events; goods move between personal stashes
// and the public store with exact transfers.
export type PersKey = "brave" | "diligent" | "greedy" | "wise" | "loyal" | "curious" | "ambitious";
export const PERS_LABELS: Record<PersKey, string> = {
  brave: "勇敢", diligent: "勤劳", greedy: "贪婪", wise: "智慧",
  loyal: "忠诚", curious: "好奇心", ambitious: "野心",
};
export type JobKind = "hunter" | "gatherer" | "fisher" | "farmer" | "artisan"
  | "builder" | "healer" | "explorer" | "herder" | "elder" | "leader" | "child" | "none"
  | "merchant" | "official" | "scholar"
  | "teacher" | "physician" | "astronomer" | "mathematician" | "philosopher"
  | "priest" | "artist" | "scribe"
  | "soldier" | "general" | "sailor";
export const JOB_LABELS: Record<JobKind, string> = {
  hunter: "猎人", gatherer: "采集者", fisher: "渔夫", farmer: "农民",
  artisan: "工匠", builder: "建筑师", healer: "医者", explorer: "探索者",
  herder: "牧人", elder: "长老", leader: "首领", child: "孩童", none: "无固定职业",
  merchant: "商人", official: "官员", scholar: "学者",
  teacher: "教师", physician: "医师", astronomer: "天文学家",
  mathematician: "数学家", philosopher: "哲学家", priest: "祭司",
  artist: "艺术家", scribe: "书吏",
  soldier: "军事人员", general: "将领", sailor: "水手",
};
export type BondKind = "kin" | "friend" | "love" | "rival" | "hate" | "trust";
export const BOND_LABELS: Record<BondKind, string> = {
  kin: "亲情", friend: "友情", love: "爱情", rival: "竞争", hate: "仇恨", trust: "信任",
};
export interface Bond { id: number; kind: BondKind; v: number; since: number; mem: string }
export type GovKind = "election" | "council" | "hereditary" | "chiefdom";
export const GOV_LABELS: Record<GovKind, string> = {
  election: "推举制", council: "长老议会", hereditary: "世袭制", chiefdom: "酋长制",
};
export interface TribeCulture {
  totem: string; faith: string; language: string;
  festival: string; festivalSeason: number; festivalOrigin: string;
  taboo: string; tabooId: string; custom: string; values: string[];
  cohesion: number; origin: string;
}
export interface Figure {
  id: number; name: string; house: string; tribeName: string; civId: number;
  bornYear: number; diedYear: number | null; title: string; job: JobKind;
  deeds: string[]; fame: number;
  // state layer: role type, living historical evaluation that drifts with
  // the age, and the state they served (if any)
  roleType?: string; evaluation?: number; evalNote?: string; stateName?: string;
  achievements?: string[];
}

// ---------- territory / diplomacy / trade / conflict / hazard layer ----------
// Tribes hold real territory derived from camps, settlements, population and
// activity; diplomacy, trade, war, culture diffusion and disasters all read
// and mutate the same stores, residents and buildings as the layers below.
export type DipStatus = "alliance" | "friendly" | "neutral" | "rival" | "hostile";
export const DIP_LABELS: Record<DipStatus, string> = {
  alliance: "联盟", friendly: "友好", neutral: "中立", rival: "竞争", hostile: "敌对",
};
export interface TribeRelation {
  a: number; b: number; score: number; trust: number; grievance: number;
  allied: boolean; kinship: number; tradeVol: number; borderPact: number;
  lastContactSeason: number; mem: string[];
}
export function dipStatusOf(rel: TribeRelation): DipStatus {
  if (rel.allied) return "alliance";
  return rel.score >= 35 ? "friendly" : rel.score >= -15 ? "neutral"
    : rel.score >= -45 ? "rival" : "hostile";
}
export interface Settlement {
  id: number; name: string; x: number; y: number; foundedYear: number;
  pop: number; huts: number; farms: number;
  tier: number; // 0聚落 1村庄 2城镇 3城市 4都城 (state layer)
  buildings: Record<string, number>;
}
export interface Caravan {
  id: number; fromTribe: number; toTribe: number;
  merchantId: number | null; merchantName: string;
  x: number; y: number; phase: "out" | "back"; progress: number; seasons: number;
  giveKind: ResourceKind; giveQty: number;
  getKind: ResourceKind; getQty: number; cargo: Partial<Store>;
  startedSeason: number;
  // empire/transport layer: the real A* land path (never crosses sea),
  // its terrain cost, and whether this leg rides a ship instead
  path?: number[]; pathCost?: number; bySea?: boolean;
}
export interface TradeRoute { a: number; b: number; vol: number; trips: number; lastSeason: number }
export interface Conflict {
  id: number; a: number; b: number; cause: string;
  phase: "raid" | "war" | "truce" | "done";
  startYear: number; endYear: number | null; intensity: number;
  casualtiesA: number; casualtiesB: number; lastBattleSeason: number;
  outcome: string;
}
export type HazardKind = "drought" | "flood" | "coldsnap" | "wildfire" | "epidemic";
export const HAZARD_LABELS: Record<HazardKind, string> = {
  drought: "干旱", flood: "洪水", coldsnap: "寒潮", wildfire: "森林火灾", epidemic: "疾病传播",
};
export interface Hazard {
  id: number; kind: HazardKind; x: number; y: number; radius: number;
  severity: number; startedSeason: number; endsSeason: number; note: string;
}
export interface CultureLineage {
  id: number; name: string; parentId: number | null; mergedFrom: number[];
  originTribe: string; originYear: number; totem: string; faith: string;
  language: string; note: string;
}
export interface ObservationReport {
  id: number; year: number; title: string; body: string;
  pop: number; tribes: number;
}

export interface Resident {
  id: number; name: string; civId: number; tribeId: number | null;
  age: number; // exact years = ageQ / 4 (display + thresholds)
  ageQ?: number; // integer seasons of age: +1 per season, +4 = +1 year exactly
  sex: "男" | "女"; n: number; // people represented (1 = individual)
  health: number; hunger: number; energy: number; morale: number;
  traits: string[]; skills: Record<SkillKind, number>; techs: string[];
  x: number; y: number;
  act: { kind: ActionKind; x: number; y: number; nodeId: number | null };
  spouseId: number | null; parentIds: number[]; children: number;
  preg: number; pregBy: number | null; sick: number;
  bornYear: number; diedYear: number | null; log: string[];
  // society layer (migrated in place for old saves)
  pers: Record<PersKey, number>; job: JobKind; jobXp: number;
  stash: Store; goods: number; bonds: Bond[]; mems: string[];
  mentorId: number | null; fame: number; deeds: string[];
  title: string | null; house: string; rank: number; // wealth percentile in tribe
  // culture layer: personal faith, literacy, schooling; notable people
  // keep a stable individual identity and are never merged away
  religionId?: number | null; literacy?: number; schooling?: number;
  notable?: boolean;
  // empire layer: serving in an army / aboard a ship / on an expedition
  // (labour withdrawn from civilian production; identity preserved)
  armyId?: number | null; shipId?: number | null;
  expeditionId?: number | null;
}
export interface Tribe {
  id: number; civId: number; name: string; x: number; y: number;
  leaderId: number | null; foundedYear: number; alive: boolean;
  parentTribeId: number | null; cityName: string;
  store: Store;
  buildings: { huts: number; campfire: number; storage: number; farms: number; pens: number };
  project: { kind: string; progress: number; needed: number } | null;
  techs: Record<string, { m: number; xp: number }>; // mastery 0..100, practice xp
  tools: number; clothing: number; herd: number; morale: number;
  labor: Partial<Record<ActionKind, number>>;
  explored: number; lastMoveSeason: number; lastFamineSeason: number;
  births: number; deaths: number; territory: number;
  // society layer
  gov: GovKind; elders: number[]; heirId: number | null; leaderSince: number;
  legitimacy: number; unrest: number; culture: TribeCulture;
  distribution: string; inequality: number; market: number;
  // world layer
  settlements: Settlement[]; landCells: number; contestedCells: number;
  landBonus: number; specialty: string; exportKind: ResourceKind | null;
  prices: Store; fair: boolean; warExhaustion: number;
  cultureId: number; cultureDrift: number; adopted: string[];
  cultureContact: Record<string, number>;
  envFx: { yieldMul: number; farmMul: number; healthDrain: number; sickChance: number; hazard: string };
  lastSettleSeason: number; stockpile: number;
  // state layer (migrated in place for old saves)
  advTechs: Record<string, { m: number; xp: number }>;
  urban: UrbanState;
  stateId: number | null;
  stateStreak: number; // years the founding conditions have held
  indepPressure: number; // separatist pressure inside a state
  // culture layer
  religionShares?: Record<string, number>; // religionId -> share of tribe
  languageId?: number | null;
  edu?: EduState;
  ideaShares?: Record<string, number>; // idea kind -> share of tribe
  religionShock?: { kind: string; year: number; benevolent: boolean };
  defenseBonus?: number; // great-wall wonder effect
  irrigationBonus?: number; // great-irrigation wonder effect
  heritageDone?: boolean;
}
export interface ResourceNode {
  id: number; x: number; y: number; kind: NodeKind;
  amount: number; capacity: number; regen: number; known: boolean;
}
export function stageOf(age: number): "婴儿" | "儿童" | "成年" | "老年" {
  return age < 2 ? "婴儿" : age < 13 ? "儿童" : age < 55 ? "成年" : "老年";
}
/** One completed year of engine statistics (bounded, oldest archived). */
export interface YearStats {
  year: number; pop: number;
  births: number; deaths: number; migrants: number; warDeaths: number;
  producedFood: number; consumedFood: number;
  // per-civilization snapshot tuples:
  // [civId, pop, tech, wealth, military, culture, eraScore, eraIdx]
  civs: number[][];
}

export interface EngineStats {
  version: number;
  startedYear: number; startedSeasonCount: number;
  births: number; deaths: number; migrants: number;
  warDeaths: number; recruited: number; colonists: number; godAdded: number;
  produced: Store; consumed: Store; spoiled: Store;
  // simulation timing (real measured cost of advancing)
  lastSeasonMs: number; avgSeasonMs: number; seasonsTimed: number;
  lastAdvanceSeasons: number; lastAdvanceMs: number;
  yearly: YearStats[];
  // cumulative counters at the last year boundary (for yearly deltas)
  mark: { births: number; deaths: number; migrants: number;
    warDeaths: number; producedFood: number; consumedFood: number };
}

export interface BriefingReport {
  id: string; label: string;
  fromYear: number; fromSeason: number; fromSeasonCount: number;
  fromPop: number; fromCivs: number; fromNations: number;
  fromBirths: number; fromDeaths: number;
  seasons: number;
  eventIds: number[];
  highlights: { id: number; year: number; season: number; title: string }[];
  kinds: Record<string, number>;
  totalEvents: number;
}

export interface WorldState {
  version: number; name: string; seed: string; rng: number;
  year: number; season: number; // 0春1夏2秋3冬
  biomes: string; elev: number[]; resources: { x: number; y: number; kind: string }[];
  civs: Civ[]; people: Person[]; events: WorldEvent[];
  relations: Record<string, number>;
  history: { year: number; pop: number; civs: number }[];
  godLog: { year: number; text: string }[];
  ruins: Ruin[]; creatures: { id: number; name: string; x: number; y: number; kind: string }[];
  discoveries: string[];
  offlineEnabled: boolean; lastSeenAt: number; briefing: string | null;
  // auto-evolution watermark: real time up to which background/offline
  // advancement has been accounted for. Hourly job, daily job and the
  // reopen catch-up all advance from this single line, so no stretch of
  // real time is ever simulated twice. Migrated in place for old saves.
  lastAdvancedAt: number; lastAutoAt: number | null;
  lastAutoSeasons: number; lastAutoLabel: string | null;
  // idempotency token of the last client advance chunk actually applied:
  // a chunk retried after a busy/timeout response is recognised and not
  // simulated twice (optional: old saves simply have none yet)
  lastAdvanceToken?: string | null;
  recentAdvanceTokens?: string[];
  // Persisted manual-advance job (+10年/+100年…): total/done seasons live
  // in the save itself, so a page refresh, remount or leaving and
  // returning never loses the remaining years — the client (or the
  // background evolution job) resumes chunking until done reaches total.
  // status "done" stays until the client acknowledges the completion
  // notice; "cancelled" stays so a refresh cannot resurrect it.
  advanceJob?: {
    id: string; totalSeasons: number; doneSeasons: number;
    status: "running" | "paused" | "done" | "cancelled";
    lastToken: string | null; startedYear: number;
    startedSeasonCount?: number;
    // bounded idempotency memory: a chunk retried after a lost response
    // is recognised even if a later chunk already landed
    recentTokens?: string[];
    kind?: "manual" | "play";
  } | null;
  // Offline/background report accumulator (stability layer): chunks of one
  // catch-up append to the same report instead of overwriting the
  // briefing, so same-year events and early chunks are never lost.
  briefingReport?: BriefingReport | null;
  // Engine statistics (stability layer): cumulative, real counters fed by
  // the simulation itself; the observatory reads only these + live state.
  stats?: EngineStats;
  nextId: number; climate: number; // -1 cold .. 1 warm drift
  creatorMyth: number; // how developed creator legends are 0..100
  // resident layer (added in v2; older saves are migrated in place)
  residents: Resident[]; tribes: Tribe[]; nodes: ResourceNode[];
  deadResidents: Resident[]; seasonCount: number;
  figures: Figure[]; socialVersion: number;
  // world layer (v2; older saves migrate in place)
  worldVersion: number; diplomacy: TribeRelation[]; caravans: Caravan[];
  routes: TradeRoute[]; conflicts: Conflict[]; hazards: Hazard[];
  cultures: CultureLineage[]; reports: ObservationReport[];
  territoryMap: number[]; rainfall: number;
  // state layer (v3; older saves migrate in place)
  stateVersion: number; states: Nation[]; stateRelations: StateRelation[];
  federations: Federation[]; chronicle: ChronicleEntry[];
  // culture layer (v4; older saves migrate in place): religions,
  // languages, education/research, works, wonders, ideas, plus the
  // permanent-archive queue and historical power snapshots
  cultureVersion: number;
  religions: Religion[]; languages: Language[]; works: Work[];
  wonders: Wonder[]; thoughtSchools: ThoughtSchool[];
  researchProjects: ResearchProject[]; ideas: Idea[];
  pendingArchive: ArchiveEntry[];
  branchId: string; // history branch (snapshot restore forks a new one)
  powerHistory: { year: number; rle: string }[]; // territory RLE per decade
  // empire layer (v5; older saves migrate in place): provinces, armies,
  // state wars, ships, expeditions, overseas settlements, companies,
  // credit, the unified ledger, crises, roads, discovery timeline,
  // nation-territory replay snapshots and the world-order ranking
  empireVersion: number;
  provinces: Province[]; armies: ArmyUnit[]; stateWars: StateWar[];
  ships: Ship[]; expeditions: Expedition[];
  overseas: OverseasSettlement[];
  companies: Company[]; loans: Loan[]; ledger: LedgerEntry[];
  crises: EconCrisis[];
  roads: RoadCell[];
  trafficCells: { cell: number; use: number }[];
  geoTimeline: GeoDiscovery[];
  nationHistory: { year: number; rle: string }[];
  worldOrder: { year: number; entries: PowerEntry[] };
}

// ---------- RNG ----------
export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
class Rng {
  constructor(public s: number) {}
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number) { return a + this.next() * (b - a); }
  int(a: number, b: number) { return Math.floor(this.range(a, b + 1)); }
  pick<T>(arr: readonly T[]): T { return arr[Math.floor(this.next() * arr.length)] as T; }
  chance(p: number) { return this.next() < p; }
  /** Fisher-Yates shuffle: a random-comparator sort consumes a
   *  nondeterministic number of RNG draws (engine pivot choices),
   *  which would break seed reproducibility. */
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j] as T, arr[i] as T];
    }
    return arr;
  }
}

// ---------- naming ----------
const SYL = ["阿", "卡", "洛", "米", "塔", "泽", "岚", "诺", "萨", "维", "珂", "澜", "曜", "澈", "枫", "岩", "汐", "衡", "鸢", "朔", "葵", "砚", "霁", "沧", "屿", "芜", "棠", "璟", "聆", "望"];
const CIV_SUFFIX = ["部落", "氏族", "联盟", "王国", "共和国", "帝国", "联邦", "城邦"];
const CITY_SUFFIX = ["港", "城", "原", "丘", "湾", "堡", "镇", "都", "泽", "崖"];
const TRAITS = ["勇敢", "好奇", "坚韧", "温和", "野心勃勃", "沉思", "乐观", "谨慎", "热情", "孤傲", "仁慈", "机敏"];
const TALENTS = ["天文观测", "冶炼", "农耕", "航海", "诗歌", "建筑", "医术", "数学", "驯兽", "外交", "军事谋略", "机械巧思"];
const GOALS = ["让族人不再挨饿", "绘制完整的世界地图", "建造一座通天之塔", "寻找传说中的造物主", "统一大陆", "探索海洋的尽头", "写下文明的史诗", "让城市灯火永不熄灭", "抵达星辰", "解开远古遗迹之谜"];
const RELIGIONS = ["太阳崇拜", "祖先之灵", "海神信仰", "大地母神", "星辰教派", "风之神殿", "造物主教会", "万物有灵"];
const GOVS = ["长老议会", "酋长制", "君主制", "城邦民主", "神权统治", "议会共和", "贤者治国", "星舰议会"];
const LANGUAGES = ["古岚语", "潮汐语", "岩刻语", "风吟语", "星图语", "河洛语", "霜原语", "焰心语"];
const CIV_COLORS = ["#e4572e", "#2ea86b", "#7c5cd6", "#e0a100", "#2e9be4", "#d64f8a", "#4fc3a1", "#b5651d", "#5b8def", "#a3c614"];
const CIV_SYMBOLS = ["☀", "☾", "✦", "♜", "⚓", "❀", "▲", "◆", "♞", "☄", "✿", "⚑", "♟", "✚", "☘", "⚙", "♛", "♝", "✪", "☸"];
const RESOURCE_KINDS = ["铁矿", "金矿", "沃土", "渔场", "宝石", "香料", "温泉", "巨木林"];

function personName(r: Rng) { return r.pick(SYL) + r.pick(SYL) + (r.chance(0.4) ? r.pick(SYL) : ""); }
function civName(r: Rng, era: number) {
  const base = r.pick(SYL) + r.pick(SYL);
  return base + (era >= 4 ? r.pick(CIV_SUFFIX.slice(3)) : r.pick(CIV_SUFFIX.slice(0, 3)));
}
export function eraOf(tech: number): number {
  let e = 0;
  for (let i = 0; i < ERA_TECH.length; i++) if (tech >= (ERA_TECH[i] ?? 0)) e = i;
  return e;
}

// ---------- world generation ----------
function generateTerrain(r: Rng): { biomes: string; elev: number[]; resources: WorldState["resources"] } {
  // value-noise fbm
  const grids: number[][] = [];
  for (const scale of [4, 8, 16, 32]) {
    const g: number[] = [];
    for (let i = 0; i < (scale + 1) * (scale + 1); i++) g.push(r.next());
    grids.push(g);
  }
  const sample = (g: number[], scale: number, x: number, y: number) => {
    const fx = (x / W) * scale, fy = (y / H) * scale;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const at = (xx: number, yy: number) => g[Math.min(yy, scale) * (scale + 1) + Math.min(xx, scale)] ?? 0.5;
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) +
      (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  const moistGrid: number[] = [];
  for (let i = 0; i < 17 * 17; i++) moistGrid.push(r.next());

  let biomes = "";
  const elev: number[] = [];
  const resources: WorldState["resources"] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let e = 0, amp = 0.55;
      const scales = [4, 8, 16, 32];
      for (let i = 0; i < 4; i++) { e += sample(grids[i] as number[], scales[i] as number, x, y) * amp; amp *= 0.55; }
      // radial falloff -> continents with ocean borders, islands survive
      const dx = (x / W - 0.5) * 2, dy = (y / H - 0.5) * 2;
      e -= Math.max(0, Math.sqrt(dx * dx + dy * dy) - 0.55) * 0.55;
      e = Math.max(0, Math.min(1, e));
      elev.push(Math.round(e * 100) / 100);
      const moist = sample(moistGrid, 16, x, y);
      const lat = Math.abs(y / H - 0.5) * 2; // 0 equator 1 pole
      let b: Biome;
      if (e < 0.34) b = "deep";
      else if (e < 0.42) b = "sea";
      else if (e < 0.455) b = "beach";
      else if (e > 0.86) b = lat > 0.55 ? "snow" : "mountain";
      else if (e > 0.74) b = "hill";
      else if (lat > 0.82) b = "snow";
      else if (moist < 0.32 && lat < 0.6) b = "desert";
      else if (moist > 0.68 && e < 0.55) b = "swamp";
      else if (moist > 0.52) b = "forest";
      else b = "grass";
      biomes += BIOME_CODE[b];
      if (b !== "deep" && b !== "sea" && r.chance(0.012)) {
        resources.push({ x, y, kind: r.pick(RESOURCE_KINDS) });
      } else if (b === "sea" && r.chance(0.008)) {
        resources.push({ x, y, kind: "渔场" });
      }
    }
  }
  return { biomes, elev, resources };
}

export function biomeAt(s: WorldState, x: number, y: number): Biome {
  if (x < 0 || y < 0 || x >= W || y >= H) return "deep";
  return CODE_BIOME[s.biomes[y * W + x] ?? "D"] ?? "deep";
}
function fertility(s: WorldState, x: number, y: number): number {
  let f = 0;
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const b = biomeAt(s, x + dx, y + dy);
    f += b === "grass" ? 3 : b === "forest" ? 2 : b === "beach" ? 1.6 : b === "swamp" ? 1.4
      : b === "hill" ? 1 : b === "sea" ? 1.2 : b === "desert" ? 0.25 : b === "mountain" ? 0.3 : 0;
  }
  for (const res of s.resources) {
    if (Math.abs(res.x - x) <= 4 && Math.abs(res.y - y) <= 4) f += res.kind === "沃土" || res.kind === "渔场" ? 6 : 3;
  }
  return f;
}
function findSettlement(s: WorldState, r: Rng, taken: { x: number; y: number }[]): { x: number; y: number } {
  let best = { x: W >> 1, y: H >> 1 }, bestScore = -1;
  for (let i = 0; i < 260; i++) {
    const x = r.int(3, W - 4), y = r.int(3, H - 4);
    const b = biomeAt(s, x, y);
    if (b === "deep" || b === "sea" || b === "mountain" || b === "snow") continue;
    let minDist = 999;
    for (const t of taken) minDist = Math.min(minDist, Math.hypot(t.x - x, t.y - y));
    const score = fertility(s, x, y) + Math.min(minDist, 26) * 2.2 + r.range(0, 14);
    if (score > bestScore) { bestScore = score; best = { x, y }; }
  }
  return best;
}

function makePerson(s: WorldState, r: Rng, civ: Civ, role: string): Person {
  const p: Person = {
    id: s.nextId++, name: personName(r), civId: civ.id,
    age: role === "领袖" ? r.int(24, 48) : r.int(16, 55),
    role, traits: [r.pick(TRAITS), r.pick(TRAITS)], talent: r.pick(TALENTS),
    goal: r.pick(GOALS), spouse: r.chance(0.6) ? personName(r) : null,
    children: r.int(0, 4), memories: [], achievements: [],
    alive: true, bornYear: s.year - r.int(18, 50), diedYear: null,
    attitude: r.pick(["热爱故土", "向往远方文明", "对邻国心存戒备", "相信造物主注视着世界", "只关心族人的温饱"]),
  };
  p.age = s.year - p.bornYear;
  s.people.push(p);
  return p;
}

function makeCiv(s: WorldState, r: Rng, pop: number, at?: { x: number; y: number }, parent?: Civ): Civ {
  const taken = s.civs.filter((c) => c.alive).map((c) => ({ x: c.x, y: c.y }));
  const pos = at ?? findSettlement(s, r, taken);
  const idx = s.civs.length;
  const civ: Civ = {
    id: s.nextId++, name: civName(r, parent ? eraOf(parent.tech) : 0),
    // palette first, then golden-angle hues so the 9th, 20th, 40th
    // civilization still gets its own recognisable colour
    color: idx < CIV_COLORS.length
      ? CIV_COLORS[idx] as string
      : `hsl(${Math.round((idx * 137.5) % 360)} 62% 52%)`,
    symbol: CIV_SYMBOLS[idx % CIV_SYMBOLS.length] as string,
    x: pos.x, y: pos.y, pop, food: pop * 1.6, wealth: pop * 0.4,
    tech: parent ? parent.tech * 0.85 : r.range(0, 3),
    stability: r.range(55, 80), military: pop * 0.08, culture: r.range(5, 20),
    faith: r.range(10, 30),
    language: idx < LANGUAGES.length ? r.pick(LANGUAGES) : `${r.pick(SYL)}${r.pick(SYL)}语`,
    religion: r.pick(RELIGIONS),
    government: r.pick(GOVS.slice(0, 3)), traits: [r.pick(TRAITS), r.pick(TRAITS)],
    leaderId: 0, cities: [], inventions: parent ? [...parent.inventions] : [],
    alive: true, foundedYear: s.year, diedYear: null, peakPop: pop,
    territory: 3.2, special: null, parentId: parent?.id ?? null,
    eraIdx: 0, eraScore: 0,
    eraParts: { tech: 0, prod: 0, pop: 0, econ: 0, culture: 0, inst: 0 },
  };
  civ.cities.push({
    id: s.nextId++, name: personName(r) + r.pick(CITY_SUFFIX),
    x: pos.x, y: pos.y, pop, foundedYear: s.year, capital: true,
  });
  s.civs.push(civ);
  const leader = makePerson(s, r, civ, "领袖");
  civ.leaderId = leader.id;
  makePerson(s, r, civ, r.pick(["祭司", "猎手", "匠人", "歌者", "农人"]));
  makePerson(s, r, civ, r.pick(["探索者", "医者", "石匠", "渔人"]));
  for (const other of s.civs) {
    if (other.id !== civ.id) s.relations[relKey(civ.id, other.id)] = Math.round(r.range(-15, 25));
  }
  return civ;
}

function relKey(a: number, b: number) { return a < b ? `${a}-${b}` : `${b}-${a}`; }
export function relationOf(s: WorldState, a: number, b: number): number {
  return s.relations[relKey(a, b)] ?? 0;
}

function addEvent(s: WorldState, kind: string, title: string, body: string,
  civId: number | null = null, ids: ArchiveIds = {}) {
  s.events.push({
    id: s.nextId++, year: s.year, kind, title, body, civId,
    season: s.season, seasonCount: s.seasonCount ?? 0,
  });
  if (s.events.length > 430) s.events.splice(0, s.events.length - 430);
  // every event also enters the permanent archive (flushed to the DB by
  // the action layer) so trimming the in-state list loses no history
  pushArchive(s, kind, title, body, { civId, ...ids });
}

export function createWorld(name: string, seed: string, population: number, civCount: number): WorldState {
  const check = validateCreation(population, civCount);
  if (!check.ok) throw new Error(check.problem ?? "创世参数不合理。");
  const r = new Rng(hashSeed(seed));
  const terrain = generateTerrain(r);
  const s: WorldState = {
    version: 1, name, seed, rng: r.s, year: 1, season: 0,
    biomes: terrain.biomes, elev: terrain.elev, resources: terrain.resources,
    civs: [], people: [], events: [], relations: {}, history: [], godLog: [],
    ruins: [], creatures: [], discoveries: [],
    offlineEnabled: true, lastSeenAt: Date.now(), briefing: null,
    lastAdvancedAt: Date.now(), lastAutoAt: null, lastAutoSeasons: 0, lastAutoLabel: null,
    lastAdvanceToken: null, advanceJob: null,
    nextId: 1, climate: 0, creatorMyth: 4,
    residents: [], tribes: [], nodes: [], deadResidents: [], seasonCount: 0,
    figures: [], socialVersion: 0,
    worldVersion: 0, diplomacy: [], caravans: [], routes: [], conflicts: [],
    hazards: [], cultures: [], reports: [], territoryMap: [], rainfall: 0,
    stateVersion: 0, states: [], stateRelations: [], federations: [], chronicle: [],
    cultureVersion: 0, religions: [], languages: [], works: [], wonders: [],
    thoughtSchools: [], researchProjects: [], ideas: [],
    pendingArchive: [], branchId: "main", powerHistory: [],
    empireVersion: 0, provinces: [], armies: [], stateWars: [],
    ships: [], expeditions: [], overseas: [],
    companies: [], loans: [], ledger: [], crises: [],
    roads: [], trafficCells: [], geoTimeline: [],
    nationHistory: [], worldOrder: { year: 0, entries: [] },
    briefingReport: null,
  };
  s.stats = emptyStats(s);
  // hidden ruins of a lost precursor civilization
  for (let i = 0; i < 5; i++) {
    const pos = findSettlement(s, r, s.ruins);
    s.ruins.push({
      id: s.nextId++, x: pos.x, y: pos.y,
      name: ["沉没的方尖碑", "无名王陵", "星图石阵", "地下穹窿入口", "锈蚀的巨门"][i] as string,
      kind: ["远古遗迹", "远古遗迹", "星图遗迹", "地下世界", "平行之门"][i] as string,
      discovered: false, discoveredYear: null,
    });
  }
  const shares: number[] = [];
  for (let i = 0; i < civCount; i++) shares.push(r.range(0.7, 1.3));
  // Exact allocation: every founding civilization gets a viable seed when
  // the population allows it, the rest follows the random weights, and
  // the integers always sum to exactly the requested population — a
  // per-tribe minimum must never inflate a 100-person / 32-civ world.
  const floorEach = Math.min(42, Math.floor(population / civCount));
  const allocations = allocateExact(population, shares, floorEach);
  for (let i = 0; i < civCount; i++) {
    makeCiv(s, r, allocations[i] as number);
  }
  ensureResidentLayer(s, r);
  s.rng = r.s;
  addEvent(s, "创世", `${name}诞生`, `造物主点亮了${name}的第一颗星。${population}名原始居民在${civCount}片土地上睁开眼睛，篝火第一次照亮夜晚。`);
  for (const c of s.civs) {
    const tribe = s.tribes.find((t) => t.civId === c.id && t.alive);
    const leader = tribe ? s.residents.find((p) => p.id === tribe.leaderId) : undefined;
    addEvent(s, "部落", `${tribe?.name ?? c.name}在${c.cities[0]?.name ?? "荒野"}扎营`,
      `${Math.round(c.pop)}名居民推选${leader ? `${leader.name}（${leader.traits.join("、")}）` : "一位长者"}为首领。` +
      `他们将自己寻找水源与食物、建造茅屋、在劳动中摸索出属于自己的技艺。`, c.id);
  }
  s.history.push({ year: s.year, pop: totalPop(s), civs: s.civs.length });
  return s;
}

export function totalPop(s: WorldState): number {
  if (Array.isArray(s.residents) && s.residents.length) {
    return Math.round(s.residents.reduce((a, p) => a + p.n, 0));
  }
  return Math.round(s.civs.filter((c) => c.alive).reduce((a, c) => a + c.pop, 0));
}

/** Exact (unrounded) resident population — the conservation baseline. */
export function residentPop(s: WorldState): number {
  return (s.residents ?? []).reduce((a, p) => a + p.n, 0);
}

// ---------- resident / tribe engine ----------
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const MAX_AGENTS = 1500; // beyond this an agent represents a household (n > 1)
const SKILLS: SkillKind[] = ["gather", "hunt", "fish", "build", "craft", "farm", "social", "explore"];
const emptyStore = (): Store => ({ food: 0, water: 0, wood: 0, stone: 0, hide: 0, ore: 0 });
const wrapDx = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, W - d); };
const distW = (ax: number, ay: number, bx: number, by: number) => Math.hypot(wrapDx(ax, bx), ay - by);
const seasonName = (season: number) => ["春", "夏", "秋", "冬"][season] ?? "春";

// ---------- engine statistics (stability layer) ----------
// Cumulative counters fed at the exact points where people/resources
// actually move, so the observatory and conservation audit read real
// bookkeeping instead of re-deriving (or inventing) numbers.
export function emptyStats(s: WorldState): EngineStats {
  return {
    version: 1, startedYear: s.year, startedSeasonCount: s.seasonCount ?? 0,
    births: 0, deaths: 0, migrants: 0, warDeaths: 0,
    recruited: 0, colonists: 0, godAdded: 0,
    produced: emptyStore(), consumed: emptyStore(), spoiled: emptyStore(),
    lastSeasonMs: 0, avgSeasonMs: 0, seasonsTimed: 0,
    lastAdvanceSeasons: 0, lastAdvanceMs: 0,
    yearly: [],
    mark: { births: 0, deaths: 0, migrants: 0, warDeaths: 0,
      producedFood: 0, consumedFood: 0 },
  };
}

export function ensureStats(s: WorldState): EngineStats {
  if (!s.stats || typeof s.stats !== "object") {
    s.stats = emptyStats(s);
    // seed the trend line from the recorded population history so the
    // observatory shows the real past, clearly starting before the
    // detailed counters existed
    for (const h of s.history ?? []) {
      s.stats.yearly.push({
        year: h.year, pop: h.pop, births: 0, deaths: 0, migrants: 0,
        warDeaths: 0, producedFood: 0, consumedFood: 0, civs: [],
      });
    }
    if (s.stats.yearly.length > 180) {
      s.stats.yearly.splice(0, s.stats.yearly.length - 180);
    }
  }
  const st = s.stats;
  st.produced = { ...emptyStore(), ...(st.produced ?? {}) };
  st.consumed = { ...emptyStore(), ...(st.consumed ?? {}) };
  st.spoiled = { ...emptyStore(), ...(st.spoiled ?? {}) };
  if (!Array.isArray(st.yearly)) st.yearly = [];
  if (!st.mark) st.mark = { births: st.births ?? 0, deaths: st.deaths ?? 0,
    migrants: st.migrants ?? 0, warDeaths: st.warDeaths ?? 0,
    producedFood: st.produced.food ?? 0, consumedFood: st.consumed.food ?? 0 };
  return st;
}

export function noteBirth(s: WorldState, n: number) {
  if (n > 0) ensureStats(s).births += n;
}
export function noteDeath(s: WorldState, n: number, cause = "") {
  if (n <= 0) return;
  const st = ensureStats(s);
  st.deaths += n;
  if (/战|阵亡|攻|围|屠|冲突/.test(cause)) st.warDeaths += n;
}
export function noteMigration(s: WorldState, n: number) {
  if (n > 0) ensureStats(s).migrants += n;
}
export function noteRecruited(s: WorldState, n: number) {
  if (n > 0) ensureStats(s).recruited += n;
}
export function noteColonists(s: WorldState, n: number) {
  if (n > 0) { const st = ensureStats(s); st.colonists += n; st.migrants += n; }
}
export function noteProduced(s: WorldState, kind: ResourceKind, n: number) {
  if (n > 0) ensureStats(s).produced[kind] += n;
}
export function noteConsumed(s: WorldState, kind: ResourceKind, n: number) {
  if (n > 0) ensureStats(s).consumed[kind] += n;
}
export function noteSpoiled(s: WorldState, kind: ResourceKind, n: number) {
  if (n > 0) ensureStats(s).spoiled[kind] += n;
}

/** Record one completed year of statistics (called at the year boundary
 *  after every yearly system has run). Bounded; overflow is archived. */
function recordYearStats(s: WorldState) {
  const st = ensureStats(s);
  const entry: YearStats = {
    year: s.year - 1,
    pop: Math.round((s.residents ?? []).reduce((a, p) => a + p.n, 0)),
    births: Math.round((st.births - st.mark.births) * 10) / 10,
    deaths: Math.round((st.deaths - st.mark.deaths) * 10) / 10,
    migrants: Math.round((st.migrants - st.mark.migrants) * 10) / 10,
    warDeaths: Math.round((st.warDeaths - st.mark.warDeaths) * 10) / 10,
    producedFood: Math.round(st.produced.food - st.mark.producedFood),
    consumedFood: Math.round(st.consumed.food - st.mark.consumedFood),
    civs: s.civs.filter((c) => c.alive).map((c) => [
      c.id, Math.round(c.pop), Math.round(c.tech * 10) / 10,
      Math.round(c.wealth), Math.round(c.military),
      Math.round(c.culture), Math.round((c.eraScore ?? 0) * 10) / 10,
      c.eraIdx ?? 0,
    ]),
  };
  st.mark = { births: st.births, deaths: st.deaths, migrants: st.migrants,
    warDeaths: st.warDeaths, producedFood: st.produced.food,
    consumedFood: st.consumed.food };
  const existing = st.yearly.findIndex((y) => y.year === entry.year);
  if (existing >= 0) st.yearly[existing] = entry;
  else st.yearly.push(entry);
  if (st.yearly.length > 180) {
    for (const old of st.yearly.splice(0, st.yearly.length - 180)) {
      pushArchive(s, "历史", `${old.year}年文明观测记录`,
        `${old.year}年：人口${old.pop}，出生${old.births}，死亡${old.deaths}，迁徙${old.migrants}。观测记录转入永久档案。`,
        { payload: JSON.stringify(old) });
    }
  }
}

function baseSkills(r: Rng, age: number, parents?: Resident[]): Record<SkillKind, number> {
  const skills = {} as Record<SkillKind, number>;
  const ageFactor = age < 2 ? 0.02 : age < 13 ? 0.25 + age / 26 : age < 55 ? 1 : 0.8;
  for (const k of SKILLS) {
    let v = r.range(12, 42);
    if (parents && parents.length) {
      const avg = parents.reduce((a, p) => a + p.skills[k], 0) / parents.length;
      v = avg * r.range(0.55, 0.95) + r.range(0, 14); // inheritance + individual variation
    }
    skills[k] = r1(clamp(v * ageFactor + (age >= 13 ? 6 : 0), 1, 92));
  }
  if (age >= 13) { // a personal specialty
    const spec = r.pick(SKILLS);
    skills[spec] = r1(clamp(skills[spec] + r.range(16, 34), 1, 96));
  }
  return skills;
}

function makeResident(
  s: WorldState, r: Rng, civId: number, tribeId: number | null,
  x: number, y: number, age: number, n: number, parents: Resident[] = [],
): Resident {
  const traits: string[] = [];
  for (const p of parents) if (r.chance(0.42) && p.traits[0]) traits.push(p.traits[0]);
  while (traits.length < 2) {
    const t = r.pick(TRAITS);
    if (!traits.includes(t)) traits.push(t);
  }
  const res: Resident = {
    id: s.nextId++, name: personName(r), civId, tribeId,
    age: ageYears(ageQOf(age)), ageQ: ageQOf(age),
    sex: r.chance(0.5) ? "女" : "男", n: Math.round(n * 100) / 100,
    health: r1(r.range(72, 97)), hunger: r1(r.range(18, 46)),
    energy: r1(r.range(62, 96)), morale: r1(r.range(52, 82)),
    traits: traits.slice(0, 2), skills: baseSkills(r, age, parents), techs: [],
    x: r1(x + r.range(-0.7, 0.7)), y: r1(y + r.range(-0.7, 0.7)),
    act: { kind: "rest", x: r1(x), y: r1(y), nodeId: null },
    spouseId: null, parentIds: parents.map((p) => p.id), children: 0,
    preg: 0, pregBy: null, sick: 0,
    bornYear: s.year - Math.floor(age), diedYear: null,
    log: [`${s.year}年${seasonName(s.season)}季，${age < 2 ? "在营地出生" : "来到这片土地"}。`],
    pers: makePers(r, traits, parents),
    job: age < 13 ? "child" : "none", jobXp: 0,
    stash: emptyStore(), goods: 0, bonds: [], mems: [],
    mentorId: null, fame: 0, deeds: [], title: null,
    house: parents.find((q) => q.house)?.house ?? "",
    rank: 50,
  };
  if (!res.house) res.house = `${res.name.slice(0, 1)}氏`;
  s.residents.push(res);
  return res;
}

const NODE_SPEC: Record<NodeKind, { cap: number; regen: number }> = {
  food: { cap: 3000, regen: 196 }, game: { cap: 2200, regen: 116 },
  fish: { cap: 2700, regen: 174 }, water: { cap: 9500, regen: 1700 },
  wood: { cap: 4300, regen: 95 }, stone: { cap: 6500, regen: 30 },
  ore: { cap: 3400, regen: 34 },
};
function addNode(s: WorldState, r: Rng, x: number, y: number, kind: NodeKind, known: boolean) {
  if (s.nodes.some((nd) => nd.x === x && nd.y === y && nd.kind === kind)) return;
  const spec = NODE_SPEC[kind];
  const capacity = Math.round(spec.cap * r.range(0.7, 1.35));
  s.nodes.push({
    id: s.nextId++, x, y, kind,
    amount: Math.round(capacity * r.range(0.62, 0.98)),
    capacity, regen: spec.regen * r.range(0.75, 1.3), known,
  });
}
function generateNodes(s: WorldState, r: Rng) {
  for (let y = 2; y < H - 2; y++) for (let x = 0; x < W; x++) {
    const b = biomeAt(s, x, y);
    const nearCiv = s.civs.some((c) => c.alive && distW(c.x, c.y, x, y) <= 8);
    const roll = (p: number) => r.chance(p);
    if (b === "forest") { if (roll(0.16)) addNode(s, r, x, y, "wood", nearCiv); if (roll(0.07)) addNode(s, r, x, y, "game", nearCiv); if (roll(0.05)) addNode(s, r, x, y, "food", nearCiv); }
    else if (b === "grass") { if (roll(0.09)) addNode(s, r, x, y, "food", nearCiv); if (roll(0.05)) addNode(s, r, x, y, "game", nearCiv); }
    else if (b === "beach") { if (roll(0.1)) addNode(s, r, x, y, "fish", nearCiv); if (roll(0.05)) addNode(s, r, x, y, "food", nearCiv); }
    else if (b === "sea") { if (roll(0.045)) addNode(s, r, x, y, "fish", nearCiv); }
    else if (b === "swamp") { if (roll(0.12)) addNode(s, r, x, y, "water", nearCiv); if (roll(0.07)) addNode(s, r, x, y, "food", nearCiv); }
    else if (b === "hill") { if (roll(0.13)) addNode(s, r, x, y, "stone", nearCiv); if (roll(0.035)) addNode(s, r, x, y, "ore", nearCiv); if (roll(0.04)) addNode(s, r, x, y, "game", nearCiv); }
    else if (b === "mountain") { if (roll(0.1)) addNode(s, r, x, y, "stone", nearCiv); if (roll(0.06)) addNode(s, r, x, y, "ore", nearCiv); }
    else if (b === "desert") { if (roll(0.012)) addNode(s, r, x, y, "water", nearCiv); }
    // springs / streams on moist lowland near coasts
    if ((b === "grass" || b === "forest") && roll(0.035)) {
      const coastal = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nb = biomeAt(s, ((x + (dx as number)) % W + W) % W, y + (dy as number));
        return nb === "sea" || nb === "swamp" || nb === "beach";
      });
      if (coastal || roll(0.4)) addNode(s, r, x, y, "water", nearCiv);
    }
  }
  // guarantee every founding camp can reach the essentials by labour
  for (const civ of s.civs) {
    if (!civ.alive) continue;
    const want: { kind: NodeKind; biomes: Biome[] }[] = [
      { kind: "food", biomes: ["grass", "forest", "beach", "swamp"] },
      { kind: "water", biomes: ["swamp", "beach", "grass", "forest"] },
      { kind: "wood", biomes: ["forest", "grass", "hill"] },
      { kind: "stone", biomes: ["hill", "mountain", "grass"] },
      { kind: "game", biomes: ["forest", "grass", "hill"] },
    ];
    for (const w of want) {
      if (s.nodes.some((nd) => nd.kind === w.kind && distW(civ.x, civ.y, nd.x, nd.y) <= 6)) continue;
      let best: { x: number; y: number } | null = null, bestD = 99;
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        const x = ((civ.x + dx) % W + W) % W, y = civ.y + dy;
        if (y < 1 || y >= H - 1) continue;
        if (!w.biomes.includes(biomeAt(s, x, y))) continue;
        const d = Math.hypot(dx, dy);
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
      if (best) addNode(s, r, best.x, best.y, w.kind, true);
    }
    // every founding land hides at least one reachable ore vein
    if (!s.nodes.some((nd) => nd.kind === "ore" && distW(civ.x, civ.y, nd.x, nd.y) <= 10)) {
      let best: { x: number; y: number } | null = null, bestD = 99;
      for (let dy = -12; dy <= 12; dy++) for (let dx = -12; dx <= 12; dx++) {
        const x = ((civ.x + dx) % W + W) % W, y = civ.y + dy;
        if (y < 1 || y >= H - 1) continue;
        const b = biomeAt(s, x, y);
        if (b !== "hill" && b !== "mountain") continue;
        const d = Math.hypot(dx, dy);
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
      if (!best) {
        // a vein under the grassland itself, found by the first diggers
        best = { x: ((civ.x + 3) % W + W) % W, y: clamp(civ.y + 2, 2, H - 3) };
      }
      addNode(s, r, best.x, best.y, "ore", false);
    }
    // coastal camps get a fishery
    const coast = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dy]) => {
      const nb = biomeAt(s, ((civ.x + (dx as number)) % W + W) % W, civ.y + (dy as number));
      return nb === "sea" || nb === "beach";
    });
    if (coast && !s.nodes.some((nd) => nd.kind === "fish" && distW(civ.x, civ.y, nd.x, nd.y) <= 6)) {
      addNode(s, r, civ.x, civ.y, "fish", true);
    }
  }
}

/** Season-scoped resident index: tribeMembers/residentById are called
 *  constantly and a full scan over thousands of agents dominated the
 *  profile on large worlds. The index rebuilds when the season or the
 *  agent count changes; returned lists are re-filtered so deaths and
 *  departures take effect immediately. */
const residentIndexCache = new WeakMap<WorldState, {
  season: number; count: number;
  byTribe: Map<number, Resident[]>; byId: Map<number, Resident>;
}>();
function residentIndex(s: WorldState) {
  const cached = residentIndexCache.get(s);
  if (cached && cached.season === s.seasonCount &&
      cached.count === s.residents.length) return cached;
  const byTribe = new Map<number, Resident[]>();
  const byId = new Map<number, Resident>();
  for (const p of s.residents) {
    byId.set(p.id, p);
    if (p.tribeId != null) {
      const list = byTribe.get(p.tribeId);
      if (list) list.push(p); else byTribe.set(p.tribeId, [p]);
    }
  }
  const entry = {
    season: s.seasonCount, count: s.residents.length, byTribe, byId,
  };
  residentIndexCache.set(s, entry);
  return entry;
}
/** Moves between tribes inside one season (splits, marriage, absorption,
 *  colonization) must be visible immediately: phases that move people
 *  invalidate the index so the next lookup rebuilds it. */
export function invalidateResidentIndex(s: WorldState): void {
  residentIndexCache.delete(s);
}
function tribeMembers(s: WorldState, tribeId: number): Resident[] {
  const list = residentIndex(s).byTribe.get(tribeId);
  if (!list) return [];
  return list.filter((p) => p.tribeId === tribeId);
}
export function residentById(s: WorldState, id: number): Resident | undefined {
  return residentIndex(s).byId.get(id);
}
export function tribePopOf(members: Resident[]): number {
  return members.reduce((a, p) => a + p.n, 0);
}
function hasTech(tribe: Tribe, id: string, min = 22): boolean {
  return (tribe.techs[id]?.m ?? 0) >= min;
}
function knownTechCount(tribe: Tribe): number {
  return TECH_DEFS.filter((t) => hasTech(tribe, t.id)).length;
}

function leaderScore(_s: WorldState, _tribe: Tribe, p: Resident): number {
  // support is real: trust/friendship bonds, fame, wealth rank and character
  const support = (p.bonds ?? []).reduce((a, b) =>
    a + (b.kind === "trust" || b.kind === "friend" || b.kind === "love" ? Math.max(0, b.v) * 0.16
      : b.kind === "hate" || b.kind === "rival" ? Math.min(0, b.v) * 0.1 : Math.max(0, b.v) * 0.05), 0);
  return p.skills.social * 1.05 + (p.pers?.wise ?? 50) * 0.42 + (p.pers?.brave ?? 50) * 0.3 +
    (p.pers?.loyal ?? 50) * 0.22 + (p.pers?.ambitious ?? 50) * 0.2 +
    (p.fame ?? 0) * 0.85 + support + (p.rank ?? 50) * 0.14 +
    p.skills.explore * 0.3 + p.skills.hunt * 0.22 + p.morale * 0.3 +
    Math.min(p.age, 48) * 0.5 + p.techs.length * 3 +
    (p.traits.includes("仁慈") ? 7 : 0) + (p.traits.includes("机敏") ? 6 : 0);
}

function electLeader(s: WorldState, r: Rng, tribe: Tribe, members: Resident[], announce: boolean) {
  const candidates = members.filter((p) => p.age >= 18 && p.age <= 72 && p.sick === 0);
  if (!candidates.length) { tribe.leaderId = members[0]?.id ?? null; return; }
  const prevId = tribe.leaderId;
  let leader: Resident | undefined;
  let how = "推选";
  // hereditary succession: the heir inherits unless legitimacy has collapsed
  if (tribe.gov === "hereditary" && tribe.heirId != null &&
      (tribe.legitimacy ?? 55) > 30 && (tribe.unrest ?? 20) < 62) {
    leader = candidates.find((p) => p.id === tribe.heirId);
    if (leader) how = "世袭继承";
  }
  if (!leader) {
    const scored = candidates.map((p) => {
      let score = leaderScore(s, tribe, p) + r.range(0, 7);
      if (tribe.gov === "council") {
        // elders weigh in: their trust in a candidate counts double
        if ((tribe.elders ?? []).includes(p.id)) score += 16;
        for (const eid of tribe.elders ?? []) {
          const elder = members.find((q) => q.id === eid);
          const bond = elder?.bonds?.find((b) => b.id === p.id);
          if (bond) score += bond.v * 0.22;
        }
        how = "长老议会推举";
      } else if (tribe.gov === "chiefdom") {
        score += (p.fame ?? 0) * 0.5 + (p.pers?.brave ?? 50) * 0.25;
        how = "强者继任酋长";
      }
      return { p, score };
    }).sort((a, b) => b.score - a.score);
    leader = (scored[0] as { p: Resident }).p;
  }
  const changed = prevId !== leader.id;
  tribe.leaderId = leader.id;
  if (changed) {
    tribe.leaderSince = s.year;
    const prev = members.find((p) => p.id === prevId);
    if (prev && prev.job === "leader") prev.job = prev.age >= 52 ? "elder" : "none";
    leader.job = "leader";
    leader.fame = clamp((leader.fame ?? 0) + 6, 0, 100);
    updateEldersAndHeir(s, tribe, members);
    if (announce) {
      residentLog(leader, `${s.year}年，经${how}成为${tribe.name}首领。`);
      addMem(leader, `${s.year}年成为${tribe.name}首领（${how}）`);
      addEvent(s, "权力", `${leader.name}成为${tribe.name}首领`,
        `${tribe.name}实行${GOV_LABELS[tribe.gov ?? "election"]}，${leader.name}（${leader.age.toFixed(0)}岁，${leader.house}，声望${(leader.fame ?? 0).toFixed(0)}，智慧${(leader.pers?.wise ?? 50).toFixed(0)}、野心${(leader.pers?.ambitious ?? 50).toFixed(0)}）经${how}带领族人。` +
        `${tribe.heirId ? `继承人已被确立。` : ""}`,
        tribe.civId);
    }
  }
}

function initialTechs(civ: Civ): Record<string, { m: number; xp: number }> {
  const techs: Record<string, { m: number; xp: number }> = {};
  const era = eraOf(civ.tech);
  for (const def of TECH_DEFS) {
    let m = 0, xp = 0;
    if (era >= 1 || civ.tech >= 12) { m = 72; xp = def.threshold; }
    else if (civ.inventions.includes(def.name)) { m = 46; xp = def.threshold * 0.8; }
    else if (def.id === "language") { m = 24; xp = def.threshold * 0.42; }
    else if (def.id === "stoneTools") { m = 12; xp = def.threshold * 0.3; }
    else if (civ.tech > 1.5) { xp = def.threshold * 0.12; }
    techs[def.id] = { m, xp: Math.round(xp) };
  }
  return techs;
}

function createTribe(
  s: WorldState, r: Rng, civ: Civ, x: number, y: number,
  opts: { name?: string; cityName?: string; parent?: Tribe | null; store?: Store; techs?: Tribe["techs"] } = {},
): Tribe {
  const tribe: Tribe = {
    id: s.nextId++, civId: civ.id,
    name: opts.name ?? `${personName(r)}部落`,
    x: r1(x), y: r1(y), leaderId: null, foundedYear: s.year, alive: true,
    parentTribeId: opts.parent?.id ?? null,
    cityName: opts.cityName ?? `${personName(r)}${r.pick(CITY_SUFFIX)}`,
    store: opts.store ?? emptyStore(),
    buildings: { huts: 0, campfire: 0, storage: 0, farms: 0, pens: 0 },
    project: null,
    techs: opts.techs ?? initialTechs(civ),
    tools: 18, clothing: 12, herd: 0, morale: 62, labor: {},
    explored: 0, lastMoveSeason: s.seasonCount, lastFamineSeason: -99,
    births: 0, deaths: 0, territory: 3.4,
    gov: "election", elders: [], heirId: null, leaderSince: s.year,
    legitimacy: 55, unrest: 22,
    culture: deriveCulture(s, civ, x, y),
    distribution: "均分共享", inequality: 0.12, market: 4,
    settlements: [], landCells: 0, contestedCells: 0, landBonus: 0,
    specialty: "自给自足", exportKind: null,
    prices: { food: 1, water: 0.4, wood: 0.8, stone: 1.1, hide: 1.7, ore: 3.4 },
    fair: false, warExhaustion: 0, cultureId: 0, cultureDrift: 0, adopted: [], cultureContact: {},
    envFx: { yieldMul: 1, farmMul: 1, healthDrain: 0, sickChance: 0, hazard: "" },
    lastSettleSeason: -99, stockpile: 0,
    advTechs: {}, urban: emptyUrban(), stateId: null, stateStreak: 0, indepPressure: 0,
  };
  s.tribes.push(tribe);
  return tribe;
}

function seedResidentsForTribe(
  s: WorldState, r: Rng, civ: Civ, tribe: Tribe, population: number, agents: number,
) {
  // exact shares: the agents represent precisely `population` people
  const shares = agentShares(population, Math.max(1, agents));
  const members: Resident[] = [];
  for (let i = 0; i < shares.length; i++) {
    const roll = r.next();
    const age = roll < 0.08 ? r.range(0, 1.8) : roll < 0.27 ? r.range(2, 12.5)
      : roll < 0.88 ? r.range(13, 54) : r.range(55, 76);
    members.push(makeResident(s, r, civ.id, tribe.id, tribe.x, tribe.y, age,
      shares[i] as number));
  }
  // families: pair adults, attach children to couples
  const adults = members.filter((p) => p.age >= 17 && p.age <= 52);
  const females = adults.filter((p) => p.sex === "女");
  const males = adults.filter((p) => p.sex === "男");
  const couples: [Resident, Resident][] = [];
  for (let i = 0; i < Math.min(females.length, males.length); i++) {
    if (!r.chance(0.72)) continue;
    const f = females[i] as Resident, m = males[i] as Resident;
    f.spouseId = m.id; m.spouseId = f.id;
    couples.push([f, m]);
  }
  for (const child of members.filter((p) => p.age < 13)) {
    if (!couples.length) break;
    const [f, m] = r.pick(couples);
    child.parentIds = [f.id, m.id];
    f.children++; m.children++;
  }
  // founding knowledge holders: a few elders / specialists carry early techs
  for (const def of TECH_DEFS) {
    if (!hasTech(tribe, def.id, 10)) continue;
    const holders = [...members].filter((p) => p.age >= 16)
      .sort((a, b) => b.skills[def.domain] - a.skills[def.domain])
      .slice(0, Math.max(2, Math.round(members.length * (tribe.techs[def.id]?.m ?? 0) / 160)));
    for (const h of holders) if (!h.techs.includes(def.id)) h.techs.push(def.id);
  }
  electLeader(s, r, tribe, members, false);
  seedSocial(s, r, tribe, members, true);
  return members;
}

/** Build (or migrate) the resident layer. Safe on old saves: existing civ
 *  population / food / tech are converted into tribes, stores and people
 *  without resetting the world. Returns true if it changed anything. */
/** Fill auto-evolution fields on old saves. The watermark starts at the
 *  last time the creator was seen, so the first reopen after this update
 *  catches the world up for the time it was left alone. */
export function ensureAutoFields(s: WorldState): void {
  if (typeof s.offlineEnabled !== "boolean") s.offlineEnabled = true;
  if (!s.lastAdvancedAt || !Number.isFinite(s.lastAdvancedAt)) {
    s.lastAdvancedAt = s.lastSeenAt || Date.now();
  }
  if (s.lastAutoAt === undefined) s.lastAutoAt = null;
  if (typeof s.lastAutoSeasons !== "number") s.lastAutoSeasons = 0;
  if (s.lastAutoLabel === undefined) s.lastAutoLabel = null;
  if (s.advanceJob === undefined) s.advanceJob = null;
}

/** Callbacks the culture/academia/heritage modules use to reach core
 *  engine helpers without importing sim values (no module cycle). */
function cultureCtx(): SimCtx {
  return {
    addEvent, addChronicle,
    members: tribeMembers, popOf: tribePopOf,
    aliveTribes, tribeById, hasAdv, hasTech,
    nationOf: stateOfTribe,
    addDeed, addMem, log: residentLog,
    advDefs: ADV_TECH_DEFS, advName: advTechName,
    eraName: (idx) => ERAS[clamp(idx, 0, ERAS.length - 1)] as string,
  };
}

/** Callbacks the empire-layer modules use to reach core engine helpers. */
let empireCtxCache: EmpireCtx | null = null;
function empireCtx(): EmpireCtx {
  if (empireCtxCache) return empireCtxCache;
  empireCtxCache = {
    addEvent, addChronicle,
    members: tribeMembers, popOf: tribePopOf,
    aliveTribes, tribeById, hasAdv, hasTech,
    nationOf: stateOfTribe,
    addDeed, addMem, log: residentLog,
    advName: advTechName,
    eraName: (idx) => ERAS[clamp(idx, 0, ERAS.length - 1)] as string,
    deposit, killResident, relationBetween, exchangeKnowledge,
    noteDeath, noteMigration, noteRecruited, noteColonists,
    invalidateIndex: invalidateResidentIndex,
    noteCultureContact, computeTerritory, aggregateCiv,
    detachTribeFromState, dissolveState, stateRelBetween,
    coastal: coastalTribe, surplusOf,
    personName: (r) => personName(r as Rng),
    cityName: (r) => `${personName(r as Rng)}${(r as Rng).pick(CITY_SUFFIX)}`,
    createTribeAt: (s, r, civ, x, y, opts) =>
      createTribe(s, r as Rng, civ, x, y, opts),
    electLeader: (s, r, tribe, members, announce) =>
      electLeader(s, r as Rng, tribe, members, announce),
    foundNation: (s, r, tribes, opts) => {
      const free = tribes.filter((t) => t.alive && t.stateId == null);
      if (!free.length) return null;
      const nation = foundState(s, r as Rng, free, readinessOf(s, free));
      if (opts?.successorOf != null) nation.successorOf = opts.successorOf;
      if (opts?.name) nation.name = opts.name;
      return nation;
    },
    foundCivFromTribe: (s, r, tribe, parent, name) => {
      const pop = tribePopOf(tribeMembers(s, tribe.id));
      const civ = makeCiv(s, r as Rng, Math.round(pop),
        { x: tribe.x, y: tribe.y }, parent);
      if (name) civ.name = name;
      civ.cities = [{
        id: s.nextId++, name: tribe.cityName, x: tribe.x, y: tribe.y,
        pop: Math.round(pop), foundedYear: s.year, capital: true,
      }];
      civ.eraIdx = parent.eraIdx ?? 0;
      civ.eraScore = parent.eraScore ?? 0;
      civ.eraParts = { ...(parent.eraParts ??
        { tech: 0, prod: 0, pop: 0, econ: 0, culture: 0, inst: 0 }) };
      civ.religion = parent.religion;
      civ.language = parent.language;
      civ.religionId = parent.religionId ?? null;
      civ.languageId = parent.languageId ?? null;
      tribe.civId = civ.id;
      for (const p of tribeMembers(s, tribe.id)) p.civId = civ.id;
      s.relations[relKey(parent.id, civ.id)] = -18;
      aggregateCiv(s, civ);
      aggregateCiv(s, parent);
      return civ;
    },
    promoteFigure: (s, p, roleType, title, stateName) => {
      if (!Array.isArray(s.figures)) s.figures = [];
      const existing = s.figures.find((f) => f.id === p.id);
      if (existing) {
        existing.roleType = roleType;
        existing.title = title;
        existing.deeds = [...new Set([...existing.deeds, ...(p.deeds ?? [])])];
        existing.fame = Math.max(existing.fame, p.fame ?? 0);
        if (stateName) existing.stateName = stateName;
        return;
      }
      s.figures.push({
        id: p.id, name: p.name, house: p.house,
        tribeName: tribeById(s, p.tribeId ?? -1)?.name ?? "",
        civId: p.civId, bornYear: p.bornYear, diedYear: null,
        title, job: p.job, deeds: [...(p.deeds ?? [])],
        fame: p.fame ?? 0, roleType,
        evaluation: clamp(40 + (p.fame ?? 0) * 0.5, 5, 97),
        evalNote: "同时代人的评价", stateName,
        achievements: [...(p.deeds ?? [])],
      });
    },
    ledger: (s, kind, from, to, detail, value) =>
      pushLedger(s, kind, from, to, detail, value),
    roadQuality: roadQualityMap,
    roadVersion,
  };
  return empireCtxCache;
}

/** Migrate an old save into the empire layer in place: empty entity
 *  lists, known-world seeded from where each civ's people actually live
 *  and trade, nation fields defaulted. World/people/history preserved. */
export function ensureEmpireLayer(s: WorldState, r?: Rng): boolean {
  let changed = false;
  const init = <K extends keyof WorldState>(key: K, value: WorldState[K]) => {
    if (!Array.isArray(s[key]) && typeof value === "object" &&
        value !== null && !Array.isArray(value)) {
      s[key] = value; changed = true;
    } else if (Array.isArray(value) && !Array.isArray(s[key])) {
      s[key] = value; changed = true;
    }
  };
  init("provinces", []); init("armies", []); init("stateWars", []);
  init("ships", []); init("expeditions", []); init("overseas", []);
  init("companies", []); init("loans", []); init("ledger", []);
  init("crises", []); init("roads", []); init("trafficCells", []);
  init("geoTimeline", []); init("nationHistory", []);
  if (!s.worldOrder || !Array.isArray(s.worldOrder.entries)) {
    s.worldOrder = { year: 0, entries: [] }; changed = true;
  }
  const ctx = empireCtx();
  for (const civ of s.civs) {
    if (!civ.knownMap) {
      seedKnownWorld(s, ctx, civ);
      changed = true;
    }
    if (!Array.isArray(civ.contactCivs)) civ.contactCivs = [];
    if (!Array.isArray(civ.knownLand)) civ.knownLand = [];
  }
  for (const nation of s.states ?? []) {
    if (nation.isEmpire === undefined) {
      nation.isEmpire = false; nation.empireSince = null;
      nation.empireScore = 0; nation.empireStreak = 0;
      nation.lifecycle = "growing"; nation.powerScore = 0;
      nation.peakPower = 0; nation.influence = 0; nation.powerTags = [];
      nation.adminCost = 0; nation.militarySpend = 0;
      nation.debt = 0; nation.exchangeRate = 0;
      nation.creditRating = 55; nation.tradeBalance = 0;
      nation.successorOf = null;
      changed = true;
    }
  }
  if ((s.empireVersion ?? 0) < 1) {
    s.empireVersion = 1;
    changed = true;
    if (r) updateWorldOrder(s, ctx);
  }
  void r;
  return changed;
}

const stabilityMigrated = new WeakSet<WorldState>();

/** Stability-layer migration + dead-entity cleanup, in place on the
 *  existing save: integer season age, engine statistics, and repairs so
 *  no resident works for a dead tribe, no dead nation keeps soldiers or
 *  provinces, and no caravan/conflict trades with a vanished tribe.
 *  Population is conserved: orphans join the nearest living tribe
 *  instead of disappearing, caravan cargo returns to a living store.
 *  Runs once per loaded state object; returns true when it changed
 *  anything (so the action layer persists the migration once). */
export function ensureStabilityLayer(s: WorldState): boolean {
  if (stabilityMigrated.has(s)) return false;
  stabilityMigrated.add(s);
  let changed = false;
  if (!s.stats) { ensureStats(s); changed = true; }
  else ensureStats(s);
  if (s.briefingReport === undefined) { s.briefingReport = null; changed = true; }
  const tribes = Array.isArray(s.tribes) ? s.tribes : [];
  const tribeByIdMap = new Map(tribes.map((t) => [t.id, t]));
  const civByIdMap = new Map((s.civs ?? []).map((c) => [c.id, c]));
  const aliveTribesList = tribes.filter((t) => t.alive);
  const nearestTribe = (x: number, y: number, civId: number) => {
    const same = aliveTribesList.filter((t) => t.civId === civId);
    const pool = same.length ? same : aliveTribesList;
    return [...pool].sort((a, b) =>
      distW(a.x, a.y, x, y) - distW(b.x, b.y, x, y))[0];
  };
  const armyIds = new Set((s.armies ?? [])
    .filter((a) => a.size > 0 && a.status !== "demobilizing").map((a) => a.id));
  const shipIds = new Set((s.ships ?? [])
    .filter((sh) => sh.phase !== "wrecked").map((sh) => sh.id));
  const expeditionIds = new Set((s.expeditions ?? [])
    .filter((e) => e.phase === "out" || e.phase === "return").map((e) => e.id));
  for (const p of [...(s.residents ?? []), ...(s.deadResidents ?? [])]) {
    if (ensureAgeQ(p)) changed = true;
  }
  for (const p of s.residents ?? []) {
    if (!(p.n > 0) || !Number.isFinite(p.n)) { p.n = 1; changed = true; }
    const tribe = p.tribeId != null ? tribeByIdMap.get(p.tribeId) : undefined;
    if (p.tribeId != null && (!tribe || !tribe.alive)) {
      const host = nearestTribe(p.x, p.y, p.civId);
      if (host) {
        p.tribeId = host.id; p.civId = host.civId;
        residentLog(p, `${s.year}年，原部落消亡后加入${host.name}。`);
      } else p.tribeId = null;
      changed = true;
    } else if (tribe && tribe.alive && p.civId !== tribe.civId) {
      p.civId = tribe.civId; changed = true;
    }
    if (p.armyId != null && !armyIds.has(p.armyId)) { p.armyId = null; changed = true; }
    if (p.shipId != null && !shipIds.has(p.shipId)) { p.shipId = null; changed = true; }
    if (p.expeditionId != null && !expeditionIds.has(p.expeditionId)) {
      p.expeditionId = null; changed = true;
    }
    if (p.spouseId != null &&
        !(s.residents ?? []).some((q) => q.id === p.spouseId)) {
      p.spouseId = null; changed = true;
    }
  }
  // dead tribes stop trading / fighting / holding office
  for (const t of tribes) {
    if (!t.alive && t.leaderId != null) { t.leaderId = null; changed = true; }
    if (t.alive && t.stateId != null) {
      const nation = (s.states ?? []).find((n) => n.id === t.stateId);
      if (!nation || !nation.alive) { t.stateId = null; changed = true; }
    }
  }
  if (Array.isArray(s.caravans) && s.caravans.length) {
    const kept: Caravan[] = [];
    for (const c of s.caravans) {
      const from = tribeByIdMap.get(c.fromTribe);
      const to = tribeByIdMap.get(c.toTribe);
      if (from?.alive && to?.alive) { kept.push(c); continue; }
      // cargo is real goods: it lands in whichever endpoint still lives
      const host = to?.alive ? to : from?.alive ? from : undefined;
      if (host) {
        for (const [k, v] of Object.entries(c.cargo ?? {})) {
          host.store[k as ResourceKind] += v ?? 0;
        }
      }
      const merchant = (s.residents ?? []).find((p) => p.id === c.merchantId);
      if (merchant && host && merchant.tribeId !== host.id) {
        merchant.tribeId = host.id; merchant.civId = host.civId;
      }
      changed = true;
    }
    s.caravans = kept;
  }
  if (Array.isArray(s.conflicts)) {
    const before = s.conflicts.length;
    s.conflicts = s.conflicts.filter((c) => c.phase === "done" ||
      (tribeByIdMap.get(c.a)?.alive && tribeByIdMap.get(c.b)?.alive));
    if (s.conflicts.length !== before) changed = true;
  }
  if (Array.isArray(s.routes)) {
    const before = s.routes.length;
    s.routes = s.routes.filter((rt) =>
      tribeByIdMap.get(rt.a)?.alive && tribeByIdMap.get(rt.b)?.alive);
    if (s.routes.length !== before) changed = true;
  }
  // dead nations: no tax, no soldiers, no provinces (history remains)
  for (const n of s.states ?? []) {
    if (n.alive) continue;
    for (const a of s.armies ?? []) {
      if (a.nationId === n.id && a.size > 0) {
        for (const p of s.residents ?? []) if (p.armyId === a.id) p.armyId = null;
        a.memberIds = []; a.size = 0; a.status = "demobilizing";
        changed = true;
      }
    }
    for (const prov of s.provinces ?? []) {
      if (prov.nationId === n.id && prov.dissolvedYear == null) {
        prov.dissolvedYear = s.year; changed = true;
      }
    }
    for (const sh of s.ships ?? []) {
      if (sh.nationId === n.id) { sh.nationId = null; changed = true; }
    }
  }
  void civByIdMap;
  return changed;
}

export function ensureResidentLayer(s: WorldState, r?: Rng): boolean {
  ensureAutoFields(s);
  if (Array.isArray(s.residents) && s.residents.length > 0 && Array.isArray(s.tribes)) {
    const changed = ensureSocialLayer(s, r);
    const worldChanged = ensureWorldLayer(s, r);
    const stateChanged = ensureStateLayer(s, r);
    const cultureChanged = ensureCultureLayer(s, cultureCtx(), r);
    const empireChanged = ensureEmpireLayer(s, r);
    const stabilityChanged = ensureStabilityLayer(s);
    return stateChanged || cultureChanged || worldChanged || changed ||
      empireChanged || stabilityChanged;
  }
  const rng = r ?? new Rng(s.rng);
  s.residents = []; s.tribes = []; s.nodes = []; s.deadResidents = s.deadResidents ?? [];
  s.seasonCount = s.seasonCount ?? 0;
  generateNodes(s, rng);
  const alive = s.civs.filter((c) => c.alive);
  // Exact conversion of a pre-resident save: each civilization's people
  // are split across its settlements by their recorded populations and
  // the integers sum to the civilization total — no minimum-tribe
  // inflation. Agent slots are shared out under the global cap.
  const plan: { civ: Civ; city: City; pop: number }[] = [];
  for (const civ of alive) {
    const settlements = civ.cities.length ? civ.cities : [{ id: 0, name: `${civ.name}营地`, x: civ.x, y: civ.y, pop: civ.pop, foundedYear: s.year, capital: true }];
    const pops = allocateExact(Math.round(civ.pop),
      settlements.map((c) => Math.max(0, c.pop)), 0);
    settlements.forEach((city, i) => {
      if ((pops[i] ?? 0) > 0) plan.push({ civ, city, pop: pops[i] as number });
    });
  }
  const totalPopAll = plan.reduce((a, x) => a + x.pop, 0) || 1;
  const agentPlan = allocateExact(
    Math.min(MAX_AGENTS, totalPopAll), plan.map((x) => x.pop), 1);
  plan.forEach(({ civ, city, pop }, planIdx) => {
    {
      const share = pop / Math.max(Math.round(civ.pop), 1);
      const agents = Math.max(1, Math.min(pop, agentPlan[planIdx] ?? 1));
      const tribe = createTribe(s, rng, civ, city.x, city.y, {
        name: plan.filter((x) => x.civ.id === civ.id).length === 1 ? `${civ.name.replace(/部落|氏族|联盟|王国|共和国|帝国|联邦|城邦/g, "")}部落` : undefined,
        cityName: city.name,
      });
      const established = s.year > 3 || civ.tech > 4;
      tribe.store = {
        food: Math.round(civ.food * share),
        water: Math.round(pop * 0.85), wood: Math.round(pop * 0.28),
        stone: Math.round(pop * 0.13), hide: Math.round(pop * 0.06),
        ore: Math.round(pop * (eraOf(civ.tech) >= 2 ? 0.08 : 0.01)),
      };
      tribe.buildings = {
        huts: Math.max(2, Math.ceil(pop / (established ? 8 : 10.5))),
        campfire: 1,
        storage: established ? Math.max(1, Math.ceil(pop / 260)) : 0,
        farms: hasTech(tribe, "agriculture") ? Math.ceil(pop / 55) : 0,
        pens: hasTech(tribe, "domestication") ? Math.ceil(pop / 90) : 0,
      };
      tribe.tools = established ? 46 : 20;
      tribe.clothing = established ? 42 : 16;
      tribe.herd = tribe.buildings.pens * 14;
      seedResidentsForTribe(s, rng, civ, tribe, pop, agents);
    }
  });
  aggregateAll(s);
  ensureSocialLayer(s, rng);
  ensureWorldLayer(s, rng);
  ensureStateLayer(s, rng);
  ensureCultureLayer(s, cultureCtx(), rng);
  ensureEmpireLayer(s, rng);
  ensureStabilityLayer(s);
  if (!r) s.rng = rng.s;
  return true;
}

function aggregateCiv(s: WorldState, civ: Civ) {
  const tribes = s.tribes.filter((t) => t.civId === civ.id && t.alive);
  // every living resident counts exactly once toward their civilization,
  // including wanderers and people serving in armies/ships/expeditions
  const members = s.residents.filter((p) => p.civId === civ.id);
  const pop = tribePopOf(members);
  civ.pop = Math.round(pop * 100) / 100; // exact cents, no float drift
  if (!tribes.length) return;
  civ.food = tribes.reduce((a, t) => a + t.store.food, 0);
  const storeValue = tribes.reduce((a, t) =>
    a + t.store.food * 0.6 + t.store.wood * 0.8 + t.store.stone * 1.1 +
    t.store.hide * 1.6 + t.store.ore * 3.2 + t.tools * 2 + t.buildings.huts * 14 +
    t.buildings.storage * 60 + t.herd * 4, 0);
  const personalValue = members.reduce((a, p) => a + wealthOf(p) * p.n, 0);
  civ.wealth = Math.max(civ.wealth * 0.35, storeValue + personalValue * 0.8);
  const primitive = Math.max(...tribes.map((t) =>
    TECH_DEFS.reduce((a, d) => a + (t.techs[d.id]?.m ?? 0) / 100 * 1.15, 0)));
  civ.tech = Math.max(civ.tech, primitive);
  const advBest = Math.max(0, ...tribes.map((t) =>
    ADV_TECH_DEFS.reduce((a, d) => a + ((t.advTechs?.[d.id]?.m ?? 0) / 100) * d.weight, 0)));
  civ.tech = Math.max(civ.tech, primitive + advBest);
  const main = [...tribes].sort((a, b) =>
    tribePopOf(tribeMembers(s, b.id)) - tribePopOf(tribeMembers(s, a.id)))[0] as Tribe;
  const avgMorale = members.length
    ? members.reduce((a, p) => a + p.morale * p.n, 0) / Math.max(pop, 1) : 55;
  const avgHunger = members.length
    ? members.reduce((a, p) => a + p.hunger * p.n, 0) / Math.max(pop, 1) : 40;
  const avgUnrest = tribes.reduce((a, t) => a + (t.unrest ?? 20), 0) / tribes.length;
  const avgCohesion = tribes.reduce((a, t) => a + (t.culture?.cohesion ?? 50), 0) / tribes.length;
  civ.stability = clamp(avgMorale * 0.82 + (100 - avgHunger) * 0.28 - avgUnrest * 0.22 + avgCohesion * 0.08, 3, 97);
  civ.culture += avgCohesion * 0.0016;
  civ.languageId = main.languageId ?? civ.languageId ?? null;
  {
    let bestRel: number | null = null, bestShare = 0;
    for (const t of tribes) {
      for (const [k, v] of Object.entries(t.religionShares ?? {})) {
        const weighted = v * tribePopOf(tribeMembers(s, t.id));
        if (weighted > bestShare) { bestShare = weighted; bestRel = Number(k); }
      }
    }
    if (bestRel != null) {
      civ.religionId = bestRel;
      const rel = (s.religions ?? []).find((x) => x.id === bestRel);
      if (rel) civ.religion = rel.name;
    }
    const lang = (s.languages ?? []).find((l) => l.id === civ.languageId);
    if (lang) civ.language = lang.name;
  }
  const mainState = (s.states ?? []).find((n) => n.alive && n.id === main.stateId);
  if (mainState) civ.government = POLITY_LABELS[mainState.polity];
  else if (main.gov) civ.government = GOV_LABELS[main.gov];
  const hunters = members.filter((p) => p.age >= 14 && p.age < 58)
    .reduce((a, p) => a + p.n * (0.4 + p.skills.hunt / 90) *
      (p.job === "hunter" ? 1.35 : 1) * (0.85 + (p.pers?.brave ?? 50) / 220), 0);
  civ.military = hunters * (0.16 + eraOf(civ.tech) * 0.05) *
    (1 + Math.max(...tribes.map((t) => t.tools)) / 160);
  civ.peakPop = Math.max(civ.peakPop, civ.pop);
  civ.x = Math.round(main.x); civ.y = Math.round(main.y);
  const land = tribes.reduce((a, t) => a + (t.landCells ?? 0), 0);
  civ.territory = land > 0
    ? clamp(Math.sqrt(land / Math.PI), 3.2, 13)
    : clamp(3 + Math.log10(Math.max(civ.pop, 10)) * 1.9 + tribes.length * 0.55, 3.2, 11);
  civ.cities = tribes.map((t, i) => ({
    id: t.id, name: t.cityName, x: Math.round(t.x), y: Math.round(t.y),
    pop: Math.round(tribePopOf(tribeMembers(s, t.id))),
    foundedYear: t.foundedYear,
    capital: mainState ? mainState.capitalTribeId === t.id : t.id === main.id || i === 0,
    tier: t.urban?.tier ?? 0,
  }));
}
function aggregateAll(s: WorldState) {
  for (const civ of s.civs) if (civ.alive) aggregateCiv(s, civ);
}

function residentLog(p: Resident, text: string) {
  p.log.push(text);
  if (p.log.length > 4) p.log.splice(0, p.log.length - 4);
}

function killResident(s: WorldState, p: Resident, cause: string) {
  noteDeath(s, p.n, cause);
  p.diedYear = s.year;
  onResidentDeath(s, p, cause); // inheritance, grief, figure archive
  residentLog(p, `${s.year}年${seasonName(s.season)}季，${cause}，享年${p.age.toFixed(0)}岁。`);
  const spouse = s.residents.find((q) => q.id === p.spouseId);
  if (spouse) { spouse.spouseId = null; spouse.morale = clamp(spouse.morale - 16, 0, 100); residentLog(spouse, `${s.year}年，伴侣${p.name}${cause}。`); }
  const tribe = s.tribes.find((t) => t.id === p.tribeId);
  if (tribe) {
    tribe.deaths += p.n;
    if (tribe.leaderId === p.id) tribe.leaderId = null;
  }
  s.residents = s.residents.filter((q) => q.id !== p.id);
  if (p.age >= 16 && (p.techs.length >= 3 || p.children >= 3 || (p.fame ?? 0) >= 26)) {
    s.deadResidents.push(p);
    if (s.deadResidents.length > 80) {
      for (const old of s.deadResidents.splice(0, s.deadResidents.length - 80)) {
        pushArchive(s, "人物", `${old.name}档案`,
          `${old.house}${old.name}（${old.bornYear}–${old.diedYear ?? "?"}年，${JOB_LABELS[old.job]}）的人生档案转入永久历史库。${(old.deeds ?? []).join("；")}`,
          { civId: old.civId, tribeId: old.tribeId, residentId: old.id,
            entityKind: "resident", entityId: old.id,
            payload: JSON.stringify(old) });
      }
    }
  }
}

/** Apply a civ-level calamity down to residents / stores / buildings. */
function damageTribe(s: WorldState, r: Rng, tribe: Tribe, severity: number, cause: string): number {
  const members = tribeMembers(s, tribe.id);
  let deaths = 0;
  for (const p of [...members]) {
    const risk = severity * (p.age < 5 || p.age > 62 ? 1.7 : 1) * (1.25 - p.health / 160);
    if (p.n <= 1.01) {
      if (r.chance(clamp(risk, 0, 0.85))) { deaths += p.n; killResident(s, p, cause); continue; }
    } else {
      const lost = p.n * clamp(risk, 0, 0.8);
      const newN = Math.round((p.n - lost) * 100) / 100;
      const actualLost = Math.round((p.n - newN) * 100) / 100;
      deaths += actualLost; noteDeath(s, actualLost, cause);
      tribe.deaths += actualLost;
      p.n = newN;
      if (p.n < 0.5) { killResident(s, p, cause); continue; }
    }
    p.health = clamp(p.health - severity * r.range(18, 46), 2, 100);
    p.morale = clamp(p.morale - severity * 34, 0, 100);
  }
  for (const k of Object.keys(tribe.store) as ResourceKind[]) {
    tribe.store[k] = Math.round(tribe.store[k] * (1 - severity * r.range(0.35, 0.8)));
  }
  tribe.buildings.huts = Math.max(0, Math.floor(tribe.buildings.huts * (1 - severity * 0.55)));
  if (severity > 0.32 && r.chance(0.6)) tribe.buildings.campfire = 0;
  tribe.buildings.storage = Math.max(0, Math.floor(tribe.buildings.storage * (1 - severity * 0.5)));
  tribe.herd = Math.round(tribe.herd * (1 - severity * 0.6));
  tribe.morale = clamp(tribe.morale - severity * 38, 0, 100);
  return deaths;
}
function damageCiv(s: WorldState, r: Rng, civ: Civ, severity: number, cause: string): number {
  let deaths = 0;
  for (const tribe of s.tribes.filter((t) => t.civId === civ.id && t.alive)) {
    deaths += damageTribe(s, r, tribe, severity * r.range(0.55, 1.15), cause);
  }
  aggregateCiv(s, civ);
  return deaths;
}

function storeCapacity(tribe: Tribe, pop: number): Record<ResourceKind, number> {
  const storageBonus = 1 + tribe.buildings.storage * 0.55 + (hasTech(tribe, "storage") ? 0.7 : 0) +
    (hasTech(tribe, "pottery") ? 0.45 : 0) + (tribe.urban?.buildings.granary ?? 0) * 0.5;
  return {
    food: pop * 2.6 * storageBonus + 120,
    water: pop * 1.7 * storageBonus + 80,
    wood: pop * 1.5 + tribe.buildings.storage * 260 + 100,
    stone: pop * 1.1 + tribe.buildings.storage * 220 + 80,
    hide: pop * 0.55 + 60,
    ore: pop * 0.95 + 90,
  };
}
function deposit(tribe: Tribe, pop: number, kind: ResourceKind, amount: number) {
  const cap = storeCapacity(tribe, pop)[kind];
  tribe.store[kind] = Math.min(cap, tribe.store[kind] + amount);
}

/** Resource-node grid index (8x8 buckets, longitude-wrapped), rebuilt
 *  when the node set changes. Amounts/known flags are read live from the
 *  node objects, so depletion and discovery take effect immediately
 *  without rebuilding. */
const NODE_BUCKET = 8;
const nodeIndexCache = new WeakMap<WorldState, {
  count: number; buckets: Map<number, ResourceNode[]>;
}>();
function nodeIndex(s: WorldState) {
  const cached = nodeIndexCache.get(s);
  if (cached && cached.count === s.nodes.length) return cached;
  const buckets = new Map<number, ResourceNode[]>();
  const cols = Math.ceil(W / NODE_BUCKET);
  for (const nd of s.nodes) {
    const key = Math.floor(nd.y / NODE_BUCKET) * cols +
      Math.floor(((nd.x % W) + W) % W / NODE_BUCKET);
    const list = buckets.get(key);
    if (list) list.push(nd); else buckets.set(key, [nd]);
  }
  const entry = { count: s.nodes.length, buckets };
  nodeIndexCache.set(s, entry);
  return entry;
}
function nodesNear(s: WorldState, x: number, y: number, radius: number): ResourceNode[] {
  const { buckets } = nodeIndex(s);
  const cols = Math.ceil(W / NODE_BUCKET);
  const rows = Math.ceil(H / NODE_BUCKET);
  const out: ResourceNode[] = [];
  const bx0 = Math.floor((x - radius) / NODE_BUCKET);
  const bx1 = Math.floor((x + radius) / NODE_BUCKET);
  const by0 = Math.max(0, Math.floor((y - radius) / NODE_BUCKET));
  const by1 = Math.min(rows - 1, Math.floor((y + radius) / NODE_BUCKET));
  const seenBuckets = new Set<number>();
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const wrapped = ((bx % cols) + cols) % cols;
      const key = by * cols + wrapped;
      if (seenBuckets.has(key)) continue;
      seenBuckets.add(key);
      for (const nd of buckets.get(key) ?? []) {
        if (distW(x, y, nd.x, nd.y) <= radius) out.push(nd);
      }
    }
  }
  return out;
}
function nearestNodes(s: WorldState, tribe: Tribe, kind: NodeKind, maxDist: number): ResourceNode[] {
  return nodesNear(s, tribe.x, tribe.y, maxDist)
    .filter((nd) => nd.kind === kind && nd.known && nd.amount > 12)
    .sort((a, b) => distW(tribe.x, tribe.y, a.x, a.y) - distW(tribe.x, tribe.y, b.x, b.y));
}
function localSupply(s: WorldState, x: number, y: number, radius: number): number {
  let score = 0;
  for (const nd of nodesNear(s, x, y, radius)) {
    const w = nd.kind === "food" || nd.kind === "game" || nd.kind === "fish" ? 1
      : nd.kind === "water" ? 0.55 : nd.kind === "wood" ? 0.3 : 0.14;
    score += nd.regen * w * clamp(nd.amount / Math.max(nd.capacity, 1), 0, 1);
  }
  return score;
}

const ACTION_SKILL: Record<ActionKind, SkillKind> = {
  gather: "gather", hunt: "hunt", fish: "fish", water: "gather", wood: "build",
  stone: "craft", ore: "craft", build: "build", craft: "craft", farm: "farm",
  herd: "hunt", explore: "explore", teach: "social", social: "social",
  learn: "social", care: "social", research: "craft", rest: "social", wander: "explore",
  trade: "social", serve: "hunt", sail: "explore",
};
const ACTION_NODE: Partial<Record<ActionKind, NodeKind>> = {
  gather: "food", hunt: "game", fish: "fish", water: "water",
  wood: "wood", stone: "stone", ore: "ore",
};
const ACTION_TECH: Partial<Record<ActionKind, string[]>> = {
  gather: ["agriculture", "storage"], hunt: ["hunting", "domestication", "hideWorking"],
  fish: ["fishing"], water: ["pottery"], wood: ["woodTools", "hut"],
  stone: ["stoneTools"], ore: ["stoneTools"], build: ["hut", "storage", "fire"],
  craft: ["stoneTools", "woodTools", "hideWorking", "pottery", "fire"],
  farm: ["agriculture"], herd: ["domestication"], explore: ["agriculture", "domestication", "language"],
  teach: ["language"], social: ["language"], trade: ["language", "storage"],
};

function gainPractice(s: WorldState, tribe: Tribe, p: Resident, action: ActionKind, amount: number) {
  const skill = ACTION_SKILL[action];
  const learnRate = (p.age < 13 ? 1.7 : p.age > 58 ? 0.55 : 1) *
    (0.78 + (p.pers?.wise ?? 50) / 160 + (p.pers?.curious ?? 50) / 320);
  if (JOB_ACTIONS[p.job ?? "none"]?.includes(action)) {
    p.jobXp = clamp((p.jobXp ?? 0) + 0.85, 0, 100); // professional mastery
  }
  p.skills[skill] = r1(clamp(p.skills[skill] + (100 - p.skills[skill]) * 0.011 * learnRate + 0.14 * learnRate, 1, 98));
  // practice experience feeds the technologies this labour actually exercises;
  // need (winter, hunger, shortage) sharpens invention, comfort dulls it
  const need = 0.75 + (s.season === 3 ? 0.35 : 0) + (p.hunger > 62 ? 0.3 : 0) +
    (tribe.envFx?.hazard ? 0.3 : 0); // environmental pressure sharpens invention
  for (const techId of ACTION_TECH[action] ?? []) {
    const slot = tribe.techs[techId];
    if (!slot) continue;
    const def = TECH_DEFS.find((t) => t.id === techId) as TechDef;
    const prereqMet = def.prereq.every((pre) => hasTech(tribe, pre, 18));
    if (!prereqMet && slot.xp > def.threshold * 0.45) continue; // blocked until foundations exist
    slot.xp += amount * need * 0.85 * (0.4 + p.skills[skill] / 110) * (hasTech(tribe, techId) ? 0.22 : 1);
  }
  // advanced techniques grow from the same labour, once foundations exist
  for (const techId of ACTION_ADV_TECH[action] ?? []) {
    const slot = tribe.advTechs?.[techId];
    if (!slot) continue;
    const def = ADV_TECH_DEFS.find((t) => t.id === techId);
    if (!def || !advPrereqMet(tribe, def)) continue;
    const schoolBonus = 1 + (tribe.urban?.buildings.school ?? 0) * 0.22 +
      (tribe.edu?.academia ?? 0) / 240 + (p.literacy ?? 0) / 320;
    slot.xp += amount * need * 0.34 * (0.4 + p.skills[skill] / 110) *
      (hasAdv(tribe, techId) ? 0.2 : 1) * schoolBonus;
  }
}

function checkTechDiscovery(s: WorldState, tribe: Tribe, members: Resident[]) {
  for (const def of TECH_DEFS) {
    const slot = tribe.techs[def.id];
    if (!slot || slot.m >= 22) continue;
    if (slot.xp < def.threshold) continue;
    if (!def.prereq.every((pre) => hasTech(tribe, pre, 18))) continue;
    // environmental conditions: the discovery must be physically possible here
    if (def.id === "fishing" && !nearestNodes(s, tribe, "fish", 9).length) continue;
    if (def.id === "pottery" && tribe.buildings.campfire === 0) continue;
    if (def.id === "agriculture" && !nearestNodes(s, tribe, "food", 8).length) continue;
    if (def.id === "domestication" && !nearestNodes(s, tribe, "game", 9).length) continue;
    if (def.id === "fire" && tribe.buildings.campfire === 0 && tribe.store.wood < 12) continue;
    const practitioners = members.filter((p) => p.age >= 13);
    const discoverer = [...practitioners].sort((a, b) =>
      (b.skills[def.domain] + (b.pers?.curious ?? 50) * 0.34 + (b.pers?.wise ?? 50) * 0.22) -
      (a.skills[def.domain] + (a.pers?.curious ?? 50) * 0.34 + (a.pers?.wise ?? 50) * 0.22))[0];
    slot.m = 26;
    if (discoverer) {
      if (!discoverer.techs.includes(def.id)) discoverer.techs.push(def.id);
      residentLog(discoverer, `${s.year}年，在反复实践中摸索出了「${def.name}」。`);
      discoverer.morale = clamp(discoverer.morale + 18, 0, 100);
      discoverer.fame = clamp((discoverer.fame ?? 0) + 14 * (1 - (discoverer.fame ?? 0) / 135), 0, 100);
      addDeed(discoverer, `${s.year}年发明${def.name}`);
      addMem(discoverer, `${s.year}年摸索出${def.name}，族人开始向我请教`);
      discoverer.notable = true;
      const inventions = (discoverer.deeds ?? []).filter((d) => d.includes("发明")).length;
      if (inventions >= 2 && !discoverer.title) discoverer.title = "发明家";
      // a life-changing technique reshapes the tribe's calendar
      if (def.id === "fire" && tribe.culture && tribe.culture.festival !== "火种节") {
        tribe.culture.festival = "火种节"; tribe.culture.festivalSeason = 3;
        tribe.culture.festivalOrigin = "为纪念火种被保存下来的那个冬天";
      }
      if (def.id === "agriculture" && tribe.culture && tribe.culture.festival !== "丰收节") {
        tribe.culture.festival = "丰收节"; tribe.culture.festivalSeason = 2;
        tribe.culture.festivalOrigin = "第一块田地迎来收获之后";
      }
    }
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (civ && !civ.inventions.includes(def.name)) civ.inventions.push(def.name);
    addEvent(s, "科技", `${tribe.name}发明了${def.name}`,
      `${discoverer ? `${discoverer.name}（${SKILL_LABELS[def.domain]}${discoverer.skills[def.domain].toFixed(0)}）` : "族中的匠人"}` +
      `在长期劳动中积累经验，终于掌握${def.name}。${def.desc}技艺将通过传授在族中扩散。`,
      tribe.civId);
    tribe.morale = clamp(tribe.morale + 6, 0, 100);
  }
  // mastery follows how many adults actually know the tech; knowledge can be lost
  const adults = members.filter((p) => p.age >= 13);
  for (const def of TECH_DEFS) {
    const slot = tribe.techs[def.id];
    if (!slot) continue;
    const knowers = adults.filter((p) => p.techs.includes(def.id)).length;
    if (slot.m >= 22) {
      const target = adults.length ? clamp(30 + (knowers / adults.length) * 70, 30, 100) : slot.m;
      slot.m = r1(slot.m + (target - slot.m) * 0.4);
      if (knowers === 0) {
        // written / carved records (language + pottery) slow knowledge loss
        slot.m = r1(slot.m - (hasTech(tribe, "language") && hasTech(tribe, "pottery") ? 3.2 : 7));
        if (slot.m < 12) {
          slot.m = 0; slot.xp = def.threshold * 0.35;
          addEvent(s, "科技", `${tribe.name}失传了${def.name}`,
            `最后掌握${def.name}的族人离世，传承中断。族人只能在劳动中重新摸索。`, tribe.civId);
        }
      }
    }
  }
  checkAdvTechDiscovery(s, tribe, members);
}

export function housingCapacity(tribe: Tribe): number {
  const per = hasTech(tribe, "hut") ? 7.5 : 6;
  return tribe.buildings.huts * per +
    (tribe.urban?.buildings.housing ?? 0) * 16 +
    (tribe.settlements ?? []).reduce((a, st) =>
      a + st.huts * per + (st.buildings?.housing ?? 0) * 16, 0);
}
function chooseProject(tribe: Tribe, pop: number): { kind: string; needed: number; cost: Partial<Store> } | null {
  const housingCap = housingCapacity(tribe);
  if (tribe.buildings.campfire === 0) return { kind: "篝火", needed: 26, cost: { wood: 26, stone: 8 } };
  if (housingCap < pop * 1.02) return { kind: "茅屋", needed: 26, cost: { wood: 15, stone: 3, hide: 1 } };
  if (hasTech(tribe, "storage") && tribe.buildings.storage < Math.ceil(pop / 240)) {
    return { kind: "储藏室", needed: 44, cost: { wood: 26, stone: 10 } };
  }
  if (hasTech(tribe, "agriculture") && tribe.buildings.farms < Math.ceil(pop / 40)) {
    return { kind: "农田", needed: 34, cost: { wood: 8 } };
  }
  if (hasTech(tribe, "domestication") && tribe.buildings.pens < Math.ceil(pop / 85)) {
    return { kind: "畜栏", needed: 36, cost: { wood: 22, hide: 2 } };
  }
  if (housingCap < pop * 1.2) return { kind: "茅屋", needed: 26, cost: { wood: 15, stone: 3, hide: 1 } };
  return null;
}

/** Representation bookkeeping for the agent cap (population is conserved):
 *  two elder households in one tribe merge into a single agent, freeing a
 *  slot so a newborn can exist as its own young agent instead of being
 *  absorbed into an ageing household. Without this the agent pool ages
 *  as a whole, the fertile share collapses, and population spirals down
 *  even with full granaries. */
function freeAgentSlot(s: WorldState, tribe: Tribe): boolean {
  const elders = s.residents
    .filter((q) => q.tribeId === tribe.id && q.age >= 62 && q.id !== tribe.leaderId &&
      !q.notable && (q.fame ?? 0) < 30)
    .sort((a, b) => b.age - a.age);
  const keep = elders[0], drop = elders[1];
  if (!keep || !drop) return false;
  const totalN = keep.n + drop.n;
  setMergedAge(keep, drop);
  keep.health = r1((keep.health * keep.n + drop.health * drop.n) / totalN);
  keep.n = Math.round(totalN * 100) / 100;
  if (keep.stash && drop.stash) {
    for (const k of Object.keys(keep.stash) as ResourceKind[]) {
      keep.stash[k] = r1(keep.stash[k] + drop.stash[k]);
    }
  }
  keep.goods = r1((keep.goods ?? 0) + (drop.goods ?? 0));
  keep.children += drop.children;
  for (const q of s.residents) {
    if (q.spouseId === drop.id) q.spouseId = q.id === keep.id ? null : keep.id;
    if (q.mentorId === drop.id) q.mentorId = keep.id;
    if (q.pregBy === drop.id) q.pregBy = keep.id;
  }
  if (keep.spouseId === drop.id) keep.spouseId = null;
  s.residents = s.residents.filter((q) => q.id !== drop.id);
  return true;
}

/** A multi-person household agent contains several generations. When its
 *  head is older and the household is large, the grown children set up
 *  their own household: a young-adult agent splits off with its share of
 *  people and property. Population and goods are conserved; what changes
 *  is that the young generation becomes visible to marriage, work and
 *  childbearing instead of ageing inside a parent's record. */
function householdFission(s: WorldState, r: Rng, tribe: Tribe, members: Resident[]) {
  if (s.season !== 0) return; // once a year, in spring
  let split = 0;
  for (const p of [...members]) {
    if (split >= 5 || s.residents.length >= MAX_AGENTS) break;
    if (p.n < 3.4 || p.age < 48 || p.preg > 0) continue;
    if (!r.chance(p.age >= 58 ? 0.7 : 0.4)) continue;
    const youngN = Math.max(1, Math.floor(p.n * r.range(0.38, 0.52)));
    if (p.n - youngN < 1) continue;
    const young = makeResident(s, r, tribe.civId, tribe.id, tribe.x, tribe.y,
      r.range(20, 31), youngN, [p]);
    young.techs = [...p.techs];
    young.house = p.house;
    young.hunger = p.hunger; young.morale = clamp(p.morale + r.range(-4, 8), 0, 100);
    young.health = clamp(66 + p.health * 0.3, 45, 98);
    if (p.stash && young.stash) {
      const share = youngN / p.n;
      for (const k of Object.keys(p.stash) as ResourceKind[]) {
        const moved = r1(p.stash[k] * share);
        p.stash[k] = r1(p.stash[k] - moved);
        young.stash[k] = r1(young.stash[k] + moved);
      }
    }
    young.goods = r1((p.goods ?? 0) * (youngN / p.n));
    p.goods = r1((p.goods ?? 0) - young.goods);
    p.n = Math.round((p.n - youngN) * 100) / 100;
    setBond(s, young, p, "kin", 58, `${s.year}年分家自立`);
    residentLog(p, `${s.year}年，家中年轻一代分家自立，${young.name}另起炉灶。`);
    residentLog(young, `${s.year}年，从${p.name}家中分出，自立门户。`);
    split++;
  }
}

function tickTribeSeason(s: WorldState, r: Rng, tribe: Tribe) {
  const members = tribeMembers(s, tribe.id);
  const pop = tribePopOf(members);
  if (!members.length || pop <= 0) {
    if (tribe.alive) {
      tribe.alive = false;
      addEvent(s, "部落", `${tribe.name}消亡了`,
        `${tribe.name}的最后一名居民离世，营地${tribe.cityName}只剩熄灭的篝火与空茅屋。`, tribe.civId);
    }
    return;
  }
  const civ = s.civs.find((c) => c.id === tribe.civId);
  const season = s.season;
  const winter = season === 3;
  const radius = 9 + tribe.explored / 260 + (knownTechCount(tribe) >= 6 ? 2 : 0);
  const nodesByKind = {} as Record<NodeKind, ResourceNode[]>;
  for (const kind of Object.keys(NODE_SPEC) as NodeKind[]) {
    nodesByKind[kind] = nearestNodes(s, tribe, kind, radius + 5);
  }
  const housingCap = housingCapacity(tribe);
  const foodTarget = pop * (winter ? 2.5 : season === 2 ? 2.1 : 1.55) *
    (1 + (tribe.stockpile ?? 0)); // storing against a foreseen hazard / winter
  const waterTarget = pop * 1.15;
  const foodDef = clamp(1 - tribe.store.food / Math.max(foodTarget, 1), 0, 1);
  const waterDef = clamp(1 - tribe.store.water / Math.max(waterTarget, 1), 0, 1);
  const project = chooseProject(tribe, pop);
  const localFood = localSupply(s, tribe.x, tribe.y, 8);
  const scarcity = clamp(1 - localFood / Math.max(pop * 0.62, 1), 0, 1);

  // ---- dynamic labour allocation from real needs ----
  const foodSatiety = clamp(1.18 - tribe.store.food / Math.max(foodTarget, 1), 0.38, 1.18);
  const weights: Partial<Record<ActionKind, number>> = {
    gather: nodesByKind.food.length ? (0.95 + foodDef * 5.2) * foodSatiety * ([1.1, 1.25, 1.35, 0.5][season] as number) : 0,
    hunt: nodesByKind.game.length ? (0.85 + foodDef * 3.8) * foodSatiety * (winter ? 1.15 : 1) : 0,
    fish: nodesByKind.fish.length ? (0.75 + foodDef * 3.6) * foodSatiety : 0,
    water: nodesByKind.water.length ? 0.22 + waterDef * 4.2 : 0.2,
    wood: nodesByKind.wood.length ? 0.32 + (project ? 0.85 : 0.22) + (winter ? 0.55 : 0) : 0,
    stone: nodesByKind.stone.length ? 0.2 + (project ? 0.45 : 0.12) : 0,
    ore: nodesByKind.ore.length && (hasTech(tribe, "stoneTools") || eraOf(civ?.tech ?? 0) >= 2)
      ? 0.34 + (hasAdv(tribe, "bronze") || (tribe.advTechs?.bronze?.xp ?? 0) > 1200 ? 0.85 : 0) +
        (tribe.stateId != null ? 0.45 : 0) + (tribe.urban?.project?.kind === "wall" ? 0.2 : 0) : 0,
    build: project || tribe.urban?.project
      ? 0.95 + clamp(1 - housingCap / Math.max(pop, 1), 0, 1) * 1.25 +
        (tribe.urban?.project?.phase === "build" ? 0.8 : 0) : 0.1,
    craft: tribe.tools < 78 || tribe.clothing < 70 ? 0.85 : 0.3 +
      (tribe.urban?.buildings.workshop ?? 0) * 0.35,
    farm: hasTech(tribe, "agriculture") && tribe.buildings.farms > 0 && season !== 3 ? 1.75 + foodDef * 1.9 : 0,
    herd: hasTech(tribe, "domestication") && tribe.buildings.pens > 0 ? 0.8 : 0,
    explore: 0.42 + scarcity * 1.5 + members.filter((p) => (p.pers?.curious ?? 0) > 68).length / Math.max(members.length, 1) * 0.5,
    teach: knownTechCount(tribe) > 0 ? 0.42 + (tribe.culture?.cohesion ?? 50) / 320 : 0.1,
    social: 0.52 + (tribe.culture?.cohesion ?? 50) / 260,
    care: members.filter((p) => p.sick > 0).length > 2 ? 0.55 : 0.12,
    research: knownTechCount(tribe) >= 9
      ? 0.3 + eraOf(civ?.tech ?? 0) * 0.08 + (tribe.urban?.buildings.school ?? 0) * 0.55 +
0 : 0,
    trade: 0,
  };
  const workers = members.filter((p) => p.age >= 13);
  const infants = members.filter((p) => p.age < 2).reduce((a, p) => a + p.n, 0);
  const sickCount = members.filter((p) => p.sick > 0).reduce((a, p) => a + p.n, 0);
  const careQuota = Math.ceil(infants / 7 + sickCount / 5);
  const totalWeight = Object.values(weights).reduce((a, b) => a + (b ?? 0), 0) || 1;
  const quota = {} as Record<ActionKind, number>;
  for (const k of Object.keys(weights) as ActionKind[]) {
    quota[k] = Math.round(((weights[k] ?? 0) / totalWeight) * Math.max(0, workers.length - careQuota));
  }
  // individual choice within the tribe's needs: skill, traits, body state
  const shuffled = r.shuffle([...workers]);
  let careLeft = careQuota;
  const assignment = new Map<number, ActionKind>();
  for (const p of shuffled) {
    if (p.sick > 0 || p.health < 34 || p.energy < ((p.pers?.diligent ?? 50) > 72 ? 8 : 16) || (p.preg === 1)) {
      assignment.set(p.id, p.sick > 0 || p.health < 34 ? "rest" : "care");
      continue;
    }
    if (careLeft > 0 && (p.children > 0 || p.traits.includes("仁慈")) && r.chance(0.55)) {
      assignment.set(p.id, "care"); careLeft--; continue;
    }
    let best: ActionKind = "social", bestScore = -1;
    const anyQuota = (Object.keys(quota) as ActionKind[]).some((k) => (quota[k] ?? 0) > 0);
    for (const k of Object.keys(quota) as ActionKind[]) {
      if (anyQuota && (quota[k] ?? 0) <= 0) continue;
      if (!anyQuota && (weights[k] ?? 0) <= 0) continue;
      if (p.age >= 58 && ["hunt", "stone", "ore", "wood"].includes(k)) continue;
      const skill = p.skills[ACTION_SKILL[k]];
      let score = (0.45 + skill / 62) * r.range(0.72, 1.3);
      if (p.traits.includes("好奇") && k === "explore") score *= 1.65;
      if (p.traits.includes("勇敢") && k === "hunt") score *= 1.45;
      if (p.traits.includes("沉思") && (k === "craft" || k === "research" || k === "teach")) score *= 1.45;
      if (p.traits.includes("温和") && (k === "care" || k === "teach" || k === "social")) score *= 1.4;
      if (p.traits.includes("坚韧") && ["gather", "wood", "stone", "build"].includes(k)) score *= 1.3;
      if (p.hunger > 66 && ["gather", "hunt", "fish"].includes(k)) score *= 1.5;
      if (p.energy < 38 && ["rest", "social", "teach", "craft"].includes(k)) score *= 1.6;
      // personality is a real decision weight, not a label
      const pers = p.pers ?? ({} as Record<PersKey, number>);
      if (k === "hunt" || k === "explore" || k === "ore") score *= 0.72 + (pers.brave ?? 50) / 95;
      if (k === "explore" || k === "research" || k === "learn") score *= 0.7 + (pers.curious ?? 50) / 88;
      if (["gather", "farm", "wood", "build", "stone"].includes(k)) score *= 0.74 + (pers.diligent ?? 50) / 105;
      if (k === "craft" || k === "ore" || k === "hunt") score *= 0.82 + (pers.greedy ?? 50) / 150;
      if (k === "teach" || k === "care" || k === "social" || k === "build") score *= 0.78 + (pers.loyal ?? 50) / 120;
      if (k === "teach" || k === "research" || k === "craft") score *= 0.76 + (pers.wise ?? 50) / 115;
      if (k === "explore" || k === "hunt" || k === "research") score *= 0.86 + (pers.ambitious ?? 50) / 190;
      if (k === "care" && p.job === "healer") score *= 2.1;
      // profession: people gravitate to the work they have mastered
      if (JOB_ACTIONS[p.job ?? "none"]?.includes(k)) score *= 1.55 + (p.jobXp ?? 0) / 130;
      // work beside a loved one when possible
      if (p.spouseId != null && assignment.get(p.spouseId) === k) score *= 1.22;
      const friendHere = (p.bonds ?? []).some((b) => b.v > 42 && assignment.get(b.id) === k);
      if (friendHere) score *= 1.12;
      if (score > bestScore) { bestScore = score; best = k; }
    }
    quota[best] = (quota[best] ?? 0) - 1;
    assignment.set(p.id, best);
  }
  for (const p of members.filter((q) => q.age < 13)) {
    assignment.set(p.id, p.age < 2 ? "rest" : r.chance(0.86) ? "learn" : "social");
  }
  for (const caravan of s.caravans ?? []) {
    if (caravan.fromTribe !== tribe.id || caravan.merchantId == null) continue;
    if (members.some((p) => p.id === caravan.merchantId)) {
      assignment.set(caravan.merchantId, "trade");
    }
  }
  // soldiers, sailors and expedition members are withdrawn from
  // civilian labour: their quota slot is spent, production really falls
  for (const p of members) {
    if (p.armyId) assignment.set(p.id, "serve");
    else if (p.shipId) assignment.set(p.id, "sail");
    else if (p.expeditionId) assignment.set(p.id, "explore");
  }
  tribe.labor = {};
  for (const kind of assignment.values()) tribe.labor[kind] = (tribe.labor[kind] ?? 0) + 1;

  // ---- execute labour: resources only from depleting real nodes ----
  const toolBonus = 1 + tribe.tools / 240 + (hasTech(tribe, "stoneTools") ? 0.14 : 0) +
    (hasTech(tribe, "woodTools") ? 0.1 : 0);
  const seasonYield: Record<string, number[]> = {
    gather: [1.08, 1.28, 1.32, 0.42], hunt: [1, 1.08, 1.14, 0.78],
    fish: [1.05, 1.18, 1.1, 0.62], wood: [1, 1, 1, 0.82],
    stone: [1, 1, 1, 0.85], ore: [1, 1, 1, 0.85], water: [1.05, 1.1, 1, 0.8],
  };
  let buildProgress = 0;
  let researchPoints = 0;
  const nodeUse = new Map<number, number>();
  for (const p of members) {
    const action = assignment.get(p.id) ?? "rest";
    const skill = p.skills[ACTION_SKILL[action]];
    const bodyFactor = clamp(p.health / 92, 0.25, 1.08) * clamp(0.45 + p.energy / 110, 0.5, 1.25);
    let eff = (0.5 + skill / 72) * bodyFactor * toolBonus * p.n *
      (0.86 + (p.pers?.diligent ?? 50) / 240);
    if (JOB_ACTIONS[p.job ?? "none"]?.includes(action)) {
      eff *= 1.1 + Math.min(p.jobXp ?? 0, 80) / 320; // specialists produce more
    }
    if (action === "hunt" && tribe.culture?.tabooId === "noYoungGame") eff *= 0.92;
    if (action === "farm" && tribe.culture?.tabooId === "saveSeed") eff *= 1.07;
    let tx = tribe.x + r.range(-0.9, 0.9), ty = tribe.y + r.range(-0.9, 0.9);
    let nodeId: number | null = null;
    const nodeKind = ACTION_NODE[action];
    if (nodeKind) {
      const candidates = nodesByKind[nodeKind].filter((nd) => nd.amount - (nodeUse.get(nd.id) ?? 0) > 4);
      const node = candidates[0] ?? nodesByKind[nodeKind][0];
      if (node) {
        nodeId = node.id;
        tx = node.x + r.range(-0.4, 0.4); ty = node.y + r.range(-0.4, 0.4);
        const dist = distW(tribe.x, tribe.y, node.x, node.y);
        const travel = clamp(1 - dist * 0.045, 0.42, 1);
        const abundance = clamp(node.amount / Math.max(node.capacity, 1) * 1.5, 0.18, 1);
        const base: Partial<Record<ActionKind, number>> = {
          gather: 8.2, hunt: 9.4, fish: 8.8, water: 15, wood: 6.4, stone: 3.9, ore: 2.2,
        };
        let yieldAmt = (base[action] ?? 5) * eff * travel * abundance *
          ((seasonYield[action]?.[season] ?? 1)) * r.range(0.78, 1.24) *
          (tribe.envFx?.yieldMul ?? 1); // drought / flood / fire bite here
        if (action === "hunt" && hasTech(tribe, "hunting")) yieldAmt *= 1.28;
        if (action === "fish" && hasTech(tribe, "fishing")) yieldAmt *= 1.26;
        if (action === "gather" && hasTech(tribe, "agriculture")) yieldAmt *= 1.1;
        yieldAmt = Math.min(yieldAmt, Math.max(0, node.amount - (nodeUse.get(node.id) ?? 0)));
        nodeUse.set(node.id, (nodeUse.get(node.id) ?? 0) + yieldAmt);
        node.amount = Math.max(0, node.amount - yieldAmt);
        // carrying home: hide clothing / storage knowledge reduces loss on long hauls
        const carry = clamp(1 - dist * 0.012 + (hasTech(tribe, "hideWorking") ? 0.06 : 0), 0.72, 1);
        const delivered = yieldAmt * carry;
        // distribution regime + character decide the private share; the
        // remainder enters the public store. Nothing is created or lost.
        const share = privateShare(tribe, p, skill);
        const keep = (kind: ResourceKind, amt: number) => {
          noteProduced(s, kind, amt);
          deposit(tribe, pop, kind, amt * (1 - share));
          if (p.stash) p.stash[kind] = r1(p.stash[kind] + amt * share);
        };
        if (action === "gather" || action === "fish") keep("food", delivered);
        else if (action === "hunt") { keep("food", delivered); keep("hide", delivered * 0.17); }
        else if (action === "water") keep("water", delivered);
        else if (action === "wood") keep("wood", delivered);
        else if (action === "stone") keep("stone", delivered);
        else if (action === "ore") keep("ore", delivered);
        if (action === "hunt" && r.chance(0.012 * (winter ? 1.6 : 1) * (1.25 - (p.pers?.brave ?? 50) / 130))) {
          p.health = clamp(p.health - r.range(14, 34), 2, 100);
          residentLog(p, `${s.year}年${seasonName(season)}季，狩猎时受伤。`);
        }
        p.energy = clamp(p.energy - (11 + dist * 2.4), 0, 100);
      } else {
        // nothing left nearby: push the search outward instead of idling
        assignment.set(p.id, "explore");
        tribe.labor.explore = (tribe.labor.explore ?? 0) + 1;
        tx = tribe.x + r.range(-radius, radius); ty = clamp(tribe.y + r.range(-radius, radius), 2, H - 3);
        tribe.explored += 1;
        p.energy = clamp(p.energy - 17, 0, 100);
      }
    } else if (action === "build") {
      buildProgress += 2.6 * eff * (hasTech(tribe, "hut") ? 1.25 : 1);
      p.energy = clamp(p.energy - 15, 0, 100);
    } else if (action === "craft") {
      // tools & clothing are made from real materials
      const useStone = Math.min(tribe.store.stone, 0.55 * p.n);
      const useWood = Math.min(tribe.store.wood, 0.7 * p.n);
      const useHide = Math.min(tribe.store.hide, 0.4 * p.n);
      const useOre = hasAdv(tribe, "bronze")
        ? Math.min(tribe.store.ore, 0.34 * p.n) : 0;
      tribe.store.stone -= useStone; tribe.store.wood -= useWood; tribe.store.hide -= useHide;
      tribe.store.ore -= useOre;
      noteConsumed(s, "stone", useStone); noteConsumed(s, "wood", useWood);
      noteConsumed(s, "hide", useHide); noteConsumed(s, "ore", useOre);
      const made = (useStone + useWood + useOre * 2.1) * (0.5 + skill / 90);
      tribe.tools = clamp(tribe.tools + made * 0.85, 0, 100);
      tribe.clothing = clamp(tribe.clothing + useHide * (hasTech(tribe, "hideWorking") ? 2.6 : 1.1), 0, 100);
      // part of the artisan's output becomes personal valuables (beads,
      // fine tools) that can be exchanged or inherited
      p.goods = r1((p.goods ?? 0) + (useHide * 0.16 + made * 0.1) *
        (0.5 + (p.pers?.greedy ?? 50) / 90) * (p.job === "artisan" ? 1.5 : 0.7));
      p.energy = clamp(p.energy - 10, 0, 100);
    } else if (action === "farm") {
      const plots = tribe.buildings.farms +
        (tribe.settlements ?? []).reduce((a, st) => a + st.farms, 0);
      if (season === 2) { // autumn harvest, seed kept back
        const harvest = Math.max(0, Math.min(plots * 41, 12 * eff * r.range(0.8, 1.25)) *
          (0.7 + s.climate * 0.18) * (tribe.envFx?.farmMul ?? 1) *
          (hasAdv(tribe, "irrigation") ? 1.3 : 1) * (hasAdv(tribe, "iron") ? 1.14 : 1) *
          (hasAdv(tribe, "astronomy") ? 1.08 : 1) *
          (hasAdv(tribe, "cropRotation") ? 1.22 : 1) *
          (hasAdv(tribe, "watermill") ? 1.1 : 1) *
          (hasAdv(tribe, "windmill") ? 1.07 : 1) *
          (1 + (tribe.irrigationBonus ?? 0)));
        const fShare = privateShare(tribe, p, skill);
        noteProduced(s, "food", harvest);
        deposit(tribe, pop, "food", harvest * (1 - fShare));
        if (p.stash) p.stash.food = r1(p.stash.food + harvest * fShare);
      } else if (season === 0) {
        const seed = Math.min(tribe.store.food, plots * 0.55);
        tribe.store.food -= seed; // seed grain
        noteConsumed(s, "food", seed);
      }
      tx = tribe.x + r.range(-2.4, 2.4); ty = tribe.y + r.range(-2.4, 2.4);
      p.energy = clamp(p.energy - 13, 0, 100);
    } else if (action === "herd") {
      tribe.herd = clamp(tribe.herd + eff * 0.55, 0, tribe.buildings.pens * 42);
      const offtake = Math.min(tribe.herd * 0.16, 4.6 * eff);
      tribe.herd -= offtake * 0.55;
      const hShare = privateShare(tribe, p, skill);
      noteProduced(s, "food", offtake * 1.7);
      noteProduced(s, "hide", offtake * 0.3);
      deposit(tribe, pop, "food", offtake * 1.7 * (1 - hShare));
      deposit(tribe, pop, "hide", offtake * 0.3 * (1 - hShare));
      if (p.stash) {
        p.stash.food = r1(p.stash.food + offtake * 1.7 * hShare);
        p.stash.hide = r1(p.stash.hide + offtake * 0.3 * hShare);
      }
      tx = tribe.x + r.range(-2.8, 2.8); ty = tribe.y + r.range(-2.8, 2.8);
      p.energy = clamp(p.energy - 11, 0, 100);
    } else if (action === "explore") {
      const reach = radius + scarcity * 7;
      const angle = r.range(0, Math.PI * 2);
      tx = ((tribe.x + Math.cos(angle) * r.range(3, reach)) % W + W) % W;
      ty = clamp(tribe.y + Math.sin(angle) * r.range(2, reach * 0.7), 2, H - 3);
      tribe.explored += 1.6;
      let found = 0;
      for (const nd of s.nodes) {
        if (!nd.known && distW(tx, ty, nd.x, nd.y) <= 2.6) { nd.known = true; found++; }
      }
      if (found > 0 && r.chance(0.3)) {
        residentLog(p, `${s.year}年${seasonName(season)}季，探索时发现了新的资源点。`);
      }
      for (const ruin of s.ruins) {
        if (!ruin.discovered && distW(tx, ty, ruin.x, ruin.y) <= 2.2 && r.chance(0.16)) {
          ruin.discovered = true; ruin.discoveredYear = s.year;
          s.discoveries.push(`${ruin.name}（${s.year}年 · ${tribe.name}的${p.name}）`);
          residentLog(p, `${s.year}年，探索时发现了${ruin.name}。`);
          p.fame = clamp((p.fame ?? 0) + 16, 0, 100);
          addDeed(p, `${s.year}年发现${ruin.name}`);
          addMem(p, `${s.year}年在荒野中发现了${ruin.name}`);
          if (civ) { civ.culture += 8; civ.faith = clamp(civ.faith + 9, 0, 100); }
          addEvent(s, "发现", `${p.name}发现了${ruin.name}`,
            `${tribe.name}的探索者${p.name}在荒野中撞见了不属于这个时代的痕迹。族人围着篝火谈论了一整夜。`, tribe.civId);
        }
      }
      p.energy = clamp(p.energy - 18, 0, 100);
    } else if (action === "teach") {
      const known = [...TECH_DEFS.filter((d) => hasTech(tribe, d.id) && p.techs.includes(d.id)),
        ...ADV_TECH_DEFS.filter((d) => hasAdv(tribe, d.id) && p.techs.includes(d.id))];
      const learners = members.filter((q) => q.age >= 6 && q.id !== p.id);
      const apprentices = learners.filter((q) => q.mentorId === p.id);
      for (let i = 0; i < 5 && known.length && learners.length; i++) {
        const def = r.pick(known);
        const learner = apprentices.length && r.chance(0.72) ? r.pick(apprentices) : r.pick(learners);
        const isApprentice = learner.mentorId === p.id;
        if (!learner.techs.includes(def.id) && r.chance(0.5 + skill / 240 +
            (hasTech(tribe, "language") ? 0.2 : 0) + (isApprentice ? 0.22 : 0) +
            ((p.pers?.wise ?? 50) - 50) / 400)) {
          learner.techs.push(def.id);
          if (isApprentice) addMem(learner, `${s.year}年，师父${p.name}教会了我${def.name}`);
        }
        const dk = def.domain;
        learner.skills[dk] = r1(clamp(learner.skills[dk] +
          (p.skills[dk] - learner.skills[dk]) * (isApprentice ? 0.1 : 0.05) + 0.3, 1, 98));
        if (i === 0) setBond(s, p, learner, "trust", isApprentice ? 5 : 2.5,
          `${s.year}年传授技艺`);
      }
      if ((p.pers?.wise ?? 50) > 62) p.fame = clamp((p.fame ?? 0) + 0.13, 0, 100);
      p.energy = clamp(p.energy - 7, 0, 100);
    } else if (action === "learn") {
      // children learn by watching the tribe's practitioners
      const adults = members.filter((q) => q.age >= 16);
      if (adults.length) {
        const ownMentor = adults.find((q) => q.id === p.mentorId);
        const mentor = ownMentor ?? r.pick(adults);
        for (const k of SKILLS) {
          p.skills[k] = r1(clamp(p.skills[k] + Math.max(0, mentor.skills[k] - p.skills[k]) * 0.045, 1, 98));
        }
        for (const techId of mentor.techs) {
          if (!p.techs.includes(techId) && r.chance(0.09 + (hasTech(tribe, "language") ? 0.06 : 0))) {
            p.techs.push(techId);
          }
        }
      }
      p.energy = clamp(p.energy + 6, 0, 100);
    } else if (action === "social") {
      p.morale = clamp(p.morale + r.range(3, 9), 0, 100);
      if (!p.spouseId && p.age >= 16 && p.age <= 48 && r.chance(0.2)) {
        // partners are chosen by existing affinity, character fit and means
        const candidates = members.filter((q) => q.id !== p.id && !q.spouseId &&
          q.sex !== p.sex && q.age >= 16 && q.age <= 48 && Math.abs(q.age - p.age) < 16 &&
          !p.parentIds.includes(q.id) && !q.parentIds.includes(p.id));
        // scores precomputed once: a comparator drawing RNG would
        // consume a nondeterministic number of draws and break seeds
        const fitScore = new Map(candidates.map((q) => [q.id,
          (p.bonds?.find((x) => x.id === q.id)?.v ?? 0) * 1.4 +
          (100 - Math.abs((p.pers?.loyal ?? 50) - (q.pers?.loyal ?? 50))) * 0.3 +
          wealthOf(q) * 0.35 + q.morale * 0.2 + r.range(0, 22)]));
        const partner = candidates.sort((a, b) =>
          (fitScore.get(b.id) ?? 0) - (fitScore.get(a.id) ?? 0))[0];
        if (partner) {
          p.spouseId = partner.id; partner.spouseId = p.id;
          setBond(s, p, partner, "love", 46, `${s.year}年结为伴侣`);
          addMem(p, `${s.year}年与${partner.name}结为伴侣`);
          addMem(partner, `${s.year}年与${p.name}结为伴侣`);
          residentLog(p, `${s.year}年，与${partner.name}结为伴侣。`);
          residentLog(partner, `${s.year}年，与${p.name}结为伴侣。`);
          // wedding exchange: both households pool part of their property
          if (p.stash && partner.stash) {
            for (const k of ["food", "hide"] as ResourceKind[]) {
              const pooled = (p.stash[k] + partner.stash[k]) * 0.3;
              p.stash[k] = r1(p.stash[k] * 0.7 + pooled / 2);
              partner.stash[k] = r1(partner.stash[k] * 0.7 + pooled / 2);
            }
          }
          if (r.chance(0.1) || (p.fame ?? 0) > 34 || (partner.fame ?? 0) > 34) {
            addEvent(s, "社会", `${p.name}与${partner.name}组建家庭`,
              `${tribe.name}的篝火旁多了一对伴侣（${p.house}与${partner.house}联姻），两家交换了兽皮与食物，族人分享歌声。`, tribe.civId);
          }
        }
      }
      p.energy = clamp(p.energy - 4, 0, 100);
    } else if (action === "care") {
      p.morale = clamp(p.morale + 2, 0, 100);
      p.energy = clamp(p.energy - 6, 0, 100);
    } else if (action === "research") {
      researchPoints += eff * (0.3 + skill / 150);
      p.energy = clamp(p.energy - 9, 0, 100);
    } else if (action === "trade") {
      const caravan = (s.caravans ?? []).find((c) => c.merchantId === p.id);
      if (caravan) { tx = caravan.x; ty = caravan.y; }
      p.energy = clamp(p.energy - 12, 0, 100);
      p.morale = clamp(p.morale + ((p.pers?.curious ?? 50) > 55 ? 2 : -1), 0, 100);
    } else { // rest
      p.energy = clamp(p.energy + r.range(26, 44), 0, 100);
      p.health = clamp(p.health + r.range(2, 7), 0, 100);
    }
    p.act = { kind: assignment.get(p.id) ?? action, x: r1(((tx % W) + W) % W), y: r1(clamp(ty, 0, H - 1)), nodeId };
    p.x = p.act.x; p.y = p.act.y;
    if (p.age >= 6) gainPractice(s, tribe, p, action, p.n * (action === "social" || action === "teach" ? 0.45 : 1));
    p.morale = clamp(p.morale + (tribe.buildings.campfire ? 0.7 : -1.4) + (housingCap >= pop ? 0.5 : -1.1), 0, 100);
  }
  if (researchPoints > 0 && civ) {
    civ.tech += researchPoints * (1 + civ.pop / 6000) / (1450 + civ.tech * 7);
    civ.culture += researchPoints * 0.004;
  }
  tribe.tools = clamp(tribe.tools - 1.6, 0, 100);
  tribe.clothing = clamp(tribe.clothing - (winter ? 2.6 : 1.2), 0, 100);

  // ---- construction: materials + labour -> buildings ----
  if (project && buildProgress > 0) {
    if (!tribe.project || tribe.project.kind !== project.kind) {
      tribe.project = { kind: project.kind, progress: 0, needed: project.needed };
    }
    const cost = project.cost;
    const materialFactor = Math.min(1,
      ...Object.entries(cost).map(([k, v]) => (v ? tribe.store[k as ResourceKind] / (v as number) : 1)));
    const applied = Math.min(buildProgress, tribe.project.needed - tribe.project.progress) *
      clamp(materialFactor, 0.08, 1);
    const frac = applied / project.needed;
    for (const [k, v] of Object.entries(cost)) {
      const used = Math.min(tribe.store[k as ResourceKind], (v as number) * frac);
      tribe.store[k as ResourceKind] -= used;
      noteConsumed(s, k as ResourceKind, used);
    }
    tribe.project.progress += applied;
    if (tribe.project.progress >= tribe.project.needed) {
      const kind = tribe.project.kind;
      if (kind === "篝火") tribe.buildings.campfire = 1;
      else if (kind === "茅屋") tribe.buildings.huts++;
      else if (kind === "储藏室") tribe.buildings.storage++;
      else if (kind === "农田") tribe.buildings.farms++;
      else if (kind === "畜栏") { tribe.buildings.pens++; tribe.herd += 6; }
      tribe.project = null;
      const milestone = kind === "篝火" || kind === "储藏室" || kind === "农田" || kind === "畜栏" ||
        tribe.buildings.huts % 12 === 0;
      if (milestone) {
        addEvent(s, "建设", `${tribe.name}建成${kind}`,
          `族人用采集来的木材与石料建成${kind}。${kind === "茅屋" ? `营地现有${tribe.buildings.huts}座茅屋，可容纳约${housingCap}人。` :
            kind === "篝火" ? "火光照亮营地，夜晚不再那么可怕。" :
            kind === "储藏室" ? "食物有了阴凉干燥的归宿，腐损将大幅减少。" :
            kind === "农田" ? "第一块田地开垦完成，秋天将有计划中的收获。" :
            "牲畜有了围栏，肉与皮的来源更稳定了。"}`,
          tribe.civId);
      }
    }
  }

  // ---- spoilage, fuel, consumption & allocation ----
  const spoil = clamp(0.07 - (hasTech(tribe, "storage") ? 0.032 : 0) -
    tribe.buildings.storage * 0.008 - (hasTech(tribe, "pottery") ? 0.02 : 0) -
    (hasAdv(tribe, "sanitation") ? 0.014 : 0) -
    (winter ? 0.025 : 0), 0.006, 0.12);
  noteSpoiled(s, "food", tribe.store.food * spoil);
  tribe.store.food *= 1 - spoil;
  noteSpoiled(s, "water", tribe.store.water * 0.06);
  tribe.store.water *= 0.94;
  if (winter && tribe.buildings.campfire) {
    const fuel = Math.min(tribe.store.wood, pop * 0.16);
    tribe.store.wood -= fuel;
    noteConsumed(s, "wood", fuel);
    if (fuel < pop * 0.08) {
      for (const p of members) p.health = clamp(p.health - r.range(2, 7), 2, 100);
    }
  }
  const rationOf = (p: Resident) => p.age < 2 ? 0.32 : p.age < 13 ? 0.62 : p.age >= 58 ? 0.8 : 1;
  const foodNeed = members.reduce((a, p) => a + p.n * rationOf(p), 0) *
    (tribe.buildings.campfire && hasTech(tribe, "fire") ? 0.94 : 1);
  const waterNeed = members.reduce((a, p) => a + p.n * (p.age < 13 ? 0.4 : 0.58), 0);
  const foodRatio = foodNeed > 0 ? clamp(tribe.store.food / foodNeed, 0, 1) : 1;
  const waterRatio = waterNeed > 0 ? clamp(tribe.store.water / waterNeed, 0, 1) : 1;
  const foodEaten = Math.min(tribe.store.food, foodNeed * foodRatio);
  const waterDrunk = Math.min(tribe.store.water, waterNeed * waterRatio);
  tribe.store.food -= foodEaten;
  tribe.store.water -= waterDrunk;
  noteConsumed(s, "food", foodEaten);
  noteConsumed(s, "water", waterDrunk);
  if (foodRatio < 0.98) {
    for (const p of members) {
      if (!p.stash || p.stash.food <= 0) continue;
      const want = rationOf(p) * (1 - foodRatio) * 1.7 * p.n;
      const eat = Math.min(p.stash.food, want);
      p.stash.food = r1(p.stash.food - eat);
      p.hunger = clamp(p.hunger - eat * 15, 0, 100); // the propertied eat first
    }
  }
  const famine = foodRatio < 0.58;
  if (famine && s.seasonCount - tribe.lastFamineSeason > 6) {
    tribe.lastFamineSeason = s.seasonCount;
    addEvent(s, "灾难", `${tribe.name}食物告急`,
      `${seasonName(season)}季仓库见底，族人只能分到约${Math.round(foodRatio * 100)}%的口粮。` +
      `${scarcity > 0.45 ? "附近资源已近枯竭，探索者正扩大搜寻范围，迁徙也被提上议程。" : "采集与狩猎的人手已被加派。"}`,
      tribe.civId);
    if (civ) civ.faith = clamp(civ.faith + 3, 0, 100);
  }

  // ---- health, disease, aging, death ----
  const density = pop / Math.max(housingCap, 1);
  const sanitation = tribe.urban?.sanitation ?? 40;
  const outbreak = r.chance(clamp(0.012 + Math.max(0, density - 1) * 0.05 + (winter ? 0.012 : 0) -
    Math.max(0, sanitation - 45) * 0.0009, 0.002, 0.14));
  if (outbreak) {
    let sickened = 0;
    for (const p of members) {
      if (r.chance(0.16)) { p.sick = Math.max(p.sick, r.int(1, 2)); sickened += p.n; }
    }
    if (sickened > pop * 0.05) {
      addEvent(s, "灾难", `${tribe.name}爆发疾病`,
        `约${Math.round(sickened)}人病倒。${density > 1.15 ? "茅屋过于拥挤，病气在家庭之间蔓延。" : "长者用草药与隔离照料病人。"}`,
        tribe.civId);
    }
  }
  for (const p of [...members]) {
    p.hunger = clamp(p.hunger + 36 - foodRatio * 42 - waterRatio * 5, 0, 100);
    if (p.hunger > 68) p.health = clamp(p.health - (p.hunger - 68) * 0.22, 1, 100);
    else if (foodRatio > 0.9 && p.sick === 0) p.health = clamp(p.health + r.range(0.9, 2.9), 0, 100);
    if (waterRatio < 0.6) p.health = clamp(p.health - (0.6 - waterRatio) * 16, 1, 100);
    if (winter && tribe.clothing < 34) p.health = clamp(p.health - (34 - tribe.clothing) * 0.07, 1, 100);
    if (density > 1.25) p.health = clamp(p.health - 1.6 * clamp(1.25 - sanitation / 130, 0.35, 1.25), 1, 100);
    if (p.sick > 0 && (tribe.urban?.buildings.hospital ?? 0) > 0) {
      p.health = clamp(p.health + 1.8, 0, 100); // healers in a real building
    }
    if (tribe.envFx?.healthDrain) p.health = clamp(p.health - tribe.envFx.healthDrain * r.range(0.5, 1.4), 1, 100);
    if (tribe.envFx?.sickChance && p.sick === 0 && r.chance(tribe.envFx.sickChance)) {
      p.sick = Math.max(p.sick, r.int(1, 3)); // epidemic spreads through contact
    }
    if (p.sick > 0) {
      p.health = clamp(p.health - r.range(5, 13), 1, 100);
      p.sick--;
      if (p.sick === 0 && p.health > 30) residentLog(p, `${s.year}年${seasonName(season)}季，病愈了。`);
    }
    p.energy = clamp(p.energy + 21, 0, 100); // nightly sleep
    // mortality: age, health, hunger, disease
    let hazard = p.age < 2 ? 0.0095 : p.age < 13 ? 0.0022 : p.age < 45 ? 0.002
      : p.age < 58 ? 0.005 : p.age < 70 ? 0.016 : p.age < 82 ? 0.046 : 0.11;
    hazard *= clamp(1.7 - p.health / 72, 0.35, 2.6);
    if (p.hunger > 86) hazard += 0.05 + (p.hunger - 86) * 0.006;
    if (p.sick > 0) hazard += 0.016;
    if (p.n <= 1.01) {
      if (r.chance(hazard)) {
        const cause = p.hunger > 86 ? "在饥荒中死去" : p.sick > 0 ? "因病离世"
          : p.age >= 58 ? "寿终正寝" : "不幸离世";
        const wasLeader = tribe.leaderId === p.id;
        killResident(s, p, cause);
        if (wasLeader) {
          addEvent(s, "部落", `${tribe.name}首领${p.name}逝世`,
            `${p.name}${cause}，享年${p.age.toFixed(0)}岁。族人将按${GOV_LABELS[tribe.gov ?? "election"]}决定继任者。`, tribe.civId);
        }
        continue;
      }
    } else {
      const lost = p.n * hazard;
      const newN = Math.round((p.n - lost) * 100) / 100;
      // count the actual rounded loss: counting the unrounded hazard
      // while n snaps back to whole cents drifts population upward
      const actualLost = Math.round((p.n - newN) * 100) / 100;
      tribe.deaths += actualLost;
      noteDeath(s, actualLost, p.hunger > 86 ? "饥荒" : p.sick > 0 ? "疾病" : "自然死亡");
      p.n = newN;
      if (p.n < 0.5) { killResident(s, p, "在岁月中凋零"); continue; }
    }
  }

  // ---- family & births: gated by food, housing, health, carrying capacity ----
  const aliveMembers = tribeMembers(s, tribe.id);
  householdFission(s, r, tribe, aliveMembers);
  const carrying = localFood * 1.6 + tribe.buildings.farms * 125 + tribe.herd * 3.2 + 160;
  const birthClimate = clamp(
    (foodRatio - 0.4) * 1.2 +
    (housingCap >= pop * 0.95 ? 0.36 : housingCap >= pop * 0.72 ? 0.04 : -0.32) +
    (pop < carrying * 0.55 ? 0.3 : pop < carrying * 0.85 ? 0.02 :
      pop < carrying ? -0.3 : -0.62) +
    (tribe.morale - 55) / 160, -0.65, 1.3);
  for (const p of aliveMembers) {
    if (p.sex !== "女" || p.age < 17 || p.age > 45 || !p.spouseId) continue;
    if (p.preg > 0) {
      p.preg--;
      if (p.preg === 0) {
        const father = s.residents.find((q) => q.id === p.pregBy);
        const parents = father ? [p, father] : [p];
        // a household agent stands for several women; its births scale
        // with household size instead of being capped at one baby
        const babies = 1 + (p.n > 4 ? Math.floor((p.n - 1) * r.range(0.08, 0.3)) : 0);
        if (s.residents.length >= MAX_AGENTS && !freeAgentSlot(s, tribe)) {
          p.n = Math.round((p.n + babies) * 100) / 100; // newborns join the household
          tribe.births += babies;
          noteBirth(s, babies);
        } else {
          const baby = makeResident(s, r, tribe.civId, tribe.id, tribe.x, tribe.y, 0, babies, parents);
          baby.hunger = 24; baby.health = clamp(58 + p.health * 0.4, 40, 98);
          for (const parent of parents) setBond(s, baby, parent, "kin", 62, `${s.year}年出生`);
          if (father) setBond(s, p, father, "love", 7, `${s.year}年孩子${baby.name}出生`);
          tribe.births += babies;
          noteBirth(s, babies);
          residentLog(p, `${s.year}年${seasonName(season)}季，孩子${baby.name}出生了。`);
          if (father) residentLog(father, `${s.year}年${seasonName(season)}季，孩子${baby.name}出生了。`);
          if (r.chance(0.03)) {
            addEvent(s, "人口", `${tribe.name}迎来新生儿${baby.name}`,
              `${p.name}的孩子在${tribe.cityName}出生。部落现有约${Math.round(tribePopOf(tribeMembers(s, tribe.id)))}人。`,
              tribe.civId);
          }
        }
        p.children++; if (father) father.children++;
        p.pregBy = null;
      }
      continue;
    }
    const spouse = s.residents.find((q) => q.id === p.spouseId);
    if (!spouse || spouse.age > 60) continue;
    const chance = clamp(0.06 * birthClimate *
      (p.health > 58 ? 1 : 0.4) * (p.hunger < 64 ? 1 : 0.32) *
      (p.children >= 7 ? 0.45 : 1) * Math.pow(Math.min(p.n, 9), 0.45), 0, 0.2);
    if (r.chance(chance)) { p.preg = 3; p.pregBy = spouse.id; }
  }

  tribe.morale = clamp(
    aliveMembers.reduce((a, p) => a + p.morale * p.n, 0) / Math.max(tribePopOf(aliveMembers), 1), 0, 100);
  tribe.territory = clamp(3 + Math.log10(Math.max(pop, 10)) * 1.7, 3.2, 9);
  checkTechDiscovery(s, tribe, aliveMembers);
  if (!tribe.leaderId || !aliveMembers.some((p) => p.id === tribe.leaderId)) {
    electLeader(s, r, tribe, aliveMembers, true);
  } else if (s.seasonCount % 20 === 0 && tribe.morale < 38 && r.chance(0.5)) {
    electLeader(s, r, tribe, aliveMembers, true); // discontent: re-election
  }
  // society: bonds, professions, property exchange, power, culture, events
  tickSocialSeason(s, r, tribe, {
    foodRatio, scarcity, famine, assignment, hasProject: !!project,
    sickCount, nodesByKind,
  });
}

function bestCampSite(s: WorldState, r: Rng, fromX: number, fromY: number, minD: number, maxD: number) {
  let best: { x: number; y: number; score: number } | null = null;
  for (let i = 0; i < 90; i++) {
    const angle = r.range(0, Math.PI * 2);
    const d = r.range(minD, maxD);
    const x = ((Math.round(fromX + Math.cos(angle) * d) % W) + W) % W;
    const y = clamp(Math.round(fromY + Math.sin(angle) * d * 0.72), 3, H - 4);
    const b = biomeAt(s, x, y);
    if (b === "deep" || b === "sea" || b === "mountain" || b === "snow") continue;
    if (s.tribes.some((t) => t.alive && distW(t.x, t.y, x, y) < 4)) continue;
    const score = localSupply(s, x, y, 7) + fertility(s, x, y) * 0.55 - d * 4;
    if (!best || score > best.score) best = { x, y, score };
  }
  return best;
}

function tribeDynamics(s: WorldState, r: Rng) {
  // migration / split / merge / extinction, driven by real pressure
  for (const tribe of [...s.tribes]) {
    if (!tribe.alive) continue;
    const members = tribeMembers(s, tribe.id);
    const pop = tribePopOf(members);
    if (!members.length) continue;
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (!civ) continue;
    const supply = localSupply(s, tribe.x, tribe.y, 8);
    const pressure = pop / Math.max(supply * 2.4 + tribe.buildings.farms * 120 + 170, 1) +
      (tribe.envFx?.hazard ? 0.34 : 0); // disaster pushes people to move
    const sinceMove = s.seasonCount - tribe.lastMoveSeason;

    // merge: a dwindling tribe joins a nearby friendly one (young founding
    // tribes get a grace period to establish themselves first)
    if (pop < 30 && sinceMove > 6 && s.year - tribe.foundedYear > 4) {
      const host = s.tribes.find((t) => t.alive && t.id !== tribe.id &&
        distW(t.x, t.y, tribe.x, tribe.y) <= 8 &&
        (t.civId === tribe.civId || relationOf(s, t.civId, tribe.civId) > 26));
      if (host && r.chance(0.3)) {
        noteMigration(s, pop);
        for (const p of members) { p.tribeId = host.id; p.civId = host.civId; p.x = host.x; p.y = host.y; }
        for (const k of Object.keys(tribe.store) as ResourceKind[]) host.store[k] += tribe.store[k];
        host.buildings.huts += Math.floor(tribe.buildings.huts * 0.4);
        if (host.culture && tribe.culture) {
          host.culture.cohesion = clamp(host.culture.cohesion - 7, 5, 100);
          if (!host.culture.values.includes(tribe.culture.totem)) {
            host.culture.custom = `${host.culture.custom}；${tribe.name}的${tribe.culture.totem}图腾被一同供奉`;
          }
        }
        host.unrest = clamp((host.unrest ?? 20) + 6, 0, 100);
        host.settlements = [...(host.settlements ?? []), ...(tribe.settlements ?? [])].slice(0, 6);
        tribe.settlements = [];
        noteCultureContact(s, host, tribe, 26); // the absorbed culture lives on inside
        tribe.alive = false;
        addEvent(s, "部落", `${tribe.name}并入${host.name}`,
          `人口凋零的${tribe.name}带着剩余物资迁往${host.cityName}，与${host.name}合为一个部落。`, host.civId);
        continue;
      }
    }
    // migration: local resources can no longer feed the tribe
    if ((pressure > 1.55 || (tribe.store.food < pop * 0.22 && supply < pop * 0.34)) &&
      sinceMove > 10 && r.chance(0.5)) {
      const site = bestCampSite(s, r, tribe.x, tribe.y, 6, 15);
      if (site && site.score > supply * 1.25) {
        const from = tribe.cityName;
        tribe.x = site.x; tribe.y = site.y;
        tribe.cityName = `${personName(r)}${r.pick(CITY_SUFFIX)}`;
        tribe.buildings.huts = Math.floor(tribe.buildings.huts * 0.45);
        tribe.buildings.storage = Math.floor(tribe.buildings.storage * 0.4);
        tribe.buildings.farms = 0; tribe.buildings.pens = Math.floor(tribe.buildings.pens * 0.5);
        tribe.project = null;
        if ((tribe.settlements ?? []).length) {
          addEvent(s, "领土", `${tribe.name}放弃了${tribe.settlements.map((st) => st.name).join("、")}`,
            `迁徙意味着放弃外围聚落，旧领地将重新归于荒野或被邻人占据。`, tribe.civId);
          tribe.settlements = [];
        }
        tribe.lastMoveSeason = s.seasonCount;
        noteMigration(s, pop);
        for (const p of members) {
          p.x = site.x + r.range(-1, 1); p.y = site.y + r.range(-1, 1);
          p.act = { kind: "wander", x: r1(site.x), y: r1(site.y), nodeId: null };
          p.energy = clamp(p.energy - 22, 0, 100);
        }
        for (const nd of s.nodes) if (distW(site.x, site.y, nd.x, nd.y) <= 8) nd.known = true;
        const leaderP = members.find((q) => q.id === tribe.leaderId);
        if (leaderP) {
          addMem(leaderP, `${s.year}年带领族人迁徙到${tribe.cityName}`);
          leaderP.fame = clamp((leaderP.fame ?? 0) + 5, 0, 100);
        }
        if (tribe.culture) tribe.culture.cohesion = clamp(tribe.culture.cohesion + 3, 5, 100);
        addEvent(s, "社会", `${tribe.name}迁徙到${tribe.cityName}`,
          `旧营地${from}周边资源枯竭，${Math.round(pop)}名族人带着物资与牲畜迁往水草更丰美之地。半数茅屋被留在身后，新家园要重新建造。`,
          tribe.civId);
        continue;
      }
    }
    // split: growth beyond what the land / housing supports. Bounded by
    // how many living tribes the world can sustainably simulate; beyond
    // that, pressure resolves through migration, settlements and states.
    const livingTribes = s.tribes.filter((t) => t.alive).length;
    if (pop > 300 && (pressure > 1.05 || pop > 720) && sinceMove > 8 &&
        livingTribes < 52 && r.chance(0.12)) {
      const site = bestCampSite(s, r, tribe.x, tribe.y, 6, 13);
      if (!site) continue;
      // who leaves is social: the discontented, the ambitious and those
      // bonded to each other rather than to the leader go first
      // scores precomputed once: drawing RNG inside a sort comparator
      // consumes a nondeterministic number of draws and breaks seeds
      const urgeScore = new Map(members.map((q) => [q.id,
        ((q.pers?.ambitious ?? 50) - 50) * 0.4 +
        ((tribe.unrest ?? 20) > 45 ? (50 - (q.pers?.loyal ?? 50)) * 0.5 : 0) +
        ((q.bonds ?? []).find((x) => x.id === tribe.leaderId)?.v ?? 0) * -0.35 +
        r.range(0, 26)]));
      const families = [...members].sort((a, b) =>
        (urgeScore.get(b.id) ?? 0) - (urgeScore.get(a.id) ?? 0));
      const movers: Resident[] = [];
      let movedPop = 0;
      const target = pop * r.range(0.3, 0.42);
      for (const p of families) {
        if (movedPop >= target) break;
        if (p.id === tribe.leaderId) continue;
        movers.push(p); movedPop += p.n;
        const spouse = members.find((q) => q.id === p.spouseId);
        if (spouse && !movers.includes(spouse)) { movers.push(spouse); movedPop += spouse.n; }
      }
      if (movedPop < 48) continue;
      const share = movedPop / pop;
      const childStore = emptyStore();
      for (const k of Object.keys(childStore) as ResourceKind[]) {
        childStore[k] = Math.round(tribe.store[k] * share);
        tribe.store[k] -= childStore[k];
      }
      const childTechs: Tribe["techs"] = {};
      for (const [id, slot] of Object.entries(tribe.techs)) {
        childTechs[id] = { m: Math.round(slot.m * 0.92), xp: Math.round(slot.xp * 0.85) };
      }
      // a far-flung offshoot may become its own civilization
      let ownerCiv = civ;
      const capitalDist = distW(civ.x, civ.y, site.x, site.y);
      const civTribes = s.tribes.filter((t) => t.alive && t.civId === civ.id).length;
      const livingCivs = s.civs.filter((c) => c.alive).length;
      if (capitalDist > 9 && movedPop > 80 && livingCivs < 48 &&
          r.chance(civTribes >= 3 ? 0.75 : 0.6)) {
        ownerCiv = makeCiv(s, r, Math.round(movedPop), { x: site.x, y: site.y }, civ);
        s.relations[relKey(civ.id, ownerCiv.id)] = Math.round(r.range(8, 34));
      }
      const child = createTribe(s, r, ownerCiv, site.x, site.y, {
        parent: tribe, store: childStore, techs: childTechs,
      });
      child.buildings = {
        huts: Math.ceil(movedPop / 17), campfire: tribe.buildings.campfire,
        storage: 0, farms: 0, pens: 0,
      };
      // the offshoot carries the mother tribe's culture and institutions,
      // then drifts as its own environment and history diverge
      if (tribe.culture) {
        child.culture = { ...tribe.culture, values: [...tribe.culture.values],
          cohesion: clamp(tribe.culture.cohesion - 5, 5, 100) };
      }
      child.cultureId = tribe.cultureId ?? 0;
      child.cultureDrift = 6; // separation starts cultural divergence
      child.gov = tribe.gov ?? "election";
      child.distribution = tribe.distribution ?? "均分共享";
      child.legitimacy = 52; child.unrest = clamp((tribe.unrest ?? 20) - 14, 4, 100);
      child.tools = tribe.tools * 0.85; child.clothing = tribe.clothing * 0.85;
      child.herd = Math.round(tribe.herd * share);
      tribe.herd -= child.herd;
      noteMigration(s, movedPop);
      for (const p of movers) {
        p.tribeId = child.id; p.civId = ownerCiv.id;
        p.x = site.x + r.range(-1, 1); p.y = site.y + r.range(-1, 1);
        residentLog(p, `${s.year}年，随族人迁出，建立${child.name}。`);
      }
      electLeader(s, r, child, movers, false);
      seedSocial(s, r, child, movers, false);
      const leader = movers.find((p) => p.id === child.leaderId);
      for (const nd of s.nodes) if (distW(site.x, site.y, nd.x, nd.y) <= 8) nd.known = true;
      addEvent(s, "部落", `${child.name}从${tribe.name}分出`,
        `${Math.round(movedPop)}名族人因土地与住房压力离开${tribe.cityName}，在${child.cityName}建立${child.name}` +
        `${leader ? `，推选${leader.name}为首领` : ""}。${ownerCiv.id !== civ.id ? `他们自此成为独立文明${ownerCiv.name}。` : "两个部落仍同属一个文明。"}`,
        ownerCiv.id);
    }
    // gradual secession: a large tribe far from the capital, with its own
    // drifted culture and institutions, eventually stops calling itself
    // part of the mother civilization and stands alone as a new one.
    const civTribesNow = s.tribes.filter((t) => t.alive && t.civId === civ.id);
    const capitalDistNow = distW(civ.x, civ.y, tribe.x, tribe.y);
    if (tribe.alive && civTribesNow.length >= 3 &&
        pop > 130 && pop < civ.pop * 0.45 && capitalDistNow > 10 &&
        s.year - tribe.foundedYear > 10 &&
        s.civs.filter((c) => c.alive).length < 48) {
      const mainTribe = [...civTribesNow].sort((a, b) =>
        tribePopOf(tribeMembers(s, b.id)) - tribePopOf(tribeMembers(s, a.id)))[0];
      const identity = (tribe.cultureDrift ?? 0) +
        (mainTribe && tribe.gov !== mainTribe.gov ? 16 : 0) +
        (capitalDistNow - 12) * 2.2 +
        clamp((tribe.unrest ?? 20) - 30, 0, 30) * 0.5;
      if (r.chance(clamp(0.006 + identity / 1800, 0.006, 0.045))) {
        const newCiv = makeCiv(s, r, Math.round(pop),
          { x: Math.round(tribe.x), y: Math.round(tribe.y) }, civ);
        tribe.civId = newCiv.id;
        for (const p of members) p.civId = newCiv.id;
        s.relations[relKey(civ.id, newCiv.id)] = Math.round(r.range(-4, 30));
        addEvent(s, "独立", `${tribe.name}自立为${newCiv.name}`,
          `${tribe.cityName}距${civ.name}的中心太远，口音、习俗与治理早已自成一格。` +
          `${Math.round(pop)}名族人在篝火前宣布：从今以后，他们是${newCiv.name}。`,
          newCiv.id);
      }
    }
  }
  // unaffiliated wanderers band together into a new tribe
  const wanderers = s.residents.filter((p) => p.tribeId == null && p.age >= 13);
  if (wanderers.length >= 6) {
    const seedP = wanderers[0] as Resident;
    const group = s.residents.filter((p) => p.tribeId == null &&
      distW(seedP.x, seedP.y, p.x, p.y) <= 6);
    const groupPop = tribePopOf(group);
    if (group.length >= 6 && localSupply(s, seedP.x, seedP.y, 7) > 60) {
      const nearCiv = [...s.civs].filter((c) => c.alive)
        .sort((a, b) => distW(a.x, a.y, seedP.x, seedP.y) - distW(b.x, b.y, seedP.x, seedP.y))[0];
      let owner = nearCiv && (distW(nearCiv.x, nearCiv.y, seedP.x, seedP.y) < 13 ||
        s.civs.filter((c) => c.alive).length >= 48) ? nearCiv : undefined;
      if (!owner) {
        owner = makeCiv(s, r, Math.round(groupPop),
          { x: Math.round(seedP.x), y: Math.round(seedP.y) });
      }
      const tribe = createTribe(s, r, owner, seedP.x, seedP.y, {});
      tribe.buildings.huts = Math.ceil(groupPop / 18);
      tribe.buildings.campfire = 1;
      for (const p of group) { // what they carried becomes the common store
        if (!p.stash) continue;
        for (const k of Object.keys(tribe.store) as ResourceKind[]) {
          tribe.store[k] += p.stash[k]; p.stash[k] = 0;
        }
      }
      noteMigration(s, groupPop);
      for (const p of group) { p.tribeId = tribe.id; p.civId = owner.id; }
      electLeader(s, r, tribe, group, false);
      seedSocial(s, r, tribe, group, false);
      const leader = group.find((p) => p.id === tribe.leaderId);
      addEvent(s, "部落", `${tribe.name}在荒野中诞生`,
        `${Math.round(groupPop)}名流浪者在水源与猎场旁相遇，决定共同生活，组成${tribe.name}` +
        `${leader ? `，推选${leader.name}为首领` : ""}。`, owner.id);
    }
  }
  // inter-tribe exchange now runs through diplomacy + caravans (world layer)
}

// ---------- tribal society engine ----------
// Personality -> decisions; bonds -> trust/support/conflict; professions ->
// output; property -> inequality -> unrest -> governance; environment +
// lived history -> culture. All transfers conserve goods.

const JOB_ACTIONS: Record<JobKind, ActionKind[]> = {
  hunter: ["hunt", "herd"], gatherer: ["gather", "water"], fisher: ["fish"],
  farmer: ["farm", "gather"], artisan: ["craft", "stone", "ore"],
  builder: ["build", "wood"], healer: ["care", "teach"],
  explorer: ["explore"], herder: ["herd", "hunt"],
  elder: ["teach", "social"], leader: ["social", "teach"],
  child: ["learn", "social"], none: ["social", "gather"],
  merchant: ["trade", "social", "explore"],
  official: ["social", "teach"], scholar: ["research", "teach"],
  teacher: ["teach", "social"], physician: ["care", "research"],
  astronomer: ["research", "explore"], mathematician: ["research", "teach"],
  philosopher: ["research", "social"], priest: ["social", "teach"],
  artist: ["craft", "social"], scribe: ["teach", "research"],
  soldier: ["serve", "hunt"], general: ["serve", "social"],
  sailor: ["sail", "fish"],
};
const JOB_SKILL: Record<JobKind, SkillKind> = {
  hunter: "hunt", gatherer: "gather", fisher: "fish", farmer: "farm",
  artisan: "craft", builder: "build", healer: "social", explorer: "explore",
  herder: "hunt", elder: "social", leader: "social", child: "social", none: "gather",
  merchant: "social", official: "social", scholar: "craft",
  teacher: "social", physician: "social", astronomer: "explore",
  mathematician: "craft", philosopher: "social", priest: "social",
  artist: "craft", scribe: "social",
  soldier: "hunt", general: "social", sailor: "explore",
};
const PERS_KEYS: PersKey[] = ["brave", "diligent", "greedy", "wise", "loyal", "curious", "ambitious"];
const MAX_BONDS = 10;

function makePers(r: Rng, traits: string[], parents: Resident[]): Record<PersKey, number> {
  const pers = {} as Record<PersKey, number>;
  for (const k of PERS_KEYS) pers[k] = 50 + r.range(-17, 17);
  const bump = (k: PersKey, v: number) => { pers[k] += v; };
  for (const t of traits) {
    if (t === "勇敢") bump("brave", 28);
    else if (t === "好奇") bump("curious", 28);
    else if (t === "坚韧") { bump("diligent", 22); bump("brave", 8); }
    else if (t === "温和") { bump("loyal", 18); bump("greedy", -14); }
    else if (t === "野心勃勃") { bump("ambitious", 30); bump("greedy", 10); }
    else if (t === "沉思") { bump("wise", 26); bump("curious", 8); }
    else if (t === "乐观") bump("loyal", 8);
    else if (t === "谨慎") { bump("brave", -16); bump("wise", 10); }
    else if (t === "热情") { bump("loyal", 12); bump("ambitious", 6); }
    else if (t === "孤傲") { bump("loyal", -18); bump("curious", 10); }
    else if (t === "仁慈") { bump("loyal", 22); bump("greedy", -18); }
    else if (t === "机敏") bump("wise", 18);
  }
  const withPers = parents.filter((q) => q.pers);
  for (const k of PERS_KEYS) {
    let v = pers[k];
    if (withPers.length) {
      const inherited = withPers.reduce((a, q) => a + q.pers[k], 0) / withPers.length;
      v = inherited * 0.58 + v * 0.42 + r.range(-8, 8); // inheritance + variation
    }
    pers[k] = Math.round(clamp(v, 4, 97));
  }
  return pers;
}

function wealthOf(p: Resident): number {
  if (!p.stash) return (p.goods ?? 0) * 1.6;
  return p.stash.food * 0.6 + p.stash.water * 0.25 + p.stash.wood * 0.8 +
    p.stash.stone * 1.1 + p.stash.hide * 1.6 + p.stash.ore * 3.2 + (p.goods ?? 0) * 1.6;
}

function privateShare(tribe: Tribe, p: Resident, skill: number): number {
  let share = 0.055 + ((p.pers?.greedy ?? 50) - 50) * 0.0016 - ((p.pers?.loyal ?? 50) - 50) * 0.0008;
  if (tribe.distribution === "按劳分配") share += (skill - 50) * 0.0013;
  else if (tribe.distribution === "首领分配") {
    share += p.id === tribe.leaderId ? 0.17
      : (tribe.elders ?? []).includes(p.id) ? 0.1 : -0.025;
  }
  if (tribe.gov === "hereditary" && p.id === tribe.heirId) share += 0.06;
  return clamp(share, 0.008, 0.42);
}

function addMem(p: Resident, text: string) {
  if (!p.mems) p.mems = [];
  if (p.mems[p.mems.length - 1] === text) return;
  p.mems.push(text);
  if (p.mems.length > 5) p.mems.splice(0, p.mems.length - 5);
}
function addDeed(p: Resident, text: string) {
  if (!p.deeds) p.deeds = [];
  if (!p.deeds.includes(text)) p.deeds.push(text);
  if (p.deeds.length > 4) p.deeds.splice(0, p.deeds.length - 4);
}

function upsertBond(s: WorldState, from: Resident, to: Resident, kind: BondKind, delta: number, mem: string) {
  if (!from.bonds) from.bonds = [];
  let bond = from.bonds.find((b) => b.id === to.id);
  if (!bond) {
    if (from.bonds.length >= MAX_BONDS) {
      const weakest = [...from.bonds]
        .filter((b) => b.kind !== "kin" && b.kind !== "love")
        .sort((a, b) => Math.abs(a.v) - Math.abs(b.v))[0];
      if (!weakest || Math.abs(weakest.v) > Math.abs(delta) + 24) return;
      from.bonds = from.bonds.filter((b) => b !== weakest);
    }
    bond = { id: to.id, kind, v: 0, since: s.year, mem };
    from.bonds.push(bond);
  }
  bond.v = Math.round(clamp(bond.v + delta, -100, 100));
  if (mem) bond.mem = mem;
  // kind follows the lived relationship, except blood and marriage bonds
  if (bond.kind !== "kin" && bond.kind !== "love") {
    if (kind === "love" || kind === "kin") bond.kind = kind;
    else if (bond.v <= -52) bond.kind = "hate";
    else if (bond.v < -14) bond.kind = "rival";
    else if (bond.v >= 54) bond.kind = "trust";
    else if (bond.v > 12) bond.kind = kind === "trust" ? "trust" : "friend";
    else bond.kind = kind;
  } else if (kind === "love") bond.kind = "love";
}

function setBond(s: WorldState, a: Resident, b: Resident, kind: BondKind, delta: number, mem = "") {
  if (a.id === b.id) return;
  upsertBond(s, a, b, kind, delta, mem);
  upsertBond(s, b, a, kind, delta, mem);
}

function deriveCulture(s: WorldState, civ: Civ, x: number, y: number): TribeCulture {
  // culture is read off the land the tribe actually lives on
  const counts = new Map<Biome, number>();
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const b = biomeAt(s, ((Math.round(x) + dx) % W + W) % W, clamp(Math.round(y) + dy, 1, H - 2));
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  const has = (b: Biome) => (counts.get(b) ?? 0) >= 3;
  const coast = has("sea") || has("beach");
  const syl = civ.name.slice(0, 1);
  // neighbouring tribes in the same biome still diverge: which resource
  // dominates daily life and where exactly they settled shapes the totem
  const variant = Math.abs(Math.round(x * 3 + y * 7 + civ.id)) % 4;
  const nearKinds = (s.nodes ?? []).filter((nd) => distW(x, y, nd.x, nd.y) <= 7)
    .reduce((a, nd) => { a[nd.kind] = (a[nd.kind] ?? 0) + 1; return a; },
      {} as Record<string, number>);
  let c: TribeCulture;
  if (coast) {
    c = { totem: ["海龟", "信天翁", "巨鲸", "珊瑚"][variant] as string, faith: "海神信仰", language: `${syl}潮语`, festival: "归渔节",
      festivalSeason: 2, festivalOrigin: "渔获最丰的秋天，船队满载而归",
      taboo: "禁止污染泉眼与渔场", tabooId: "cleanWater", custom: "出海者先分鱼给留守的老人",
      values: ["敬海", "互助"], cohesion: 54,
      origin: "营地临海，渔获与潮汐决定生计，海龟成为图腾，语言里满是潮汐的词。" };
  } else if (has("forest")) {
    c = { totem: (nearKinds.game ?? 0) >= 3 ? ["黑熊", "野猪", "林鹿", "巨木"][variant] as string
        : ["巨木与鹿", "橡果与松鼠", "夜枭", "苔原之灵"][variant] as string, faith: "万物有灵", language: `${syl}林语`, festival: "猎归节",
      festivalSeason: 2, festivalOrigin: "秋猎结束、猎手带着兽皮归来之时",
      taboo: "禁止猎杀幼兽与母兽", tabooId: "noYoungGame", custom: "猎物必须在篝火旁公开分享",
      values: ["敬林", "分享"], cohesion: 56,
      origin: "森林提供食物、木材与猎物，族人相信每棵巨木都有灵，鹿是森林的使者。" };
  } else if (has("mountain") || has("hill")) {
    c = { totem: (nearKinds.ore ?? 0) >= 2 ? ["山鹰", "铜山之灵", "岩羊", "雷石"][variant] as string
        : ["山鹰", "岩羊", "雪豹", "孤松"][variant] as string, faith: "山神信仰", language: `${syl}岩语`, festival: "登高节",
      festivalSeason: 1, festivalOrigin: "夏日登上山脊，眺望领地与来路",
      taboo: "禁止擅入圣山洞穴", tabooId: "sacredCave", custom: "长者先食，年轻人后食",
      values: ["坚韧", "尊长"], cohesion: 55,
      origin: "山地贫瘠而险峻，石料与矿脉是财富，山鹰的目光成为族人的向往。" };
  } else if (has("swamp")) {
    c = { totem: "白鹤", faith: "水灵信仰", language: `${syl}泽语`, festival: "祈雨节",
      festivalSeason: 0, festivalOrigin: "春水上涨前向水灵祈求适量的雨",
      taboo: "禁止污染泉眼", tabooId: "cleanWater", custom: "迁徙者先饮水，定居者后饮",
      values: ["顺水", "耐心"], cohesion: 53,
      origin: "湿地的水养活了族人，也带来疾病，白鹤与水灵因此进入信仰。" };
  } else if (has("desert")) {
    c = { totem: "太阳与骆驼", faith: "太阳崇拜", language: `${syl}沙语`, festival: "迎水节",
      festivalSeason: 0, festivalOrigin: "找到水源或雨季来临之时",
      taboo: "禁止浪费饮水", tabooId: "saveWater", custom: "水由长者统一分配",
      values: ["节俭", "忍耐"], cohesion: 58,
      origin: "干旱让每一滴水都珍贵，太阳既是威胁也是神，节水成为最高禁忌。" };
  } else if (has("snow")) {
    c = { totem: "雪狼", faith: "祖先之灵", language: `${syl}霜语`, festival: "火种节",
      festivalSeason: 3, festivalOrigin: "最冷的冬夜围着篝火纪念熬过寒冬的先人",
      taboo: "禁止熄灭公共篝火", tabooId: "keepFire", custom: "冬夜轮流守火",
      values: ["守望", "坚韧"], cohesion: 60,
      origin: "严寒淘汰了弱者，篝火与祖先的经验是活下去的全部依仗。" };
  } else {
    c = { totem: ["羚羊", "野马", "草原狼", "向日葵"][variant] as string, faith: "大地母神", language: `${syl}原语`, festival: "丰收节",
      festivalSeason: 2, festivalOrigin: "野果与谷物成熟的秋天",
      taboo: "禁止吃掉留作种子的粮食", tabooId: "saveSeed", custom: "婚礼上交换兽皮与种子",
      values: ["勤劳", "繁衍"], cohesion: 54,
      origin: "草原的果实与兽群养活族人，大地被视为母亲，种子是不可侵犯的未来。" };
  }
  if (civ.faith > 38 && civ.religion) c.faith = civ.religion;
  return c;
}

function updateEldersAndHeir(_s: WorldState, tribe: Tribe, members: Resident[]) {
  const elderCandidates = members
    .filter((p) => p.id !== tribe.leaderId && (p.age >= 50 || (p.age >= 44 && (p.pers?.wise ?? 0) > 66)))
    .sort((a, b) => ((b.pers?.wise ?? 50) + b.skills.social + (b.fame ?? 0) + b.age * 0.4) -
      ((a.pers?.wise ?? 50) + a.skills.social + (a.fame ?? 0) + a.age * 0.4));
  tribe.elders = elderCandidates.slice(0, tribe.gov === "council" ? 7 : 5).map((p) => p.id);
  for (const e of elderCandidates.slice(0, 5)) if (e.job !== "leader") e.job = "elder";
  const leader = members.find((p) => p.id === tribe.leaderId);
  if (leader) {
    const heirs = members.filter((p) => p.parentIds.includes(leader.id) && p.age >= 16)
      .sort((a, b) => ((b.fame ?? 0) + (b.pers?.ambitious ?? 50) * 0.4 + b.age) -
        ((a.fame ?? 0) + (a.pers?.ambitious ?? 50) * 0.4 + a.age));
    tribe.heirId = heirs[0]?.id ?? null;
  } else tribe.heirId = null;
}

function assignJobs(s: WorldState, r: Rng, tribe: Tribe, members: Resident[],
  needs: { foodRatio: number; scarcity: number; hasProject: boolean; sickCount: number;
    nodesByKind: Record<NodeKind, ResourceNode[]> }) {
  const pop = tribePopOf(members);
  const available: JobKind[] = ["hunter", "gatherer", "artisan", "builder", "explorer"];
  if (needs.nodesByKind.fish.length) available.push("fisher");
  if (hasTech(tribe, "agriculture") || tribe.buildings.farms > 0) available.push("farmer");
  if (tribe.buildings.pens > 0 || hasTech(tribe, "domestication")) available.push("herder");
  if (pop >= 55) available.push("healer");
  if ((tribe.market ?? 0) > 6 || tribe.fair) available.push("merchant");
  if ((tribe.urban?.buildings.school ?? 0) > 0) available.push("scholar", "teacher");
  if ((tribe.urban?.buildings.hospital ?? 0) > 0 || hasAdv(tribe, "medicine")) available.push("physician");
  if (hasAdv(tribe, "astronomy") || (tribe.urban?.buildings.observatory ?? 0) > 0) available.push("astronomer");
  if (hasAdv(tribe, "math") || ((tribe.edu?.literacy ?? 0) > 20 && (tribe.urban?.buildings.school ?? 0) > 0)) available.push("mathematician");
  if (hasAdv(tribe, "philosophy") || (tribe.edu?.academia ?? 0) > 30) available.push("philosopher");
  if ((tribe.urban?.buildings.temple ?? 0) > 0 ||
      Object.values(tribe.religionShares ?? {}).some((v) => v > 0.4)) available.push("priest");
  if (pop > 240 && (tribe.culture?.cohesion ?? 50) > 46) available.push("artist");
  if (hasAdv(tribe, "writing")) available.push("scribe");
  if (tribe.stateId != null && pop > 300) available.push("soldier");
  if ((tribe.urban?.buildings.port ?? 0) > 0 || hasAdv(tribe, "sailing")) {
    available.push("sailor");
  }
  const needBonus = (job: JobKind): number => {
    const foodNeed = clamp(1 - needs.foodRatio, 0, 1) * 34;
    switch (job) {
      case "hunter": case "gatherer": case "fisher": case "farmer": return foodNeed;
      case "builder": return needs.hasProject ? 30 : 4;
      case "artisan": return (tribe.tools < 62 ? 24 : 6) + (tribe.clothing < 55 ? 12 : 0);
      case "explorer": return needs.scarcity * 34 + 6;
      case "healer": return needs.sickCount > 3 ? 34 : 10;
      case "herder": return tribe.buildings.pens > 0 ? 18 : 0;
      default: return 0;
    }
  };
  const interest = (p: Resident, job: JobKind): number => {
    const pers = p.pers ?? ({} as Record<PersKey, number>);
    switch (job) {
      case "hunter": return (pers.brave ?? 50) * 0.42 + (pers.ambitious ?? 50) * 0.14;
      case "gatherer": return (pers.diligent ?? 50) * 0.4;
      case "fisher": return (pers.diligent ?? 50) * 0.3 + (pers.brave ?? 50) * 0.16;
      case "farmer": return (pers.diligent ?? 50) * 0.46 - (pers.curious ?? 50) * 0.12;
      case "artisan": return (pers.wise ?? 50) * 0.28 + (pers.greedy ?? 50) * 0.18;
      case "builder": return (pers.diligent ?? 50) * 0.36 + (pers.loyal ?? 50) * 0.18;
      case "healer": return (pers.loyal ?? 50) * 0.3 + (pers.wise ?? 50) * 0.26 - (pers.greedy ?? 50) * 0.14;
      case "explorer": return (pers.curious ?? 50) * 0.48 + (pers.brave ?? 50) * 0.3;
      case "herder": return (pers.diligent ?? 50) * 0.28 + (pers.loyal ?? 50) * 0.16;
      case "merchant": return (pers.greedy ?? 50) * 0.34 + (pers.curious ?? 50) * 0.3 +
        (pers.brave ?? 50) * 0.18;
      case "scholar": return (pers.wise ?? 50) * 0.44 + (pers.curious ?? 50) * 0.3;
      case "teacher": return (pers.loyal ?? 50) * 0.3 + (pers.wise ?? 50) * 0.34;
      case "physician": return (pers.wise ?? 50) * 0.36 + (pers.loyal ?? 50) * 0.24;
      case "astronomer": return (pers.curious ?? 50) * 0.44 + (pers.wise ?? 50) * 0.3;
      case "mathematician": return (pers.wise ?? 50) * 0.5 + (pers.diligent ?? 50) * 0.16;
      case "philosopher": return (pers.wise ?? 50) * 0.42 + (pers.curious ?? 50) * 0.34;
      case "priest": return (pers.loyal ?? 50) * 0.42 + (pers.wise ?? 50) * 0.2;
      case "artist": return (pers.curious ?? 50) * 0.4 + (pers.ambitious ?? 50) * 0.16;
      case "scribe": return (pers.diligent ?? 50) * 0.34 + (pers.wise ?? 50) * 0.28;
      case "official": return (pers.loyal ?? 50) * 0.3 + (pers.wise ?? 50) * 0.3;
      default: return 0;
    }
  };
  // demand quotas: the tribe needs so many hunters, farmers, healers...
  // people fill them by ability + interest, so professions stay balanced
  // against real needs instead of everyone crowding one trade
  const shares: Partial<Record<JobKind, number>> = {
    hunter: 0.15, gatherer: 0.19, fisher: 0.13,
    farmer: hasTech(tribe, "agriculture") ? 0.24 : 0.05,
    explorer: 0.05 + needs.scarcity * 0.07, herder: 0.07,
    merchant: 0.045 + (tribe.urban?.buildings.market ?? 0) * 0.02 +
      (tribe.urban?.buildings.port ?? 0) * 0.025,
    artisan: 0.1 + (tribe.urban?.buildings.workshop ?? 0) * 0.035,
    builder: (needs.hasProject || tribe.urban?.project ? 0.15 : 0.09) +
      (tribe.urban?.project ? 0.05 : 0),
    healer: (needs.sickCount > 3 ? 0.08 : 0.045) +
      (tribe.urban?.buildings.hospital ?? 0) * 0.03,
    scholar: 0.02 + (tribe.urban?.buildings.school ?? 0) * 0.03,
    teacher: 0.015 + (tribe.urban?.buildings.school ?? 0) * 0.028 +
      (tribe.urban?.buildings.academy ?? 0) * 0.02,
    physician: 0.012 + (tribe.urban?.buildings.hospital ?? 0) * 0.02,
    astronomer: 0.008 + (tribe.urban?.buildings.observatory ?? 0) * 0.02,
    mathematician: 0.01 + (tribe.edu?.academia ?? 0) / 2600,
    philosopher: 0.008 + (tribe.edu?.academia ?? 0) / 3000,
    priest: 0.014 + (tribe.urban?.buildings.temple ?? 0) * 0.022,
    artist: 0.012 + (tribe.urban?.tier ?? 0) * 0.006,
    scribe: 0.012 + (tribe.edu?.literacy ?? 0) / 2400,
    soldier: 0.028, sailor: 0.024,
  };
  const workers = members.filter((p) => p.age >= 13 && p.id !== tribe.leaderId &&
    p.job !== "official" && !p.armyId && !p.shipId && !p.expeditionId &&
    !((tribe.elders ?? []).includes(p.id) && p.age >= 48) &&
    !(p.age >= 62 && (p.pers?.wise ?? 0) > 58));
  const shareTotal = available.reduce((a, j) => a + (shares[j] ?? 0.05), 0) || 1;
  const quota = new Map<JobKind, number>();
  for (const job of available) {
    quota.set(job, Math.max(job === "healer" || job === "explorer" ? 1 : 0,
      Math.round((shares[job] ?? 0.05) / shareTotal * workers.length)));
  }
  const scoreOf = (p: Resident, job: JobKind) => p.skills[JOB_SKILL[job]] * 0.92 +
    interest(p, job) + needBonus(job) +
    (p.job === job ? 15 + (p.jobXp ?? 0) * 0.12 : 0) + r.range(0, 5);
  const ranked = workers.map((p) => {
    const scores = available.map((job) => ({ job, score: scoreOf(p, job) }))
      .sort((a, b) => b.score - a.score);
    return { p, scores, edge: (scores[0]?.score ?? 0) - (scores[1]?.score ?? 0) };
  }).sort((a, b) => b.edge - a.edge);
  for (const { p, scores } of ranked) {
    const pick = scores.find(({ job }) => (quota.get(job) ?? 0) > 0) ?? scores[0];
    if (!pick) continue;
    let finalJob = pick.job;
    if (pick.job !== p.job) {
      const current = scores.find(({ job }) => job === p.job);
      if (p.job === "none" || p.job === "child" || !current ||
          (quota.get(p.job) ?? 0) <= 0 || pick.score > current.score + 8) {
        if (p.age >= 16 && p.job !== "none" && p.job !== "child" && r.chance(0.3)) {
          addMem(p, `${s.year}年改行做${JOB_LABELS[pick.job]}`);
        }
        p.job = pick.job;
        p.jobXp = Math.round((p.jobXp ?? 0) * 0.35);
      } else finalJob = p.job; // hysteresis: keeps the old trade
    }
    quota.set(finalJob, (quota.get(finalJob) ?? 0) - 1);
  }
  for (const p of members) {
    if (p.age < 13) p.job = "child";
    else if (p.id === tribe.leaderId) p.job = "leader";
    else if (((tribe.elders ?? []).includes(p.id) && p.age >= 48) ||
        (p.age >= 62 && (p.pers?.wise ?? 0) > 58)) p.job = "elder";
  }
}

/** Seed bonds / jobs / elders for a tribe's members. Personal property is
 *  carved out of the public store (a transfer) only when asked. */
function seedSocial(s: WorldState, r: Rng, tribe: Tribe, members: Resident[], carve: boolean) {
  const byId = new Map(members.map((p) => [p.id, p]));
  for (const p of members) {
    if (p.spouseId != null) {
      const spouse = byId.get(p.spouseId);
      if (spouse && !(p.bonds ?? []).some((b) => b.id === spouse.id)) {
        setBond(s, p, spouse, "love", 52, "结为伴侣");
      }
    }
    for (const pid of p.parentIds) {
      const parent = byId.get(pid);
      if (parent && !(p.bonds ?? []).some((b) => b.id === pid)) {
        setBond(s, p, parent, "kin", 58, "血脉相连");
      }
    }
  }
  // first friendships / rivalries grow from character similarity
  const adults = members.filter((p) => p.age >= 14);
  for (const p of adults) {
    if ((p.bonds ?? []).length >= 5 || !r.chance(0.55)) continue;
    const other = r.pick(adults);
    if (!other || other.id === p.id) continue;
    const similarity = 100 - PERS_KEYS.reduce((a, k) =>
      a + Math.abs((p.pers?.[k] ?? 50) - (other.pers?.[k] ?? 50)), 0) / PERS_KEYS.length * 2.3;
    if ((p.pers?.ambitious ?? 0) > 64 && (other.pers?.ambitious ?? 0) > 64) {
      setBond(s, p, other, "rival", -26, "都想出人头地");
    } else if (similarity > 62) setBond(s, p, other, "friend", 26, "性情相投");
  }
  if (carve) {
    const totalStash = members.reduce((a, p) => a + wealthOf(p), 0);
    if (totalStash < 1 && adults.length) {
      // founding households hold a small private share of the common store
      for (const k of ["food", "hide", "wood"] as ResourceKind[]) {
        const pool = tribe.store[k] * 0.16;
        if (pool <= 0) continue;
        tribe.store[k] -= pool;
        const weights = adults.map((p) =>
          0.5 + (p.pers?.greedy ?? 50) / 70 + (p.id === tribe.leaderId ? 0.8 : 0));
        const totalWeight = weights.reduce((a, w) => a + w, 0) || 1;
        adults.forEach((p, i) => {
          p.stash[k] = r1(p.stash[k] + pool * (weights[i] ?? 1) / totalWeight);
        });
      }
    }
  }
  updateEldersAndHeir(s, tribe, members);
  assignJobs(s, r, tribe, members, {
    foodRatio: 0.8, scarcity: 0.3, hasProject: false, sickCount: 0,
    nodesByKind: { food: [], game: [], fish: s.nodes.filter((nd) =>
      nd.kind === "fish" && nd.known && distW(tribe.x, tribe.y, nd.x, nd.y) <= 10),
      water: [], wood: [], stone: [], ore: [] },
  });
  const leader = members.find((p) => p.id === tribe.leaderId);
  if (leader) leader.job = "leader";
}

/** Migrate an old save into the society layer in place: personality from
 *  recorded traits, jobs from skills, property carved from public stores,
 *  bonds from family records, culture read from the camp's environment. */
function ensureSocialLayer(s: WorldState, r?: Rng): boolean {
  if (!Array.isArray(s.figures)) s.figures = [];
  if ((s.socialVersion ?? 0) >= 1) return false;
  const rng = r ?? new Rng(s.rng);
  const all = [...(s.residents ?? []), ...(s.deadResidents ?? [])];
  for (const p of all) {
    if (!p.pers) p.pers = makePers(rng, p.traits ?? [], []);
    if (!p.job) p.job = p.age < 13 ? "child" : "none";
    if (p.jobXp == null) p.jobXp = 0;
    if (!p.stash) p.stash = emptyStore();
    if (p.goods == null) p.goods = 0;
    if (!Array.isArray(p.bonds)) p.bonds = [];
    if (!Array.isArray(p.mems)) p.mems = [...(p.log ?? [])].slice(-3);
    if (p.mentorId === undefined) p.mentorId = null;
    if (p.fame == null) p.fame = clamp(p.techs.length * 6 + p.children * 2, 0, 80);
    if (!Array.isArray(p.deeds)) p.deeds = [];
    if (p.title === undefined) p.title = null;
    if (!p.house) p.house = `${p.name.slice(0, 1)}氏`;
    if (p.rank == null) p.rank = 50;
  }
  // children take the family name of a recorded parent
  const byId = new Map(all.map((p) => [p.id, p]));
  for (const p of s.residents ?? []) {
    const parent = p.parentIds.map((id) => byId.get(id)).find(Boolean);
    if (parent && p.age < 30) p.house = parent.house;
  }
  for (const tribe of s.tribes ?? []) {
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (!tribe.gov) tribe.gov = "election";
    if (!Array.isArray(tribe.elders)) tribe.elders = [];
    if (tribe.heirId === undefined) tribe.heirId = null;
    if (tribe.leaderSince == null) tribe.leaderSince = s.year;
    if (tribe.legitimacy == null) tribe.legitimacy = clamp(38 + tribe.morale * 0.35, 10, 90);
    if (tribe.unrest == null) tribe.unrest = clamp(58 - tribe.morale * 0.45, 4, 80);
    if (!tribe.culture && civ) tribe.culture = deriveCulture(s, civ, tribe.x, tribe.y);
    if (!tribe.distribution) tribe.distribution = "均分共享";
    if (tribe.inequality == null) tribe.inequality = 0.14;
    if (tribe.market == null) tribe.market = 5;
    if (tribe.alive) {
      const members = tribeMembers(s, tribe.id);
      const leader = members.find((p) => p.id === tribe.leaderId);
      if (leader) leader.fame = clamp(leader.fame + 16, 0, 100);
      if (members.length) seedSocial(s, rng, tribe, members, true);
    }
  }
  for (const p of s.deadResidents ?? []) {
    if ((p.fame ?? 0) >= 24 && !s.figures.some((f) => f.id === p.id)) {
      const tribe = (s.tribes ?? []).find((t) => t.id === p.tribeId);
      s.figures.push({
        id: p.id, name: p.name, house: p.house, tribeName: tribe?.name ?? "已消亡的部落",
        civId: p.civId, bornYear: p.bornYear, diedYear: p.diedYear,
        title: p.title ?? "部落先贤", job: p.job, deeds: [...(p.deeds ?? [])], fame: p.fame,
      });
    }
  }
  s.socialVersion = 1;
  if (!r) s.rng = rng.s;
  return true;
}

function onResidentDeath(s: WorldState, p: Resident, cause: string) {
  const tribe = s.tribes.find((t) => t.id === p.tribeId);
  // inheritance: property passes to spouse and children, else to the tribe
  const heirs = s.residents.filter((q) => q.id !== p.id &&
    (q.id === p.spouseId || q.parentIds.includes(p.id)));
  const estate = wealthOf(p);
  if (p.stash && estate > 0.5) {
    if (heirs.length) {
      const spouse = heirs.find((q) => q.id === p.spouseId);
      for (const heir of heirs) {
        const share = spouse && heir.id === spouse.id ? 0.5
          : (spouse ? 0.5 : 1) / Math.max(1, heirs.length - (spouse ? 1 : 0));
        for (const k of Object.keys(p.stash) as ResourceKind[]) {
          heir.stash[k] = r1(heir.stash[k] + p.stash[k] * share);
        }
        heir.goods = r1((heir.goods ?? 0) + (p.goods ?? 0) * share);
        addMem(heir, `${s.year}年继承了${p.name}的部分财产`);
      }
      if (estate > 58 && tribe) {
        addEvent(s, "经济", `${p.name}的财产由家人继承`,
          `${p.house}${p.name}${cause}，留下的食物、兽皮与器物（约值${Math.round(estate)}）分给${heirs.map((h) => h.name).slice(0, 3).join("、")}等家人。`, tribe.civId);
      }
    } else if (tribe) {
      for (const k of Object.keys(p.stash) as ResourceKind[]) tribe.store[k] += p.stash[k];
    }
    p.stash = emptyStore(); p.goods = 0;
  }
  // grief and bond cleanup; apprentices lose their mentor
  for (const q of s.residents) {
    if (q.id === p.id) continue;
    const bond = (q.bonds ?? []).find((b) => b.id === p.id);
    if (bond) {
      if (bond.kind === "kin" || bond.kind === "love" || bond.v > 48) {
        addMem(q, `${s.year}年，${p.name}${cause}，我很难过`);
        q.morale = clamp(q.morale - 7, 0, 100);
      }
      q.bonds = q.bonds.filter((b) => b.id !== p.id);
    }
    if (q.mentorId === p.id) {
      q.mentorId = null;
      addMem(q, `${s.year}年，师父${p.name}${cause}`);
    }
  }
  if (tribe) {
    tribe.elders = (tribe.elders ?? []).filter((id) => id !== p.id);
    if (tribe.heirId === p.id) tribe.heirId = null;
    if ((p.fame ?? 0) >= 30 || (p.deeds ?? []).length >= 2 || tribe.leaderId === p.id) {
      if (!p.title) {
        p.title = (p.deeds ?? []).some((d) => d.includes("发明")) ? "发明家"
          : p.job === "healer" ? "仁心医者" : p.job === "explorer" ? "远行者"
          : tribe.leaderId === p.id ? "部落首领" : "部落先贤";
      }
      if (!Array.isArray(s.figures)) s.figures = [];
      if (!s.figures.some((f) => f.id === p.id)) {
        const nation = (s.states ?? []).find((n) => n.id === tribe.stateId);
        s.figures.push({
          id: p.id, name: p.name, house: p.house, tribeName: tribe.name,
          civId: p.civId, bornYear: p.bornYear, diedYear: s.year,
          title: p.title, job: p.job, deeds: [...(p.deeds ?? [])], fame: p.fame ?? 0,
          roleType: figureRoleType(p, nation?.rulerId === p.id),
          evaluation: clamp(38 + (p.fame ?? 0) * 0.55, 5, 97),
          evalNote: "同时代人的评价",
          stateName: nation?.name,
          achievements: [...(p.deeds ?? [])],
        });
        pushArchive(s, "人物", `${p.name}逝世`,
          `${p.house}${p.name}（${p.bornYear}–${s.year}年，${p.title}）${cause}。事迹：${(p.deeds ?? []).join("；") || "无"}。`,
          { civId: p.civId, tribeId: tribe.id, residentId: p.id,
            entityKind: "figure", entityId: p.id });
        if (s.figures.length > 120) {
          for (const old of s.figures.splice(0, s.figures.length - 120)) {
            pushArchive(s, "人物", `${old.name}历史档案`,
              `${old.house}${old.name}（${old.bornYear}–${old.diedYear ?? "?"}年，${old.title}）的档案转入永久历史库，后世评价${Math.round(old.evaluation ?? 50)}。`,
              { civId: old.civId, residentId: old.id, entityKind: "figure",
                entityId: old.id, payload: JSON.stringify(old) });
          }
        }
      }
      if (tribe.culture) tribe.culture.cohesion = clamp(tribe.culture.cohesion + 1.5, 5, 100);
    }
  }
}

function factionSplit(s: WorldState, r: Rng, tribe: Tribe, challenger: Resident,
  members: Resident[]): boolean {
  const pop = tribePopOf(members);
  const site = bestCampSite(s, r, tribe.x, tribe.y, 6, 14);
  if (!site) return false;
  const supporters = members.filter((q) => q.id !== tribe.leaderId && (
    q.id === challenger.id ||
    (q.bonds ?? []).some((b) => b.id === challenger.id && b.v > 26) ||
    ((q.pers?.ambitious ?? 0) > 68 && (q.pers?.loyal ?? 50) < 46)));
  let movedPop = 0;
  const movers: Resident[] = [];
  for (const q of [challenger, ...supporters.filter((x) => x.id !== challenger.id)]) {
    if (movedPop > pop * 0.38) break;
    movers.push(q); movedPop += q.n;
    const spouse = members.find((x) => x.id === q.spouseId);
    if (spouse && !movers.includes(spouse) && spouse.id !== tribe.leaderId) {
      movers.push(spouse); movedPop += spouse.n;
    }
  }
  if (movedPop < 42 || movers.length < 7) return false;
  const civ = s.civs.find((c) => c.id === tribe.civId);
  if (!civ) return false;
  const share = movedPop / Math.max(pop, 1);
  const childStore = emptyStore();
  for (const k of Object.keys(childStore) as ResourceKind[]) {
    childStore[k] = Math.round(tribe.store[k] * share);
    tribe.store[k] -= childStore[k];
  }
  const childTechs: Tribe["techs"] = {};
  for (const [id, slot] of Object.entries(tribe.techs)) {
    childTechs[id] = { m: Math.round(slot.m * 0.94), xp: Math.round(slot.xp * 0.88) };
  }
  // a secession far from the old capital, with enough people to stand
  // alone, becomes a new civilization rather than a rebellious province
  let ownerCiv = civ;
  if (distW(civ.x, civ.y, site.x, site.y) > 9 && movedPop > 70 &&
      s.civs.filter((c) => c.alive).length < 48 && r.chance(0.55)) {
    ownerCiv = makeCiv(s, r, Math.round(movedPop), { x: site.x, y: site.y }, civ);
    s.relations[relKey(civ.id, ownerCiv.id)] = Math.round(r.range(-32, -6));
  }
  const child = createTribe(s, r, ownerCiv, site.x, site.y, {
    parent: tribe, store: childStore, techs: childTechs,
  });
  child.buildings = { huts: Math.ceil(movedPop / 17), campfire: tribe.buildings.campfire,
    storage: 0, farms: 0, pens: 0 };
  child.tools = tribe.tools * 0.85; child.clothing = tribe.clothing * 0.85;
  child.herd = Math.round(tribe.herd * share); tribe.herd -= child.herd;
  if (tribe.culture) {
    child.culture = { ...tribe.culture, values: [...tribe.culture.values],
      cohesion: clamp(tribe.culture.cohesion - 4, 5, 100) };
  }
  child.gov = "election";
  child.legitimacy = 54; child.unrest = 18;
  const oldLeader = members.find((q) => q.id === tribe.leaderId);
  noteMigration(s, movedPop);
  for (const q of movers) {
    q.tribeId = child.id; q.civId = ownerCiv.id;
    q.x = site.x + r.range(-1, 1); q.y = site.y + r.range(-1, 1);
    addMem(q, `${s.year}年随${challenger.name}离开${tribe.name}，另建${child.name}`);
  }
  child.leaderId = challenger.id;
  child.leaderSince = s.year;
  challenger.job = "leader";
  challenger.fame = clamp((challenger.fame ?? 0) + 8, 0, 100);
  seedSocial(s, r, child, movers, false);
  if (oldLeader) setBond(s, challenger, oldLeader, "hate", -34, `${s.year}年权力斗争后决裂`);
  tribe.unrest = clamp((tribe.unrest ?? 40) - 22, 4, 100);
  tribe.legitimacy = clamp((tribe.legitimacy ?? 50) + 8, 0, 100);
  for (const nd of s.nodes) if (distW(site.x, site.y, nd.x, nd.y) <= 8) nd.known = true;
  addEvent(s, "权力", `${child.name}因权力斗争从${tribe.name}分裂`,
    `不满与野心积累到临界点：${challenger.name}带着约${Math.round(movedPop)}名支持者在${child.cityName}另建${child.name}，自任首领。` +
    `${ownerCiv.id !== civ.id ? `山高路远，他们自此成为独立文明${ownerCiv.name}。` : "两个部落同源同语，关系却降到冰点。"}`,
    ownerCiv.id);
  return true;
}

interface SocialCtx {
  foodRatio: number; scarcity: number; famine: boolean;
  assignment: Map<number, ActionKind>; hasProject: boolean; sickCount: number;
  nodesByKind: Record<NodeKind, ResourceNode[]>;
}

function tickSocialSeason(s: WorldState, r: Rng, tribe: Tribe, ctx: SocialCtx) {
  const members = tribeMembers(s, tribe.id);
  if (!members.length || !tribe.culture) return;
  const pop = tribePopOf(members);
  const adults = members.filter((p) => p.age >= 13);
  let minorEvents = 2;
  const minorEvent = (kind: string, title: string, body: string) => {
    if (minorEvents <= 0) return;
    minorEvents--;
    addEvent(s, kind, title, body, tribe.civId);
  };

  // ---- wealth ranks & inequality (social stratification) ----
  const byWealth = [...adults].sort((a, b) => wealthOf(a) - wealthOf(b));
  byWealth.forEach((p, i) => { p.rank = Math.round(i / Math.max(1, byWealth.length - 1) * 100); });
  const totalWealth = byWealth.reduce((a, p) => a + wealthOf(p), 0);
  if (byWealth.length > 4 && totalWealth > 1) {
    let cum = 0, gini = 0;
    byWealth.forEach((p, i) => { cum += wealthOf(p); gini += (i + 1) * wealthOf(p); });
    tribe.inequality = clamp((2 * gini) / (byWealth.length * totalWealth) -
      (byWealth.length + 1) / byWealth.length, 0, 0.85);
  } else tribe.inequality = clamp((tribe.inequality ?? 0.12) * 0.96, 0, 0.85);

  if (s.seasonCount % 2 === 0) updateEldersAndHeir(s, tribe, members);
  if (s.seasonCount % 4 === 0 || adults.some((p) => p.job === "none")) {
    assignJobs(s, r, tribe, members, ctx);
  }
  const leader = members.find((p) => p.id === tribe.leaderId);

  // ---- mentors & apprentices ----
  const apprenticeCount = new Map<number, number>();
  for (const p of members) if (p.mentorId != null) {
    apprenticeCount.set(p.mentorId, (apprenticeCount.get(p.mentorId) ?? 0) + 1);
  }
  const mentorPool = adults.filter((p) => p.age >= 24 && (p.pers?.wise ?? 0) > 56 &&
    (apprenticeCount.get(p.id) ?? 0) < 4);
  for (const youth of members.filter((p) => p.age >= 6 && p.age < 17)) {
    const mentorAlive = youth.mentorId != null && members.some((p) => p.id === youth.mentorId);
    if (mentorAlive || !mentorPool.length || !r.chance(0.3)) continue;
    const mentor = [...mentorPool].sort((a, b) =>
      ((b.pers?.wise ?? 50) + (b.fame ?? 0) * 0.5 + (youth.parentIds.includes(b.id) ? -30 : 0)) -
      ((a.pers?.wise ?? 50) + (a.fame ?? 0) * 0.5 + (youth.parentIds.includes(a.id) ? -30 : 0)))[0] as Resident;
    youth.mentorId = mentor.id;
    apprenticeCount.set(mentor.id, (apprenticeCount.get(mentor.id) ?? 0) + 1);
    setBond(s, youth, mentor, "trust", 18, `${s.year}年拜师`);
    addMem(youth, `${s.year}年拜${mentor.name}为师`);
    if ((mentor.fame ?? 0) > 40 && r.chance(0.25)) {
      minorEvent("社会", `${youth.name}拜${mentor.name}为师`,
        `${tribe.name}的${youth.name}成为${JOB_LABELS[mentor.job]}${mentor.name}的学徒，技艺与经验将在日常劳作中传递。`);
    }
  }

  // ---- bonds decay; daily interaction builds or erodes them ----
  for (const p of members) {
    if (!p.bonds) continue;
    for (const bond of p.bonds) {
      const decay = bond.kind === "kin" || bond.kind === "love" ? 0.996
        : bond.kind === "hate" || bond.kind === "rival" ? 0.994 : 0.986;
      bond.v = Math.round(bond.v * decay);
    }
    p.bonds = p.bonds.filter((b) => b.kind === "kin" || b.kind === "love" || Math.abs(b.v) >= 6);
  }
  const byId = new Map(members.map((p) => [p.id, p]));
  for (const p of adults) {
    const act = ctx.assignment.get(p.id);
    if (act !== "social" && act !== "teach" && act !== "care") continue;
    if (!r.chance(0.62)) continue;
    // partners: existing bonds first, then a random tribemate
    let partner: Resident | undefined;
    const bonded = (p.bonds ?? []).map((b) => byId.get(b.id)).filter(Boolean) as Resident[];
    if (bonded.length && r.chance(0.6)) partner = r.pick(bonded);
    else partner = r.pick(adults);
    if (!partner || partner.id === p.id) continue;
    const similarity = 100 - PERS_KEYS.reduce((a, k) =>
      a + Math.abs((p.pers?.[k] ?? 50) - (partner.pers?.[k] ?? 50)), 0) / PERS_KEYS.length * 2.3;
    let delta = (similarity - 67) / 7 + ((p.pers?.loyal ?? 50) - 50) / 26 +
      (act === "care" ? 2.2 : act === "teach" ? 1.6 : 1);
    if ((p.pers?.ambitious ?? 0) > 68 && (partner.pers?.ambitious ?? 0) > 68 &&
        act === "social") delta -= 5.2; // two climbers in one camp
    if ((p.pers?.greedy ?? 0) > 74 && (partner.rank ?? 50) > 78) delta -= 2.4; // envy
    const existing = (p.bonds ?? []).find((b) => b.id === partner.id);
    setBond(s, p, partner, existing?.kind === "kin" || existing?.kind === "love"
      ? existing.kind : delta >= 0 ? "friend" : "rival", delta,
      `${s.year}年${seasonName(s.season)}季${ACTION_LABELS[act]}`);
  }
  // cooperation: friends labouring side by side
  for (const p of adults) {
    const act = ctx.assignment.get(p.id);
    if (!act || !["build", "hunt", "farm", "gather"].includes(act)) continue;
    const mate = (p.bonds ?? []).find((b) => b.v > 44 && ctx.assignment.get(b.id) === act);
    if (mate && r.chance(0.4)) {
      p.morale = clamp(p.morale + 2.4, 0, 100);
      const other = byId.get(mate.id);
      if (other) setBond(s, p, other, "trust", 2, `${s.year}年并肩${ACTION_LABELS[act]}`);
    }
  }

  // ---- sharing, barter exchange, hoarding resentment ----
  const rich = adults.filter((p) => (p.stash?.food ?? 0) > 5);
  const hungry = adults.filter((p) => p.hunger > 56 && (p.stash?.food ?? 0) < 1.2);
  for (const p of hungry.slice(0, 14)) {
    // kin / friends share first (loyalty made material)
    const giver = rich.find((q) => q.id !== p.id && (q.pers?.loyal ?? 0) > 58 &&
      ((q.bonds ?? []).some((b) => b.id === p.id && b.v > 30) || q.parentIds.includes(p.id) ||
        p.parentIds.includes(q.id) || q.id === p.spouseId));
    if (giver && giver.stash.food > 2) {
      const gift = Math.min(giver.stash.food * 0.3, 2.4);
      giver.stash.food = r1(giver.stash.food - gift);
      p.stash.food = r1(p.stash.food + gift);
      p.hunger = clamp(p.hunger - gift * 13, 0, 100);
      setBond(s, p, giver, "trust", 6, `${s.year}年饥饿时得到${giver.name}的食物`);
      giver.fame = clamp((giver.fame ?? 0) + 0.5, 0, 100);
      continue;
    }
    // otherwise barter: hide / wood / ore / goods for food
    const seller = rich.find((q) => q.id !== p.id);
    if (!seller) continue;
    const payKind = (["hide", "ore", "wood", "stone"] as ResourceKind[])
      .find((k) => (p.stash?.[k] ?? 0) > 1.6);
    if (payKind) {
      const rate = payKind === "ore" ? 2.4 : payKind === "hide" ? 1.5 : 0.9;
      const pay = Math.min(p.stash[payKind] * 0.5, 2);
      const food = Math.min(seller.stash.food * 0.4, pay * rate);
      if (food > 0.4) {
        p.stash[payKind] = r1(p.stash[payKind] - pay);
        seller.stash[payKind] = r1(seller.stash[payKind] + pay);
        seller.stash.food = r1(seller.stash.food - food);
        p.stash.food = r1(p.stash.food + food);
        p.hunger = clamp(p.hunger - food * 12, 0, 100);
        tribe.market = clamp((tribe.market ?? 4) + 0.9, 0, 100);
        setBond(s, p, seller, "friend", 2.5, `${s.year}年以${RESOURCE_LABELS[payKind]}换食物`);
      }
    } else if ((p.goods ?? 0) > 1.2) {
      const pay = Math.min(p.goods * 0.5, 1.6);
      const food = Math.min(seller.stash.food * 0.4, pay * 1.8);
      if (food > 0.4) {
        p.goods = r1(p.goods - pay);
        seller.goods = r1((seller.goods ?? 0) + pay);
        seller.stash.food = r1(seller.stash.food - food);
        p.stash.food = r1(p.stash.food + food);
        tribe.market = clamp((tribe.market ?? 4) + 1.1, 0, 100);
      }
    }
  }
  if (ctx.famine && rich.length && hungry.length > 3) {
    const hoarder = [...rich].sort((a, b) =>
      (b.stash.food * (b.pers?.greedy ?? 50)) - (a.stash.food * (a.pers?.greedy ?? 50)))[0] as Resident;
    if ((hoarder.pers?.greedy ?? 0) > 62) {
      for (const p of hungry.slice(0, 5)) {
        setBond(s, p, hoarder, "rival", -9, `${s.year}年饥荒时${hoarder.name}囤积食物`);
      }
      tribe.unrest = clamp((tribe.unrest ?? 20) + 3.5, 0, 100);
      if (r.chance(0.3)) {
        minorEvent("经济", `${hoarder.name}囤积食物引发不满`,
          `饥荒中${hoarder.name}的私人存粮远超常人，挨饿的族人开始议论：公共仓库空了，私人的却满着。`);
      }
    }
  }
  // routine barter: surplus kinds swap against deficits between households
  for (let i = 0; i < Math.min(14, adults.length); i++) {
    const a = r.pick(adults), b = r.pick(adults);
    if (!a || !b || a.id === b.id || !a.stash || !b.stash) continue;
    const kinds = ["food", "hide", "wood", "stone", "ore"] as ResourceKind[];
    const giveA = kinds.find((k) => a.stash[k] > 3 && b.stash[k] < 1.2);
    const giveB = kinds.find((k) => k !== giveA && b.stash[k] > 3 && a.stash[k] < 1.2);
    if (giveA && giveB) {
      const amtA = Math.min(a.stash[giveA] * 0.3, 2.2);
      const amtB = Math.min(b.stash[giveB] * 0.3, 2.2);
      a.stash[giveA] = r1(a.stash[giveA] - amtA); b.stash[giveA] = r1(b.stash[giveA] + amtA);
      b.stash[giveB] = r1(b.stash[giveB] - amtB); a.stash[giveB] = r1(a.stash[giveB] + amtB);
      tribe.market = clamp((tribe.market ?? 4) + 0.95, 0, 100);
      if (r.chance(0.3)) setBond(s, a, b, "friend", 1.8, `${s.year}年交换${RESOURCE_LABELS[giveA]}与${RESOURCE_LABELS[giveB]}`);
    } else if ((a.goods ?? 0) > 3 && b.stash.food > 4 && a.stash.food < 1) {
      const pay = Math.min(a.goods * 0.3, 1.4);
      const food = Math.min(b.stash.food * 0.3, pay * 1.7);
      a.goods = r1(a.goods - pay); b.goods = r1((b.goods ?? 0) + pay);
      b.stash.food = r1(b.stash.food - food); a.stash.food = r1(a.stash.food + food);
      tribe.market = clamp((tribe.market ?? 4) + 0.7, 0, 100);
    }
  }
  tribe.market = clamp((tribe.market ?? 4) * 0.985, 0, 100);

  // ---- disputes from rivalries under scarcity; elders mediate ----
  const rivalPairs: [Resident, Resident, number][] = [];
  for (const p of adults) {
    for (const b of p.bonds ?? []) {
      if (b.v < -34 && p.id < b.id) {
        const other = byId.get(b.id);
        if (other) rivalPairs.push([p, other, b.v]);
      }
    }
  }
  for (const [a, b, v] of rivalPairs.slice(0, 3)) {
    const tension = clamp((-v - 30) / 90 + ctx.scarcity * 0.32 + (tribe.unrest ?? 20) / 260, 0, 0.85);
    if (!r.chance(tension * 0.5)) continue;
    const mediated = (tribe.legitimacy ?? 50) > 58 && (tribe.elders ?? []).length >= 2 && r.chance(0.62);
    if (mediated) {
      setBond(s, a, b, "rival", 11, `${s.year}年经长老调解和解`);
      a.morale = clamp(a.morale + 3, 0, 100); b.morale = clamp(b.morale + 3, 0, 100);
      if (r.chance(0.3)) {
        minorEvent("社会", `长老调解了${a.name}与${b.name}的争执`,
          `积怨已久的两人为猎物分配吵到动手，长老们在篝火旁听完双方的话，重新划定了份额。`);
      }
    } else {
      const hurt = r.range(5, 15);
      a.health = clamp(a.health - hurt, 2, 100);
      b.health = clamp(b.health - hurt * r.range(0.5, 1.2), 2, 100);
      a.morale = clamp(a.morale - 6, 0, 100); b.morale = clamp(b.morale - 6, 0, 100);
      setBond(s, a, b, "hate", -10, `${s.year}年发生冲突`);
      addMem(a, `${s.year}年与${b.name}发生冲突`);
      addMem(b, `${s.year}年与${a.name}发生冲突`);
      tribe.unrest = clamp((tribe.unrest ?? 20) + 2.6, 0, 100);
      if (r.chance(0.42)) {
        minorEvent("社会", `${a.name}与${b.name}发生争执`,
          `${ctx.scarcity > 0.4 ? "资源紧张" : "积怨"}让${a.name}与${b.name}在营地里动了手，两人都受了伤，仇恨更深了。`);
      }
    }
  }

  // ---- healers tend the sick ----
  const healers = adults.filter((p) => p.job === "healer");
  if (healers.length && ctx.sickCount > 0) {
    const power = healers.reduce((a, p) => a + 0.6 + (p.pers?.wise ?? 50) / 90, 0);
    for (const p of members.filter((q) => q.sick > 0)) {
      p.health = clamp(p.health + power * 2.2, 0, 100);
      if (r.chance(clamp(power * 0.14, 0, 0.5))) {
        p.sick = 0;
        const healer = healers[0] as Resident;
        setBond(s, p, healer, "trust", 8, `${s.year}年被${healer.name}治愈`);
        healer.fame = clamp((healer.fame ?? 0) + 0.8, 0, 100);
        addMem(p, `${s.year}年生病时得到医者${healer.name}照料`);
      }
    }
  }

  // ---- festival: real food from the store, real cohesion ----
  const culture = tribe.culture;
  if (s.season === culture.festivalSeason && tribe.store.food > pop * 1.12) {
    const feast = Math.min(pop * 0.13, (tribe.store.food - pop * 0.95) * 0.35);
    if (feast > pop * 0.03) {
      tribe.store.food -= feast;
      culture.cohesion = clamp(culture.cohesion + 1.2, 5, 100);
      for (const p of members) p.morale = clamp(p.morale + 4.5, 0, 100);
      for (let i = 0; i < Math.min(10, adults.length); i++) {
        const a = r.pick(adults), b = r.pick(adults);
        if (a && b && a.id !== b.id) setBond(s, a, b, "friend", 3, `${s.year}年${culture.festival}共饮`);
      }
      if (r.chance(0.16)) {
        minorEvent("文化", `${tribe.name}庆祝${culture.festival}`,
          `族人取出${Math.round(feast)}份食物设宴，围着${culture.totem}图腾歌唱。${culture.festivalOrigin}——这个节日把分散的家庭重新连在一起。`);
      }
    }
  }
  culture.cohesion = clamp(culture.cohesion + (tribe.morale - 55) * 0.008 -
    (tribe.unrest ?? 20) * 0.01 + (50 - culture.cohesion) * 0.02, 5, 100);

  // ---- power: legitimacy, unrest, distribution, governance evolution ----
  const avgHunger = members.reduce((a, p) => a + p.hunger * p.n, 0) / Math.max(pop, 1);
  const legitimacyTarget = leader ? clamp(
    17 + (leader.fame ?? 0) * 0.32 + tribe.morale * 0.27 + ctx.foodRatio * 13 -
    tribe.inequality * 32 - ((leader.pers?.greedy ?? 50) - 50) * 0.26 +
    culture.cohesion * 0.14 + (tribe.gov === "hereditary" ? (tribe.heirId ? 6 : -9) : 0), 2, 97) : 30;
  tribe.legitimacy = clamp((tribe.legitimacy ?? 55) + (legitimacyTarget - (tribe.legitimacy ?? 55)) * 0.22, 0, 100);
  const unrestTarget = clamp(avgHunger * 0.46 + tribe.inequality * 46 +
    (100 - tribe.legitimacy) * 0.34 + (ctx.famine ? 17 : 0) - culture.cohesion * 0.15, 0, 100);
  tribe.unrest = clamp((tribe.unrest ?? 20) + (unrestTarget - (tribe.unrest ?? 20)) * 0.2, 0, 100);

  const newDistribution = (tribe.gov === "hereditary" || tribe.gov === "chiefdom") &&
      tribe.inequality > 0.3 ? "首领分配"
    : (tribe.market ?? 0) > 34 || hasTech(tribe, "agriculture") ? "按劳分配" : "均分共享";
  if (newDistribution !== tribe.distribution) {
    tribe.distribution = newDistribution;
    minorEvent("经济", `${tribe.name}的分配方式变为${newDistribution}`,
      newDistribution === "首领分配" ? `财富分化加剧，首领与长老开始主导猎物与物资的分配，普通族人分到的私人份额变少。`
        : newDistribution === "按劳分配" ? `交换日益频繁，能干的人能留下更多自己的劳动成果，个人财产开始积累。`
        : `族人重新约定：猎物与采集物先入公共仓库，再按人头均分。`);
  }

  if (s.season === 3 && leader) { // yearly institutional change
    const reign = s.year - (tribe.leaderSince ?? s.year);
    let nextGov: GovKind | null = null;
    let reason = "";
    if (tribe.gov === "election" && pop >= 265 && (tribe.elders ?? []).length >= 4 && culture.cohesion >= 52) {
      nextGov = "council"; reason = `人口增至${Math.round(pop)}，单靠首领一人难以裁决所有纠纷，德高望重的长者开始共同议事`;
    } else if ((tribe.gov === "election" || tribe.gov === "chiefdom") && reign >= 12 &&
        tribe.heirId && tribe.legitimacy >= 52 && tribe.inequality >= 0.27) {
      nextGov = "hereditary"; reason = `${leader.name}统治${reign}年威望稳固，其子嗣已被确立为继承人，权力开始在家族内传递`;
    } else if (tribe.gov === "council" && tribe.heirId && tribe.legitimacy >= 60 &&
        (leader.pers?.ambitious ?? 0) > 60 && tribe.inequality >= 0.33) {
      nextGov = "hereditary"; reason = `${leader.name}凭借威望与财富压过长老议会，把继承权留给了自己的家族`;
    } else if (tribe.gov === "election" && pop >= 130 && (leader.fame ?? 0) >= 29 &&
        tribe.legitimacy >= 55 && (leader.pers?.ambitious ?? 0) > 56) {
      nextGov = "chiefdom"; reason = `${leader.name}的声望远超常人，推举逐渐变成对强者的拥戴`;
    } else if (tribe.gov === "chiefdom" && pop >= 330 && (tribe.elders ?? []).length >= 4) {
      nextGov = "council"; reason = `部落壮大后，长老们要求分享决策权，酋长的独断被议事传统约束`;
    } else if (tribe.gov === "hereditary" && tribe.legitimacy < 32 && tribe.unrest > 58) {
      nextGov = culture.cohesion > 48 ? "council" : "election";
      reason = `世袭统治失去人心，族人迫使权力重新回到${nextGov === "council" ? "长老议会" : "全体推举"}手中`;
    }
    if (nextGov && nextGov !== tribe.gov) {
      tribe.gov = nextGov;
      updateEldersAndHeir(s, tribe, members);
      addEvent(s, "权力", `${tribe.name}的治理形态变为${GOV_LABELS[nextGov]}`,
        `${reason}。${tribe.name}自此实行${GOV_LABELS[nextGov]}，这将改变首领的产生方式与物资分配。`, tribe.civId);
      if (leader) addMem(leader, `${s.year}年，部落治理变为${GOV_LABELS[nextGov]}`);
    }
  }

  // ---- power struggle: ambitious rivals challenge a weak leader ----
  if (leader && tribe.unrest > 45 && tribe.legitimacy < 55 && r.chance((tribe.unrest - 40) / 120)) {
    const challenger = adults
      .filter((p) => p.id !== leader.id && p.age >= 20 && p.age <= 60 &&
        (p.pers?.ambitious ?? 0) > 60 && (p.fame ?? 0) > 14)
      .sort((a, b) => leaderScore(s, tribe, b) - leaderScore(s, tribe, a))[0];
    if (challenger) {
      const leaderPower = leaderScore(s, tribe, leader) + tribe.legitimacy * 0.55;
      const challengerPower = leaderScore(s, tribe, challenger) + tribe.unrest * 0.5;
      if (challengerPower > leaderPower) {
        const oldLeader = leader;
        tribe.leaderId = challenger.id;
        tribe.leaderSince = s.year;
        challenger.job = "leader";
        oldLeader.job = oldLeader.age >= 52 ? "elder" : "none";
        challenger.fame = clamp((challenger.fame ?? 0) + 9, 0, 100);
        oldLeader.fame = clamp((oldLeader.fame ?? 0) - 8, 0, 100);
        oldLeader.morale = clamp(oldLeader.morale - 18, 0, 100);
        setBond(s, challenger, oldLeader, "hate", -30, `${s.year}年权力更替`);
        addMem(challenger, `${s.year}年在族人的不满中取代${oldLeader.name}成为首领`);
        addMem(oldLeader, `${s.year}年被${challenger.name}夺走首领之位`);
        tribe.legitimacy = 46;
        tribe.unrest = clamp(tribe.unrest - 16, 4, 100);
        updateEldersAndHeir(s, tribe, members);
        addEvent(s, "权力", `${challenger.name}取代${oldLeader.name}成为${tribe.name}首领`,
          `饥饿与不满削弱了${oldLeader.name}的威望，野心勃勃的${challenger.name}（声望${(challenger.fame ?? 0).toFixed(0)}）得到多数家庭支持，权力在篝火旁完成更替。`,
          tribe.civId);
      } else if (challengerPower > leaderPower * 0.82 && pop > 150 && r.chance(0.55)) {
        factionSplit(s, r, tribe, challenger, members);
      } else {
        challenger.morale = clamp(challenger.morale - 12, 0, 100);
        challenger.fame = clamp((challenger.fame ?? 0) - 5, 0, 100);
        setBond(s, challenger, leader, "hate", -16, `${s.year}年挑战首领失败`);
        addMem(challenger, `${s.year}年挑战首领${leader.name}失败`);
        if (r.chance(0.5)) {
          minorEvent("权力", `${challenger.name}挑战首领失败`,
            `${challenger.name}试图动摇${leader.name}的地位，但支持者不够。${leader.name}的威望暂时稳住了部落，裂痕却已留下。`);
        }
      }
    }
  }

  // ---- culture evolves from lived experience (yearly, one change) ----
  if (s.season === 0) {
    const civ = s.civs.find((c) => c.id === tribe.civId);
    const recentFamine = s.seasonCount - tribe.lastFamineSeason <= 10;
    let changed: string | null = null;
    if (civ && civ.faith > 58 && culture.faith !== "造物主传说") {
      culture.faith = "造物主传说";
      changed = `神迹与灾变让族人确信世界之外有注视者，${culture.totem}图腾旁开始供奉造物主的象征`;
    } else if (recentFamine && culture.tabooId !== "saveSeed" && hasTech(tribe, "agriculture")) {
      culture.taboo = "禁止吃掉留作种子的粮食"; culture.tabooId = "saveSeed";
      changed = `饥荒的记忆刻进习俗：再饿也不能动种子粮`;
    } else if (recentFamine && culture.faith !== "大地母神" && culture.faith !== "造物主传说") {
      culture.faith = "大地母神";
      changed = `饥荒之后，族人向大地祈求丰收，信仰转向大地母神`;
    } else if ((recentFamine || tribe.unrest > 46) && tribe.deaths > pop * 0.4 &&
        culture.faith !== "祖先之灵" && culture.faith !== "造物主传说" && r.chance(0.45)) {
      culture.faith = "祖先之灵";
      culture.festival = "祭祖节"; culture.festivalSeason = 3;
      culture.festivalOrigin = "纪念在灾变与迁徙中逝去的先人";
      changed = `逝者太多，族人开始祭祀祖先之灵，冬夜的祭祖节成为最重要的日子`;
    } else if (tribe.parentTribeId != null && s.year - tribe.foundedYear > 28) {
      const parent = s.tribes.find((t) => t.id === tribe.parentTribeId);
      if (parent?.culture && parent.culture.language === culture.language) {
        culture.language = `${tribe.name.slice(0, 1)}${culture.language.slice(1)}`;
        changed = `与母部落分离多年，口音与词汇悄悄分化，${culture.language}成为独立的方言`;
      }
    }
    if (changed) {
      culture.cohesion = clamp(culture.cohesion + 2.5, 5, 100);
      if (leader) addMem(leader, `${s.year}年，部落文化发生变化`);
      addEvent(s, "文化", `${tribe.name}的文化发生演变`, `${changed}。`, tribe.civId);
    }
    // thinkers: wisdom + audience + language produce ideas with real effects
    const thinker = adults.filter((p) => (p.pers?.wise ?? 0) > 76 && (p.fame ?? 0) > 26 &&
      hasTech(tribe, "language")).sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0))[0];
    if (thinker && r.chance(0.3)) {
      if (!thinker.title) thinker.title = "思想家";
      thinker.fame = clamp((thinker.fame ?? 0) + 6, 0, 100);
      addDeed(thinker, `${s.year}年提出关于${culture.faith}与部落秩序的思想`);
      culture.cohesion = clamp(culture.cohesion + 3.5, 5, 100);
      const domain = TECH_DEFS.filter((d) => (tribe.techs[d.id]?.m ?? 0) < 22)
        .sort((a, b) => (tribe.techs[b.id]?.xp ?? 0) / b.threshold -
          (tribe.techs[a.id]?.xp ?? 0) / a.threshold)[0];
      const domainSlot = domain ? tribe.techs[domain.id] : undefined;
      if (domain && domainSlot) domainSlot.xp += domain.threshold * 0.05;
      minorEvent("文化", `${thinker.name}的思想在${tribe.name}流传`,
        `${thinker.name}（智慧${(thinker.pers?.wise ?? 0).toFixed(0)}）在篝火旁讲述对${culture.faith}、生死与部落秩序的理解，年轻人把他的话记在心里，凝聚力随之增强。`);
    }
    // fame slowly fades unless renewed by deeds
    for (const p of adults) p.fame = clamp((p.fame ?? 0) * 0.985, 0, 100);
    if (leader && tribe.legitimacy > 62) {
      leader.fame = clamp((leader.fame ?? 0) + 0.9, 0, 100);
    }
  }

  // personal stores are eaten from and spoil: property accumulates, but
  // food in a hut does not keep forever, which bounds inequality
  const stashSpoil = hasTech(tribe, "storage") ? 0.035 : 0.075;
  for (const p of members) {
    if (!p.stash) continue;
    if (p.stash.food > 0) {
      const snack = Math.min(p.stash.food * 0.16, 0.4 * p.n);
      p.stash.food = r1((p.stash.food - snack) * (1 - stashSpoil));
      p.hunger = clamp(p.hunger - snack * 6, 0, 100);
    }
    p.stash.water = r1(p.stash.water * 0.9);
    p.stash.hide = r1(p.stash.hide * 0.985);
    p.stash.wood = r1(p.stash.wood * 0.99);
    p.goods = r1((p.goods ?? 0) * 0.968);
    for (const k of Object.keys(p.stash) as ResourceKind[]) {
      if (p.stash[k] < 0.05) p.stash[k] = 0;
      else if (p.stash[k] > 260) p.stash[k] = 260;
    }
    if ((p.goods ?? 0) > 220) p.goods = 220;
  }
}

function tickResidentsSeason(s: WorldState, r: Rng) {
  ensureResidentLayer(s, r);
  // Integer season age, applied once to everyone alive at the season's
  // start — tribe members, wanderers, soldiers, sailors and explorers
  // alike. Newborns created during the season start ageing next season,
  // so four seasons always add exactly one year.
  for (const p of s.residents) ageOneSeason(p);
  tickHazards(s, r); // climate -> hazards -> per-tribe environmental effects
  // natural regeneration with seasonal rhythm
  const regenSeason = [1.15, 1.3, 1.05, 0.42];
  for (const nd of s.nodes) {
    const factor = nd.kind === "water" ? [1.2, 0.85, 0.9, 0.7][s.season] as number
      : nd.kind === "wood" ? [1.1, 1.25, 0.9, 0.55][s.season] as number
      : nd.kind === "stone" || nd.kind === "ore" ? 1
      : regenSeason[s.season] as number;
    const rainMul = nd.kind === "food" || nd.kind === "game" || nd.kind === "water" || nd.kind === "wood"
      ? clamp(1 + (s.rainfall ?? 0) * 0.42, 0.35, 1.5) : 1;
    nd.amount = Math.min(nd.capacity, nd.amount + nd.regen * factor * rainMul * (0.55 + s.climate * 0.16));
  }
  for (const tribe of [...s.tribes]) {
    if (tribe.alive) tickTribeSeason(s, r, tribe);
  }
  // wanderers forage and drift toward water / other people
  for (const p of s.residents.filter((q) => q.tribeId == null)) {
    p.hunger = clamp(p.hunger + r.range(6, 20), 0, 100);
    const target = s.nodes.filter((nd) => (nd.kind === "food" || nd.kind === "water") && nd.amount > 30)
      .sort((a, b) => distW(p.x, p.y, a.x, a.y) - distW(p.x, p.y, b.x, b.y))[0];
    if (target) {
      p.x = r1(p.x + clamp(target.x - p.x, -2.2, 2.2));
      p.y = r1(clamp(p.y + clamp(target.y - p.y, -1.6, 1.6), 1, H - 2));
      if (distW(p.x, p.y, target.x, target.y) < 1.6) {
        const take = Math.min(target.amount, 5 * p.n);
        target.amount -= take;
        p.hunger = clamp(p.hunger - take * 7, 0, 100);
      }
    }
    p.act = { kind: "wander", x: p.x, y: p.y, nodeId: target?.id ?? null };
    if (p.hunger > 94 && r.chance(0.06)) killResident(s, p, "在荒野中饿死");
  }
  invalidateResidentIndex(s);
  tribeDynamics(s, r);
  invalidateResidentIndex(s);
  tickWorldSeason(s, r); // territory, diplomacy, trade, conflict, culture
  invalidateResidentIndex(s);
  // civ extinction when its last tribe is gone
  for (const civ of s.civs) {
    if (!civ.alive) continue;
    const hasTribe = s.tribes.some((t) => t.civId === civ.id && t.alive &&
      tribeMembers(s, t.id).length > 0);
    if (!hasTribe) {
      civ.alive = false; civ.diedYear = s.year; civ.pop = 0;
      addEvent(s, "灭亡", `${civ.name}灭亡了`,
        `${civ.name}的最后一个部落熄灭了篝火。他们的语言、${civ.religion}与技艺，只留在遗迹与邻国的歌谣里。`, civ.id);
      for (const p of s.people) if (p.civId === civ.id && p.alive) { p.alive = false; p.diedYear = s.year; }
    }
  }
  aggregateAll(s);
}

/** Advance the unified world clock by seasons. Resident labour, resources,
 *  births and tech run every season; civ-level diplomacy / eras run yearly.
 *  This is the single path used by play, fast-forward, offline catch-up and
 *  the daily background job. */
export function advanceSeasons(s: WorldState, seasons: number): void {
  ensureResidentLayer(s);
  const r = new Rng(s.rng);
  const capped = Math.max(1, Math.min(2000, Math.round(seasons)));
  const startedAt = performance.now();
  for (let i = 0; i < capped; i++) {
    const seasonStarted = performance.now();
    tickResidentsSeason(s, r);
    s.seasonCount++;
    s.season++;
    if (s.season > 3) {
      s.season = 0;
      s.year++;
      tickYearBody(s, r);
      invalidateResidentIndex(s);
    }
    const st = ensureStats(s);
    const ms = performance.now() - seasonStarted;
    st.lastSeasonMs = Math.round(ms * 10) / 10;
    st.seasonsTimed++;
    st.avgSeasonMs = Math.round(
      (st.avgSeasonMs + (ms - st.avgSeasonMs) / Math.min(st.seasonsTimed, 400)) * 10) / 10;
  }
  const st = ensureStats(s);
  st.lastAdvanceSeasons = capped;
  st.lastAdvanceMs = Math.round(performance.now() - startedAt);
  s.rng = r.s;
}

// ---------- simulation tick (1 year: diplomacy, eras, notables) ----------
function tickYearBody(s: WorldState, r: Rng) {
  s.climate = Math.max(-1, Math.min(1, s.climate + r.range(-0.02, 0.02)));
  const alive = s.civs.filter((c) => c.alive);

  tickStateYear(s, r); // states, economy, law, diplomacy
  tickCultureYear(s, r, cultureCtx()); // religions, languages, ideologies
  tickAcademiaYear(s, r, cultureCtx()); // education, research, works
  tickHeritageYear(s, r, cultureCtx()); // wonders, ruins, archaeology
  // empire layer: administration, military, maritime, discovery,
  // commerce, transport — then era judgement reads the whole picture
  const ectx = empireCtx();
  tickTransportYear(s, r, ectx);
  tickEmpireYear(s, r, ectx);
  tickMilitaryYear(s, r, ectx);
  tickMaritimeYear(s, r, ectx);
  tickKnowledgeYear(s, r, ectx);
  tickExpeditionsYear(s, r, ectx);
  tickOverseasYear(s, r, ectx);
  tickCommerceYear(s, r, ectx);
  judgeEras(s, r);
  if (s.year % 10 === 0) {
    recordPowerHistory(s);
    recordNationHistory(s);
  }
  for (const civ of alive) {
    // population / food / wealth / stability / military are aggregates of the
    // resident layer (computed each season); nothing grows here by itself.
    aggregateCiv(s, civ);
    const era = civ.eraIdx ?? 0;
    const tribes = s.tribes.filter((t) => t.civId === civ.id && t.alive);
    const socialLabor = tribes.reduce((a, t) => a + (t.labor.social ?? 0) + (t.labor.teach ?? 0), 0);
    civ.culture += socialLabor * 0.012 + era * 0.04;
    // later-era inventions are driven by residents' research labour, not time
    const researchers = tribes.reduce((a, t) => a + (t.labor.research ?? 0), 0);
    if (era >= 1 && researchers > 2 && r.chance(clamp(researchers / 430, 0.015, 0.18))) {
      const pool = (INVENTIONS[era] ?? []).filter((i) => !civ.inventions.includes(i));
      if (pool.length) {
        const inv = r.pick(pool);
        civ.inventions.push(inv);
        civ.tech += 0.7; civ.culture += 2;
        addEvent(s, "发明", `${civ.name}发明了${inv}`, `钻研者们在作坊与田野的实践中摸索出${inv}，${civ.name}的生活方式随之改变。`, civ.id);
        const talent = s.people.find((p) => p.civId === civ.id && p.alive && p.id !== civ.leaderId);
        if (talent && r.chance(0.6)) talent.achievements.push(`发明${inv}`);
      }
    }
    // revolution: misery boils over; inside a state it becomes a regime
    // crisis handled by the state layer (reform, coup or collapse)
    if (civ.stability < 20 && civ.pop > 500 && r.chance(0.05)) {
      const deaths = damageCiv(s, r, civ, 0.05, "在动荡中死去");
      const nation = (s.states ?? []).find((n) => n.alive &&
        tribes.some((t) => n.tribeIds.includes(t.id)));
      if (nation) {
        nation.legitimacy = clamp(nation.legitimacy - 26, 0, 100);
        nation.satisfaction = clamp(nation.satisfaction - 14, 0, 100);
        nation.crisisYears += 2;
        addEvent(s, "革命", `${nation.name}爆发动荡`,
          `饥饿与不满点燃了${nation.name}，约${Math.round(deaths)}人在动荡中死去。${nation.rulerName}的统治摇摇欲坠，改革、政变或分裂都可能接踵而至。`, civ.id);
        addChronicle(s, "革命", `${nation.name}爆发动荡，统治合法性崩塌`);
      } else {
        for (const t of tribes) {
          t.morale = clamp(t.morale + 10, 0, 100);
          t.unrest = clamp((t.unrest ?? 30) - 18, 0, 100);
          t.legitimacy = clamp((t.legitimacy ?? 50) - 16, 0, 100);
        }
        addEvent(s, "革命", `${civ.name}爆发动荡`,
          `饥饿与不满点燃了${civ.name}，约${Math.round(deaths)}人在动荡中死去。旧首领的威望扫地，各部落重新推举领袖。`, civ.id);
      }
    }
    // hidden discoveries
    for (const ruin of s.ruins) {
      if (!ruin.discovered && Math.hypot(ruin.x - civ.x, ruin.y - civ.y) < civ.territory + 4 && r.chance(0.008 + era * 0.004)) {
        ruin.discovered = true; ruin.discoveredYear = s.year;
        civ.tech += 6 + era * 3; civ.culture += 8; civ.faith = Math.min(100, civ.faith + 9);
        s.discoveries.push(`${ruin.name}（${s.year}年 · ${civ.name}）`);
        addEvent(s, "发现", `${civ.name}发现了${ruin.name}`, `在${ruin.kind}深处，他们找到了不属于这个时代的痕迹。知识如潮水涌入，关于造物主的传说也随之疯长。`, civ.id);
        if (ruin.kind === "平行之门" && !civ.special) {
          civ.special = "维度科技";
          addEvent(s, "发现", `${civ.name}触碰了世界边界`, `巨门之后并非另一片土地。${civ.name}的学者开始研究维度科技——一条不属于任何时代树的隐藏路线。`, civ.id);
        }
        if (ruin.kind === "地下世界" && !civ.special) civ.special = "地心生态科技";
      }
    }
    // creator research / breakthrough at high eras
    if (civ.tech >= 520 && era >= 4 && r.chance(0.01) && !s.discoveries.some((d) => d.includes("造物主观测"))) {
      s.discoveries.push(`造物主观测计划（${s.year}年 · ${civ.name}）`);
      civ.faith = Math.min(100, civ.faith + 12);
      addEvent(s, "发现", `${civ.name}开始研究造物主的存在`, `他们的仪器捕捉到了世界之外的注视。宗教与科学第一次站在同一张桌前。`, civ.id);
    }
    if (civ.tech >= 820 && era >= 4 && r.chance(0.008) && !s.discoveries.some((d) => d.includes("外星"))) {
      s.discoveries.push(`外星文明接触（${s.year}年 · ${civ.name}）`);
      civ.tech += 40;
      addEvent(s, "接触", `${civ.name}收到来自星海的信号`, `信号重复着质数序列。${civ.name}向深空回以问候，文明的边界从此不再是天空。`, civ.id);
    }
  }

  const civs = s.civs.filter((c) => c.alive);
  // diplomacy / trade / war run seasonally at tribe level (world layer);
  // civ relations are aggregated from tribe relations there.
  // disasters arise seasonally from climate & environment (hazard layer)
  // prosperity is recognised from real surpluses, not conjured
  if (r.chance(0.05) && civs.length) {
    const civ = r.pick(civs);
    if (civ.food > civ.pop * 1.7 && civ.stability > 58) {
      civ.culture += 4;
      for (const t of s.tribes.filter((t) => t.civId === civ.id && t.alive)) {
        t.morale = clamp(t.morale + 6, 0, 100);
      }
      addEvent(s, "繁荣", `${civ.name}迎来黄金年代`,
        `仓库充盈、篝火彻夜不熄，${civ.cities[0]?.name ?? "都城"}的居民有余力歌唱、生育与钻研技艺。`, civ.id);
    }
  }
  // exploration: new continent (goods carried home by real travellers)
  if (r.chance(0.014) && civs.length) {
    const civ = r.pick(civs);
    const explorers = s.tribes.filter((t) => t.civId === civ.id && t.alive)
      .reduce((a, t) => a + (t.labor.explore ?? 0), 0);
    if ((civ.eraIdx ?? 0) >= 2 && explorers > 3) {
      const tribe = s.tribes.find((t) => t.civId === civ.id && t.alive);
      let found = 0;
      for (const nd of s.nodes) if (!nd.known && r.chance(0.05)) { nd.known = true; found++; }
      if (tribe) tribe.explored += 60;
      civ.culture += 5;
      addEvent(s, "探索", `${civ.name}的船队抵达未知大陆`,
        `海图之外还有土地。探索者带回新海岸的方位与${found}处资源点的消息——财富还在地里，等着下一支队伍去取。世界在他们眼中变大了。`, civ.id);
    }
  }

  // people lifecycle
  for (const p of s.people) {
    if (!p.alive) continue;
    p.age = s.year - p.bornYear;
    const civ = s.civs.find((c) => c.id === p.civId);
    if (!civ || !civ.alive) continue;
    const deathP = p.age > 78 ? 0.22 : p.age > 62 ? 0.07 : p.age > 45 ? 0.018 : 0.004;
    if (r.chance(deathP)) {
      p.alive = false; p.diedYear = s.year;
      if (p.id === civ.leaderId) {
        const nl = makePerson(s, r, civ, "领袖");
        civ.leaderId = nl.id; civ.stability -= 3;
        addEvent(s, "传承", `${civ.name}领袖${p.name}逝世`, `${p.name}享年${p.age}岁${p.achievements.length ? `，一生功绩：${p.achievements.join("、")}` : ""}。${nl.name}接过权杖，王朝翻开新页。`, civ.id);
      } else if (p.achievements.length >= 2) {
        addEvent(s, "人物", `${p.name}逝世`, `${civ.name}的${p.role}${p.name}离世，享年${p.age}岁。人们把他的名字刻进神庙的石壁。`, civ.id);
      }
    } else {
      if (r.chance(0.03) && p.memories.length < 6) {
        p.memories.push(r.pick([
          `${s.year}年，在${civ.cities[0]?.name ?? "故乡"}目睹了难忘的星空`,
          `${s.year}年，与家人共度丰收节`,
          `${s.year}年，梦见一位注视世界的巨人`,
          `${s.year}年，远行归来，带回异乡的故事`,
          `${s.year}年，在${civ.religion}的仪式中落泪`,
        ]));
      }
      if (p.spouse && r.chance(0.05)) p.children++;
      if (!p.spouse && p.age >= 18 && p.age <= 40 && r.chance(0.06)) p.spouse = personName(r);
    }
  }
  // notable births keep roster alive
  for (const civ of civs) {
    const notables = s.people.filter((p) => p.civId === civ.id && p.alive).length;
    if (notables < 4 && r.chance(0.25)) {
      const p = makePerson(s, r, civ, r.pick(["学者", "诗人", "将军", "探险家", "工程师", "先知", "商人"]));
      if (r.chance(0.3)) addEvent(s, "人物", `${civ.name}诞生天才${p.name}`, `占星者说这个孩子天赋异禀——${p.talent}的种子已埋下。`, civ.id);
    }
  }
  // prune dead people beyond museum size
  const dead = s.people.filter((p) => !p.alive);
  if (dead.length > 160) {
    const keep = new Set(dead.slice(-160).map((p) => p.id));
    for (const p of dead.filter((x) => !keep.has(x.id))) {
      pushArchive(s, "人物", `${p.name}档案`,
        `${p.name}（${p.bornYear}–${p.diedYear ?? "?"}年，${p.role}）的档案转入永久历史库。${p.achievements.join("；")}`,
        { civId: p.civId, residentId: p.id, entityKind: "person",
          entityId: p.id, payload: JSON.stringify(p) });
    }
    s.people = s.people.filter((p) => p.alive || keep.has(p.id));
  }

  // bounded long-run state: keep the most recent dead tribes for the
  // museum/history views, forget stale diplomacy between strangers and
  // trade routes whose endpoints are gone. Living world is untouched.
  const deadTribes = s.tribes.filter((t) => !t.alive);
  if (deadTribes.length > 48) {
    const keepDead = new Set(deadTribes.slice(-48).map((t) => t.id));
    s.tribes = s.tribes.filter((t) => t.alive || keepDead.has(t.id));
  }
  const livingTribeIds = new Set(s.tribes.filter((t) => t.alive).map((t) => t.id));
  s.diplomacy = (s.diplomacy ?? []).filter((d) =>
    (livingTribeIds.has(d.a) && livingTribeIds.has(d.b)) &&
    (d.allied || s.seasonCount - d.lastContactSeason <= 96 ||
      Math.abs(d.score) >= 24 || d.tradeVol >= 12 || d.kinship > 0));
  s.routes = (s.routes ?? []).filter((rt) =>
    livingTribeIds.has(rt.a) && livingTribeIds.has(rt.b));

  s.creatorMyth = Math.min(100, s.creatorMyth + civs.reduce((a, c) => a + c.faith, 0) / Math.max(civs.length, 1) * 0.004);
  recordYearStats(s);
  if (s.year % 10 === 0) generateReport(s);
  if (s.year % 5 === 0) {
    s.history.push({ year: s.year, pop: totalPop(s), civs: civs.length });
    if (s.history.length > 400) s.history.splice(0, s.history.length - 400);
  }
}

export function advance(s: WorldState, years: number): { eventsBefore: number } {
  const eventsBefore = s.events.length;
  advanceSeasons(s, Math.max(1, Math.min(500, Math.round(years))) * 4);
  return { eventsBefore };
}

// ---------- god interventions ----------
export type GodKind =
  | "bless" | "plague" | "meteor" | "quake" | "grantTech" | "grantWealth"
  | "addPop" | "miracle" | "peace" | "war" | "createCiv" | "creature" | "ruin" | "terraform";

export function godAction(
  s: WorldState, kind: GodKind, civId: number | null, x: number | null, y: number | null,
): string {
  ensureResidentLayer(s);
  const r = new Rng(s.rng);
  const civ = civId != null ? s.civs.find((c) => c.id === civId && c.alive) : undefined;
  const civTribes = civ ? s.tribes.filter((t) => t.civId === civ.id && t.alive) : [];
  let text = "";
  const faithUp = (c: Civ, amt: number) => { c.faith = Math.min(100, c.faith + amt); };
  switch (kind) {
    case "bless": {
      if (!civ) throw new Error("请选择一个文明");
      // rain revives the land itself; residents still harvest it by labour
      for (const nd of s.nodes) {
        if (distW(civ.x, civ.y, nd.x, nd.y) < 13) nd.amount = nd.capacity;
      }
      for (const t of civTribes) t.morale = clamp(t.morale + 10, 0, 100);
      for (const p of s.residents.filter((q) => q.civId === civ.id)) {
        p.health = clamp(p.health + 6, 0, 100); p.morale = clamp(p.morale + 8, 0, 100);
      }
      faithUp(civ, 7);
      text = `造物主为${civ.name}降下丰收之雨，猎场、林地与水源一夜复苏。`;
      addEvent(s, "神迹", `${civ.name}天降甘霖`, `干涸的土地开满花朵，枯竭的资源点重新丰盈。采集者与猎手满载而归，祭司宣布：造物主听见了祈祷。`, civ.id);
      break;
    }
    case "plague": case "meteor": case "quake": {
      if (!civ) throw new Error("请选择一个文明");
      const label = kind === "plague" ? "瘟疫" : kind === "meteor" ? "陨星坠落" : "大地撕裂";
      const loss = damageCiv(s, r, civ, kind === "meteor" ? 0.17 : 0.11, `在${label}中死去`);
      faithUp(civ, 10);
      text = `造物主对${civ.name}降下${label}，${Math.round(loss)}人死去。`;
      addEvent(s, "神罚", `${civ.name}遭遇${label}`, `天空传来巨响，${Math.round(loss)}条生命消逝。幸存者匍匐在地，造物主的传说从此带上了敬畏。`, civ.id);
      break;
    }
    case "grantTech": {
      if (!civ) throw new Error("请选择一个文明");
      const before = civ.eraIdx ?? 0;
      // revelation lands as real knowledge in residents' heads
      const tribe = civTribes[0];
      const unknown = TECH_DEFS.filter((d) => !tribe || !hasTech(tribe, d.id));
      const unknownAdv = tribe ? ADV_TECH_DEFS.filter((d) =>
        !hasAdv(tribe, d.id) && advPrereqMet(tribe, d)) : [];
      let taught = "";
      if (tribe && !unknown.length && unknownAdv.length) {
        const def = unknownAdv[0] as AdvTechDef;
        const slot = tribe.advTechs[def.id] ?? { m: 0, xp: 0 };
        slot.m = Math.max(slot.m, 34); slot.xp = Math.max(slot.xp, def.threshold);
        tribe.advTechs[def.id] = slot;
        const learners = s.residents.filter((q) => q.tribeId === tribe.id && q.age >= 14)
          .sort((a, b) => b.skills[def.domain] - a.skills[def.domain]).slice(0, 14);
        for (const q of learners) if (!q.techs.includes(def.id)) q.techs.push(def.id);
        if (!civ.inventions.includes(def.name)) civ.inventions.push(def.name);
        taught = def.name;
      } else if (tribe && unknown.length) {
        const def = unknown[0] as TechDef;
        const slot = tribe.techs[def.id] ?? { m: 0, xp: 0 };
        slot.m = Math.max(slot.m, 34); slot.xp = Math.max(slot.xp, def.threshold);
        tribe.techs[def.id] = slot;
        const learners = s.residents.filter((q) => q.tribeId === tribe.id && q.age >= 14)
          .sort((a, b) => b.skills[def.domain] - a.skills[def.domain]).slice(0, 14);
        for (const q of learners) if (!q.techs.includes(def.id)) q.techs.push(def.id);
        if (!civ.inventions.includes(def.name)) civ.inventions.push(def.name);
        taught = def.name;
      } else {
        civ.tech += 10 + (civ.eraIdx ?? 0) * 7;
      }
      faithUp(civ, 6);
      aggregateCiv(s, civ);
      text = `造物主向${civ.name}的梦境注入知识${taught ? `，族人醒来便掌握了${taught}` : "，科技跃进"}。`;
      judgeEras(s, r);
      addEvent(s, "神迹", `${civ.name}获得天启`, `匠人与长者在同一夜梦见相同的手法与图纸${taught ? `——${taught}就此传入部落，将由传授扩散到每个家庭` : ""}。${(civ.eraIdx ?? 0) > before ? `文明就此踏入${ERAS[civ.eraIdx ?? 0]}！` : "知识的边界被向前推了一大步。"}`, civ.id);
      break;
    }
    case "grantWealth": {
      if (!civ) throw new Error("请选择一个文明");
      // a rich vein appears in the earth; residents must still mine it
      addNode(s, r, civ.x, civ.y, "ore", true);
      const vein = s.nodes[s.nodes.length - 1];
      if (vein) { vein.capacity *= 2.4; vein.amount = vein.capacity; }
      for (const t of civTribes) deposit(t, Math.max(civ.pop, 1), "food", civ.pop * 0.35);
      faithUp(civ, 5);
      aggregateCiv(s, civ);
      text = `造物主为${civ.name}赐下富矿，营地旁的地下涌出金泉。`;
      addEvent(s, "神迹", `${civ.name}地下涌出金泉`, `采石者挖到了前所未见的富矿。矿石还躺在地里，等待一镐一镐地开采出来。`, civ.id);
      break;
    }
    case "addPop": {
      if (!civ) throw new Error("请选择一个文明");
      const add = Math.max(120, Math.round(civ.pop * 0.22));
      const tribe = civTribes[0];
      if (tribe) {
        const agents = clamp(Math.round(add / Math.max(1, civ.pop / Math.max(s.residents.filter((q) => q.civId === civ.id).length, 1))), 8, 220);
        seedResidentsForTribe(s, r, civ, tribe, add, Math.min(agents, Math.max(8, MAX_AGENTS - s.residents.length)));
        ensureStats(s).godAdded += add;
        deposit(tribe, civ.pop + add, "food", add * 0.8);
        deposit(tribe, civ.pop + add, "water", add * 0.6);
      }
      faithUp(civ, 6);
      aggregateCiv(s, civ);
      text = `造物主为${civ.name}创造了${add}名新居民。`;
      addEvent(s, "神迹", `${civ.name}迎来${add}名天降之民`, `他们从晨雾中走来，带着陌生的口音与虔诚的眼神，融入了${civ.name}。`, civ.id);
      break;
    }
    case "miracle": {
      if (!civ) throw new Error("请选择一个文明");
      faithUp(civ, 22); civ.culture += 6; s.creatorMyth = Math.min(100, s.creatorMyth + 6);
      for (const p of s.residents.filter((q) => q.civId === civ.id)) {
        p.morale = clamp(p.morale + 14, 0, 100);
        if (r.chance(0.08)) residentLog(p, `${s.year}年，亲眼目睹了天空中的神迹。`);
      }
      aggregateCiv(s, civ);
      text = `造物主在${civ.name}上空显现神迹，信仰沸腾。`;
      addEvent(s, "神迹", `${civ.name}上空出现神迹`, `光柱贯穿云层，整座城市的人同时听见了低语。${civ.religion}的信徒人数一夜翻倍。`, civ.id);
      break;
    }
    case "peace": case "war": {
      const others = s.civs.filter((c) => c.alive && c.id !== civId);
      if (!civ || !others.length) throw new Error("需要至少两个存活文明");
      const other = others.sort((a, b) => Math.hypot(a.x - civ.x, a.y - civ.y) - Math.hypot(b.x - civ.x, b.y - civ.y))[0] as Civ;
      s.relations[relKey(civ.id, other.id)] = kind === "peace" ? 78 : -82;
      for (const ta of s.tribes.filter((t) => t.civId === civ.id && t.alive)) {
        for (const tb of s.tribes.filter((t) => t.civId === other.id && t.alive)) {
          const rel = relationBetween(s, ta.id, tb.id);
          if (kind === "peace") {
            rel.score = Math.max(rel.score, 62); rel.grievance = Math.min(rel.grievance, 8);
            rel.allied = true;
            relMem(s, rel, `${s.year}年，梦中的启示让两族缔结盟约`);
          } else {
            rel.score = Math.min(rel.score, -68); rel.grievance = Math.max(rel.grievance, 55);
            rel.allied = false;
            relMem(s, rel, `${s.year}年，一连串误会让仇恨骤然加深`);
          }
        }
      }
      text = kind === "peace"
        ? `造物主撮合${civ.name}与${other.name}缔结和平。`
        : `造物主挑动${civ.name}与${other.name}走向战争。`;
      addEvent(s, "外交", kind === "peace" ? `${civ.name}与${other.name}缔结盟约` : `${civ.name}与${other.name}关系破裂`,
        kind === "peace" ? "两国领袖在梦中收到相同的启示，握手言和，商路重开。" : "一连串的误会与挑衅让边境剑拔弩张，战争一触即发。", civ.id);
      break;
    }
    case "createCiv": {
      const pos = x != null && y != null && biomeAt(s, x, y) !== "deep" && biomeAt(s, x, y) !== "sea"
        ? { x, y } : undefined;
      const nc = makeCiv(s, r, 320, pos);
      nc.faith = 46;
      generateNodesNear(s, r, nc);
      const tribe = createTribe(s, r, nc, nc.x, nc.y, { cityName: nc.cities[0]?.name });
      tribe.buildings = { huts: 18, campfire: 1, storage: 0, farms: 0, pens: 0 };
      tribe.store = { food: 420, water: 260, wood: 90, stone: 40, hide: 18, ore: 0 };
      seedResidentsForTribe(s, r, nc, tribe, 320, 320);
      ensureStats(s).godAdded += 320;
      aggregateCiv(s, nc);
      text = `造物主创造了新文明${nc.name}（320人）。`;
      addEvent(s, "创世", `新文明${nc.name}诞生`, `造物主亲手点燃了${nc.name}的第一堆篝火。他们比任何文明都更确信：世界之外，有一双眼睛。`, nc.id);
      break;
    }
    case "creature": {
      const pos = x != null && y != null ? { x, y } : findSettlement(s, r, []);
      const name = r.pick(["雾海巨兽", "星鳞龙", "回声鲸", "千眼鹿", "熔火龟", "云端羽蛇"]);
      s.creatures.push({ id: s.nextId++, name, x: pos.x, y: pos.y, kind: "神造生物" });
      for (const c of s.civs) if (c.alive && distW(c.x, c.y, pos.x, pos.y) < 18) { faithUp(c, 8); c.culture += 4; }
      for (const p of s.residents) {
        if (distW(p.x, p.y, pos.x, pos.y) < 9 && r.chance(0.3)) {
          residentLog(p, `${s.year}年，在荒野中看见了神秘生物${name}。`);
          p.morale = clamp(p.morale + 5, 0, 100);
        }
      }
      text = `造物主创造了特殊生物「${name}」。`;
      addEvent(s, "神迹", `神秘生物${name}现世`, `猎人们在雾中看见了不属于任何图鉴的身影。${name}的传说将流传千年。`);
      break;
    }
    case "ruin": {
      const pos = x != null && y != null ? { x, y } : findSettlement(s, r, s.ruins);
      const name = r.pick(["无字方碑", "沉睡的机械城", "倒悬之塔", "星门残骸"]);
      s.ruins.push({ id: s.nextId++, x: pos.x, y: pos.y, name, kind: "神造遗迹", discovered: false, discoveredYear: null });
      text = `造物主埋下神秘遗迹「${name}」，等待被发现。`;
      addEvent(s, "神迹", "大地深处传来异响", "某处山体在一夜之间改变了形状。没有人知道，地下多了一座不属于这个时代的建筑。");
      break;
    }
    case "terraform": {
      if (x == null || y == null) throw new Error("请先在地图上点击一块土地");
      const idx = y * W + x;
      const cur = biomeAt(s, x, y);
      const order: Biome[] = ["deep", "sea", "beach", "grass", "forest", "hill", "mountain"];
      const next = order[Math.min(order.indexOf(cur) + 1, order.length - 1)] ?? "grass";
      const chars = s.biomes.split("");
      // raise a small disc
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (dx === 0 && dy === 0 || r.chance(0.55)) chars[ny * W + nx] = BIOME_CODE[next];
      }
      s.biomes = chars.join("");
      s.elev[idx] = Math.min(1, (s.elev[idx] ?? 0.4) + 0.16);
      // the new land carries fresh resources residents can discover
      if (next === "grass" || next === "forest") addNode(s, r, x, y, next === "forest" ? "wood" : "food", false);
      if (next === "hill" || next === "mountain") addNode(s, r, x, y, "stone", false);
      if (next === "beach") addNode(s, r, x, y, "fish", false);
      for (const c of s.civs) if (c.alive && distW(c.x, c.y, x, y) < 16) faithUp(c, 6);
      text = `造物主抬升了坐标(${x},${y})的土地，地形变为${next}。`;
      addEvent(s, "神迹", "大地隆起", `渔民亲眼看见海床升出水面，新的土地在浪花中诞生。造物主的传说再添一页。`);
      break;
    }
  }
  aggregateAll(s);
  s.rng = r.s;
  s.godLog.push({ year: s.year, text });
  if (s.godLog.length > 300) {
    for (const entry of s.godLog.splice(0, s.godLog.length - 300)) {
      pushArchive(s, "神明", "造物主干预记录", entry.text,
        { civId: civ?.id ?? null });
    }
  }
  s.creatorMyth = Math.min(100, s.creatorMyth + 1.5);
  if (civ) godReligionShock(s, cultureCtx(), civ.id, kind);
  return text;
}

function generateNodesNear(s: WorldState, r: Rng, civ: Civ) {
  const want: { kind: NodeKind; biomes: Biome[] }[] = [
    { kind: "food", biomes: ["grass", "forest", "beach", "swamp"] },
    { kind: "water", biomes: ["swamp", "beach", "grass", "forest"] },
    { kind: "wood", biomes: ["forest", "grass", "hill"] },
    { kind: "stone", biomes: ["hill", "mountain", "grass"] },
    { kind: "game", biomes: ["forest", "grass", "hill"] },
  ];
  for (const w of want) {
    if (s.nodes.some((nd) => nd.kind === w.kind && distW(civ.x, civ.y, nd.x, nd.y) <= 6)) {
      for (const nd of s.nodes) if (distW(civ.x, civ.y, nd.x, nd.y) <= 8) nd.known = true;
      continue;
    }
    let best: { x: number; y: number } | null = null, bestD = 99;
    for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
      const nx = ((civ.x + dx) % W + W) % W, ny = civ.y + dy;
      if (ny < 1 || ny >= H - 1 || !w.biomes.includes(biomeAt(s, nx, ny))) continue;
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = { x: nx, y: ny }; }
    }
    if (best) addNode(s, r, best.x, best.y, w.kind, true);
  }
}

// ---------- world layer engine ----------
// Territory, diplomacy, trade, conflict, culture diffusion, hazards and
// observation reports. Every quantity here is read from — and written back
// to — resident / tribe state: goods move between real stores (caravan cargo
// included), casualties are real residents, borders follow camps and
// settlements, prices follow surplus and deficit, and disasters follow the
// climate the world actually has. Nothing is conjured.

const BASE_PRICE: Store = { food: 1, water: 0.4, wood: 0.8, stone: 1.1, hide: 1.7, ore: 3.4 };
const STORE_KINDS = Object.keys(BASE_PRICE) as ResourceKind[];
/** How much of each good a tribe wants on hand, per person. */
const TARGET_PER_POP: Store = { food: 4.1, water: 3.5, wood: 2.3, stone: 1.35, hide: 0.6, ore: 0.09 };

function aliveTribes(s: WorldState): Tribe[] {
  return (s.tribes ?? []).filter((t) => t.alive && tribeMembers(s, t.id).length > 0);
}
/** Tribe/nation/civ lookup index, rebuilt when entity counts change.
 *  Objects are shared, so alive flags and fields are always current. */
const entityIndexCache = new WeakMap<WorldState, {
  tribes: number; states: number; civs: number;
  tribeById: Map<number, Tribe>; nationById: Map<number, Nation>;
  civById: Map<number, Civ>;
}>();
function entityIndex(s: WorldState) {
  const cached = entityIndexCache.get(s);
  if (cached && cached.tribes === (s.tribes?.length ?? 0) &&
      cached.states === (s.states?.length ?? 0) &&
      cached.civs === (s.civs?.length ?? 0)) return cached;
  const entry = {
    tribes: s.tribes?.length ?? 0, states: s.states?.length ?? 0,
    civs: s.civs?.length ?? 0,
    tribeById: new Map((s.tribes ?? []).map((t) => [t.id, t])),
    nationById: new Map((s.states ?? []).map((n) => [n.id, n])),
    civById: new Map((s.civs ?? []).map((c) => [c.id, c])),
  };
  entityIndexCache.set(s, entry);
  return entry;
}
function tribeById(s: WorldState, id: number): Tribe | undefined {
  return entityIndex(s).tribeById.get(id);
}
export function civById(s: WorldState, id: number): Civ | undefined {
  return entityIndex(s).civById.get(id);
}
function leaderOf(s: WorldState, tribe: Tribe): Resident | undefined {
  return s.residents.find((p) => p.id === tribe.leaderId);
}
function relMem(_s: WorldState, rel: TribeRelation, text: string) {
  rel.mem.push(text);
  if (rel.mem.length > 6) rel.mem.splice(0, rel.mem.length - 6);
}
/** Existing relation only — never creates a record. Distant tribes that
 *  have never met should not accumulate diplomacy entries, which keeps
 *  state size and per-season pair work bounded as tribe counts grow. */
export function peekRelation(s: WorldState, a: number, b: number): TribeRelation | undefined {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return (s.diplomacy ?? []).find((d) => d.a === lo && d.b === hi);
}
export function relationBetween(s: WorldState, a: number, b: number): TribeRelation {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  let rel = (s.diplomacy ?? []).find((d) => d.a === lo && d.b === hi);
  if (!rel) {
    const ta = tribeById(s, lo), tb = tribeById(s, hi);
    const sameCiv = ta && tb && ta.civId === tb.civId;
    const civRel = ta && tb && !sameCiv ? relationOf(s, ta.civId, tb.civId) : 0;
    rel = {
      a: lo, b: hi,
      score: sameCiv ? 55 : Math.round(clamp(civRel * 0.8, -70, 70)),
      trust: sameCiv ? 45 : 18, grievance: 0, allied: false, kinship: 0,
      tradeVol: 0, borderPact: 0, lastContactSeason: s.seasonCount, mem: [],
    };
    if (!Array.isArray(s.diplomacy)) s.diplomacy = [];
    s.diplomacy.push(rel);
  }
  return rel;
}
function cultureDistance(a: Tribe, b: Tribe): number {
  const ca = a.culture, cb = b.culture;
  if (!ca || !cb) return 0.4;
  let d = 0;
  if (ca.language !== cb.language) d += 0.34;
  if (ca.faith !== cb.faith) d += 0.3;
  if (ca.totem !== cb.totem) d += 0.18;
  if (a.cultureId && a.cultureId === b.cultureId) d *= 0.35;
  return clamp(d, 0, 1);
}
function tribeStrength(s: WorldState, tribe: Tribe): number {
  const members = tribeMembers(s, tribe.id);
  const fighters = members.filter((p) => p.age >= 15 && p.age < 56);
  const base = fighters.reduce((a, p) => a + p.n *
    (0.45 + p.skills.hunt / 85) * (p.job === "hunter" ? 1.3 : 1) *
    (0.8 + (p.pers?.brave ?? 50) / 200), 0);
  return base * (0.65 + tribe.tools / 130) * (0.7 + tribe.morale / 160) *
    (hasTech(tribe, "stoneTools") ? 1.12 : 1) *
    (1 + (tribe.urban?.buildings.wall ?? 0) * 0.14) *
    (hasAdv(tribe, "iron") ? 1.22 : hasAdv(tribe, "bronze") ? 1.13 : 1) *
    (hasAdv(tribe, "metallurgy") ? 1.1 : 1) *
    (1 + (tribe.defenseBonus ?? 0) / 100);
}
function surplusOf(tribe: Tribe, pop: number, kind: ResourceKind): number {
  return tribe.store[kind] - TARGET_PER_POP[kind] * pop;
}

/** Migrate an old save into the world layer in place. Diplomacy is seeded
 *  from recorded civilization relations, cultures from each tribe's lived
 *  culture, territory from where camps actually stand. No world reset. */
function ensureWorldLayer(s: WorldState, r?: Rng): boolean {
  if (!Array.isArray(s.diplomacy)) s.diplomacy = [];
  if (!Array.isArray(s.caravans)) s.caravans = [];
  if (!Array.isArray(s.routes)) s.routes = [];
  if (!Array.isArray(s.conflicts)) s.conflicts = [];
  if (!Array.isArray(s.hazards)) s.hazards = [];
  if (!Array.isArray(s.cultures)) s.cultures = [];
  if (!Array.isArray(s.reports)) s.reports = [];
  if (!Array.isArray(s.territoryMap)) s.territoryMap = [];
  if (s.rainfall == null) s.rainfall = 0;
  let changed = false;
  for (const tribe of s.tribes ?? []) {
    if (!Array.isArray(tribe.settlements)) { tribe.settlements = []; changed = true; }
    if (tribe.landCells == null) tribe.landCells = 0;
    if (tribe.contestedCells == null) tribe.contestedCells = 0;
    if (tribe.landBonus == null) tribe.landBonus = 0;
    if (!tribe.specialty) tribe.specialty = "自给自足";
    if (tribe.exportKind === undefined) tribe.exportKind = null;
    if (!tribe.prices) tribe.prices = { ...BASE_PRICE };
    if (tribe.fair == null) tribe.fair = false;
    if (tribe.warExhaustion == null) tribe.warExhaustion = 0;
    if (tribe.cultureId == null) tribe.cultureId = 0;
    if (tribe.cultureDrift == null) tribe.cultureDrift = 0;
    if (!Array.isArray(tribe.adopted)) tribe.adopted = [];
    if (!tribe.envFx) {
      tribe.envFx = { yieldMul: 1, farmMul: 1, healthDrain: 0, sickChance: 0, hazard: "" };
    }
    if (tribe.lastSettleSeason == null) tribe.lastSettleSeason = -99;
    if (tribe.stockpile == null) tribe.stockpile = 0;
    if (tribe.alive && tribe.culture && !tribe.cultureId) {
      tribe.cultureId = registerCulture(s, tribe, null, [],
        `${tribe.name}在${tribe.cityName}一带的生活方式：${tribe.culture.origin}`);
      changed = true;
    }
  }
  if ((s.worldVersion ?? 0) >= 1) return changed;
  const rng = r ?? new Rng(s.rng);
  const tribes = aliveTribes(s);
  for (let i = 0; i < tribes.length; i++) for (let j = i + 1; j < tribes.length; j++) {
    const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
    if (distW(a.x, a.y, b.x, b.y) <= 26 || a.civId === b.civId) relationBetween(s, a.id, b.id);
  }
  updatePricesAndSpecialty(s);
  computeTerritory(s);
  if (!s.reports.length && tribes.length) generateReport(s, true);
  s.worldVersion = 1;
  if (!r) s.rng = rng.s;
  return true;
}

function registerCulture(
  s: WorldState, tribe: Tribe, parentId: number | null,
  mergedFrom: number[], note: string,
): number {
  const c = tribe.culture;
  const lineage: CultureLineage = {
    id: s.nextId++,
    name: `${c?.totem ?? "无名"}${c?.language ? `·${c.language}` : ""}文化`,
    parentId, mergedFrom,
    originTribe: tribe.name, originYear: s.year,
    totem: c?.totem ?? "", faith: c?.faith ?? "", language: c?.language ?? "",
    note,
  };
  s.cultures.push(lineage);
  if (s.cultures.length > 140) {
    // keep lineages still lived in, plus their ancestors
    const live = new Set(aliveTribes(s).map((t) => t.cultureId));
    s.cultures = s.cultures.filter((x, i) =>
      live.has(x.id) || x.mergedFrom.length > 0 || i >= s.cultures.length - 60);
  }
  return lineage.id;
}

// ---------- territory & settlements ----------
function influenceRadius(tribe: Tribe, pop: number): number {
  const buildings = tribe.buildings.huts * 0.045 + tribe.buildings.storage * 0.5 +
    tribe.buildings.farms * 0.16 + tribe.buildings.pens * 0.14;
  return clamp(3.1 + Math.log10(Math.max(pop, 12)) * 2.15 + buildings +
    tribe.explored / 900 + (tribe.landBonus ?? 0), 3.2, 12.5);
}
/** Borders follow camps, settlements, population and activity. A tile
 *  belongs to the tribe whose influence there is strongest; tiles where two
 *  influences nearly tie are contested — the seed of border disputes. */
function computeTerritory(s: WorldState) {
  const tribes = aliveTribes(s);
  const anchors = tribes.map((tribe) => {
    const pop = tribePopOf(tribeMembers(s, tribe.id));
    const radius = influenceRadius(tribe, pop);
    tribe.territory = radius;
    const pts = [{ x: tribe.x, y: tribe.y, w: 1, r: radius },
      ...(tribe.settlements ?? []).map((st) => ({
        x: st.x, y: st.y, w: 0.55 + clamp(st.pop / Math.max(pop, 1), 0, 0.6),
        r: radius * 0.72,
      }))];
    return { tribe, pop, pts };
  });
  const map = new Array<number>(W * H).fill(0);
  for (const a of anchors) { a.tribe.landCells = 0; a.tribe.contestedCells = 0; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const biome = biomeAt(s, x, y);
    if (biome === "deep" || biome === "sea") continue;
    let best: Tribe | null = null, bestScore = 0, secondScore = 0;
    for (const a of anchors) {
      let score = 0;
      for (const pt of a.pts) {
        const d = distW(pt.x, pt.y, x, y);
        if (d > pt.r + 2.5) continue;
        score = Math.max(score, pt.w * (0.35 + Math.log10(Math.max(a.pop, 12)) * 0.55) /
          (1 + Math.pow(Math.max(0, d - 1.2), 1.55) * 0.34));
      }
      if (score > bestScore) { secondScore = bestScore; bestScore = score; best = a.tribe; }
      else if (score > secondScore) secondScore = score;
    }
    if (best && bestScore > 0.16) {
      map[y * W + x] = best.id;
      best.landCells++;
      if (secondScore > bestScore * 0.78) best.contestedCells++;
    }
  }
  s.territoryMap = map;
}

function tickSettlements(s: WorldState, r: Rng) {
  for (const tribe of aliveTribes(s)) {
    const members = tribeMembers(s, tribe.id);
    const pop = tribePopOf(members);
    // existing settlements grow / shrink with the tribe and their own land
    for (const st of [...(tribe.settlements ?? [])]) {
      const supply = localSupply(s, st.x, st.y, 7);
      const target = clamp(pop * 0.16 + supply * 0.22, 18, pop * 0.42);
      st.pop = Math.round(st.pop + (target - st.pop) * 0.14);
      if (st.pop > st.huts * 7 && tribe.store.wood > pop * 0.35 && r.chance(0.5)) {
        tribe.store.wood -= 17; st.huts++; // real timber, real labour already counted
      }
      if (hasTech(tribe, "agriculture") && st.farms < Math.ceil(st.pop / 60) &&
          tribe.store.wood > 30 && r.chance(0.3)) {
        tribe.store.wood -= 8; st.farms++;
      }
      if (st.pop < 14 || pop < 90) {
        tribe.settlements = tribe.settlements.filter((x) => x.id !== st.id);
        addEvent(s, "领土", `${st.name}被放弃`,
          `${tribe.name}的人口不足以维持外围聚落${st.name}，最后几户人家搬回${tribe.cityName}，田地与茅屋归于荒草。`,
          tribe.civId);
      }
    }
    // founding a new settlement: growth pressure + surplus + known good land
    const supply = localSupply(s, tribe.x, tribe.y, 8);
    const pressure = pop / Math.max(supply * 2.4 + tribe.buildings.farms * 120 + 170, 1);
    const maxSettlements = pop > 900 ? 4 : pop > 520 ? 3 : pop > 300 ? 2 : 1;
    const density = pop / Math.max(housingCapacity(tribe), 1);
    if (pop > 205 && (pressure > 0.6 || density > 0.9) &&
        (tribe.settlements?.length ?? 0) < maxSettlements &&
        tribe.store.food > pop * 2.1 && tribe.store.wood > 80 &&
        s.seasonCount - (tribe.lastSettleSeason ?? -99) > 12 && r.chance(0.2)) {
      const site = bestCampSite(s, r, tribe.x, tribe.y, 5, 11);
      if (!site) continue;
      if ((tribe.settlements ?? []).some((st) => distW(st.x, st.y, site.x, site.y) < 5)) continue;
      const settlers = Math.round(pop * r.range(0.1, 0.16));
      tribe.store.food -= settlers * 0.9; // provisions for the road
      tribe.store.wood -= 55; // timber for the first huts
      const st: Settlement = {
        id: s.nextId++, name: `${personName(r)}${r.pick(CITY_SUFFIX)}`,
        x: site.x, y: site.y, foundedYear: s.year,
        pop: settlers, huts: Math.max(2, Math.ceil(settlers / 16)), farms: 0,
        tier: 0, buildings: {},
      };
      tribe.settlements = [...(tribe.settlements ?? []), st];
      tribe.lastSettleSeason = s.seasonCount;
      for (const nd of s.nodes) if (distW(site.x, site.y, nd.x, nd.y) <= 7) nd.known = true;
      const leader = leaderOf(s, tribe);
      if (leader) addMem(leader, `${s.year}年派族人建立新聚落${st.name}`);
      addEvent(s, "领土", `${tribe.name}建立新聚落${st.name}`,
        `${tribe.cityName}周边土地渐趋拥挤，约${settlers}名族人带着粮食与木材出发，在${st.name}扎下新的篝火。${tribe.name}的领地随之向外伸展。`,
        tribe.civId);
      computeTerritory(s);
    }
  }
}

// ---------- prices, specialty, trade & caravans ----------
function updatePricesAndSpecialty(s: WorldState) {
  for (const tribe of aliveTribes(s)) {
    const pop = Math.max(tribePopOf(tribeMembers(s, tribe.id)), 1);
    for (const kind of STORE_KINDS) {
      const target = TARGET_PER_POP[kind] * pop;
      const ratio = clamp(target / Math.max(tribe.store[kind], target * 0.05), 0.34, 3.1);
      const fair = BASE_PRICE[kind] * Math.pow(ratio, 0.62);
      tribe.prices[kind] = Math.round(
        ((tribe.prices[kind] ?? BASE_PRICE[kind]) * 0.55 + fair * 0.45) * 100) / 100;
    }
    // specialty is read off the land the tribe actually works
    const nodeScore: Record<string, number> = {};
    for (const nd of s.nodes) {
      if (distW(tribe.x, tribe.y, nd.x, nd.y) > 9) continue;
      nodeScore[nd.kind] = (nodeScore[nd.kind] ?? 0) + nd.regen * clamp(nd.amount / Math.max(nd.capacity, 1), 0, 1);
    }
    const candidates: { kind: ResourceKind; label: string; score: number }[] = [
      { kind: "food", label: tribe.buildings.farms >= 3 ? "谷物" : "野果与猎获",
        score: (nodeScore.food ?? 0) + (nodeScore.game ?? 0) * 0.7 + tribe.buildings.farms * 55 },
      { kind: "hide", label: "兽皮", score: (nodeScore.game ?? 0) * 0.9 + tribe.herd * 1.4 },
      { kind: "wood", label: "木材", score: nodeScore.wood ?? 0 },
      { kind: "stone", label: "石料", score: nodeScore.stone ?? 0 },
      { kind: "ore", label: "矿石", score: (nodeScore.ore ?? 0) * 6 },
      { kind: "food", label: "渔获", score: (nodeScore.fish ?? 0) * 1.15 },
    ];
    candidates.sort((a, b) => b.score - a.score);
    const top = candidates[0] as typeof candidates[number];
    const second = candidates[1] as typeof candidates[number];
    tribe.specialty = top.score > 26
      ? (second.score > top.score * 0.55 && second.label !== top.label
        ? `${top.label}与${second.label}` : top.label)
      : "自给自足";
    tribe.exportKind = top.score > 26 ? top.kind : null;
    // a fair (集市) crystallises where trade already flows
    if (!tribe.fair && (tribe.market ?? 0) > 24 && pop > 160) {
      tribe.fair = true;
      addEvent(s, "贸易", `${tribe.cityName}形成集市`,
        `往来商队在${tribe.cityName}的篝火旁固定下来，${tribe.name}的${tribe.specialty}与外族货物在此交换，价格随盈缺涨落。`,
        tribe.civId);
    }
  }
}

function pickMerchant(s: WorldState, r: Rng, tribe: Tribe): Resident | undefined {
  const busy = new Set((s.caravans ?? []).map((c) => c.merchantId));
  const members = tribeMembers(s, tribe.id).filter((p) =>
    p.age >= 17 && p.age <= 56 && p.sick === 0 && p.id !== tribe.leaderId && !busy.has(p.id));
  if (!members.length) return undefined;
  const scored = members.map((p) => ({
    p,
    score: (p.job === "merchant" ? 46 : 0) + p.skills.social * 0.7 +
      (p.pers?.greedy ?? 50) * 0.34 + (p.pers?.curious ?? 50) * 0.3 +
      (p.pers?.brave ?? 50) * 0.22 + p.skills.explore * 0.3 + r.range(0, 9),
  })).sort((a, b) => b.score - a.score);
  return scored[0]?.p;
}

function dispatchCaravans(s: WorldState, r: Rng) {
  if ((s.caravans?.length ?? 0) >= 22) return;
  const tribes = aliveTribes(s);
  const pops = new Map(tribes.map((t) => [t.id, tribePopOf(tribeMembers(s, t.id))]));
  for (const a of tribes) {
    if ((s.caravans ?? []).some((c) => c.fromTribe === a.id)) continue;
    if (a.envFx?.hazard === "epidemic") continue; // quarantine: no one leaves
    const popA = pops.get(a.id) ?? 0;
    if (popA < 70) continue;
    let best: { b: Tribe; give: ResourceKind; get: ResourceKind; gain: number } | null = null;
    const landIds = landmasses(s.biomes).ids;
    const homeLand = landIds[cellOf(a.x, a.y)] ?? -1;
    for (const b of tribes) {
      if (b.id === a.id) continue;
      const dist = distW(a.x, a.y, b.x, b.y);
      if (dist > 25 + (a.urban?.buildings.port ?? 0) * 5 + (hasAdv(a, "sailing") ? 7 : 0)) continue;
      // geography is real: across the sea only with sailing + two coasts
      const otherLand = landIds[cellOf(b.x, b.y)] ?? -2;
      if (otherLand !== homeLand &&
          !(hasAdv(a, "sailing") && isCoastalCell(s.biomes, a.x, a.y) &&
            isCoastalCell(s.biomes, b.x, b.y))) continue;
      const rel = relationBetween(s, a.id, b.id);
      if (rel.score < -28 && !rel.allied) continue; // no trade with enemies
      if (s.conflicts.some((c) => c.phase === "war" &&
          ((c.a === a.id && c.b === b.id) || (c.a === b.id && c.b === a.id)))) continue;
      const popB = pops.get(b.id) ?? 0;
      for (const give of STORE_KINDS) {
        const surplusA = surplusOf(a, popA, give);
        const deficitB = -surplusOf(b, popB, give);
        if (surplusA < 20 || (deficitB < 10 && b.prices[give] < a.prices[give] * 1.4)) continue;
        for (const get of STORE_KINDS) {
          if (get === give) continue;
          const surplusB = surplusOf(b, popB, get);
          const deficitA = -surplusOf(a, popA, get);
          if (surplusB < 14) continue;
          const needBonus = deficitA > 12 ? 0.45 : 0;
          // mutual gain: each side sells what is cheap at home, dear abroad
          const gain = (b.prices[give] / Math.max(a.prices[give], 0.05)) +
            (a.prices[get] / Math.max(b.prices[get], 0.05)) - dist * 0.04 + needBonus +
            (rel.allied ? 0.5 : 0) + (a.fair || b.fair ? 0.3 : 0) +
            (stateTradePact(s, a.stateId, b.stateId) ? 0.55 : 0) +
            ((a.urban?.buildings.market ?? 0) + (b.urban?.buildings.market ?? 0)) * 0.09;
          if (!best || gain > best.gain) best = { b, give, get, gain };
        }
      }
    }
    if (!best || best.gain < 1.38 || !r.chance(clamp(0.42 + (a.market ?? 0) / 110, 0.42, 0.9))) continue;
    const b = best.b;
    const popB = pops.get(b.id) ?? 0;
    const dist = distW(a.x, a.y, b.x, b.y);
    const capacity = 90 + (a.fair ? 60 : 0) + popA * 0.12 +
      (a.urban?.buildings.port ?? 0) * 55 + (hasAdv(a, "wheel") ? 45 : 0) +
      (a.urban?.buildings.road ?? 0) * 16;
    const giveQty = Math.round(Math.min(surplusOf(a, popA, best.give) * 0.55,
      -surplusOf(b, popB, best.give) * 0.8, capacity));
    if (giveQty < 14) continue;
    // barter ratio from both sides' supply-demand prices, transport included
    const value = giveQty * ((a.prices[best.give] + b.prices[best.give]) / 2);
    const getPrice = (a.prices[best.get] + b.prices[best.get]) / 2;
    const getQty = Math.round(clamp(value / Math.max(getPrice, 0.05) * (1 - dist * 0.008),
      8, Math.max(8, surplusOf(b, popB, best.get) * 0.7)));
    // the real route: A* over terrain (roads discount, winter slows);
    // land caravans never cross sea, chartered boats never cross land
    const seasonMul = s.season === 3 ? 1.24 : s.season === 1 ? 0.95 : 1;
    let route = findPath(s.biomes, a, b, "land", {
      roadQ: roadQualityMap(s), roadVersion: roadVersion(s), seasonMul,
    });
    let bySea = false;
    if (!route && hasAdv(a, "sailing") &&
        isCoastalCell(s.biomes, a.x, a.y) &&
        isCoastalCell(s.biomes, b.x, b.y)) {
      route = findPath(s.biomes, a, b, "sea", { deepPenalty: 1.5 });
      bySea = !!route;
    }
    if (!route) continue; // no legal route: no caravan, however good the prices
    const merchant = pickMerchant(s, r, a);
    if (!merchant) continue;
    merchant.job = "merchant";
    a.store[best.give] -= giveQty; // cargo leaves the store; it rides with the caravan
    const speed = bySea ? 8.5
      : 6.5 + (hasAdv(a, "wheel") ? 2.2 : 0) +
        (a.urban?.buildings.road ?? 0) * 0.8;
    const caravan: Caravan = {
      id: s.nextId++, fromTribe: a.id, toTribe: b.id,
      merchantId: merchant.id, merchantName: merchant.name,
      x: a.x, y: a.y, phase: "out", progress: 0,
      seasons: Math.max(1, Math.ceil(route.cost / speed)),
      giveKind: best.give, giveQty, getKind: best.get, getQty,
      cargo: { [best.give]: giveQty }, startedSeason: s.seasonCount,
      path: route.cells, pathCost: r1(route.cost), bySea,
    };
    s.caravans.push(caravan);
    const rel = relationBetween(s, a.id, b.id);
    rel.lastContactSeason = s.seasonCount;
    residentLog(merchant, `${s.year}年${seasonName(s.season)}季，带着${giveQty}份${RESOURCE_LABELS[best.give]}出发前往${b.name}。`);
    if (r.chance(0.2)) {
      addEvent(s, "贸易", `${a.name}的商队出发前往${b.name}`,
        `商人${merchant.name}带着${giveQty}份${RESOURCE_LABELS[best.give]}（${a.specialty}）上路，盼着换回${RESOURCE_LABELS[best.get]}。两地${RESOURCE_LABELS[best.give]}的价格差正是这趟远行的理由。`,
        a.civId);
    }
  }
}

function moveCaravans(s: WorldState, r: Rng) {
  const done: number[] = [];
  for (const caravan of s.caravans ?? []) {
    const from = tribeById(s, caravan.fromTribe);
    const to = tribeById(s, caravan.toTribe);
    if (!from || !to || !from.alive || !to.alive) { done.push(caravan.id); continue; }
    caravan.progress += 1 / caravan.seasons;
    const t = clamp(caravan.phase === "out" ? caravan.progress : 1 - caravan.progress, 0, 1);
    if (caravan.path?.length) {
      // follow the real terrain path the route was planned on
      const pos = pathPosition(caravan.path, t);
      caravan.x = r1(pos.x);
      caravan.y = r1(pos.y);
    } else {
      // legacy caravan from an old save: shortest way around the sphere
      let dx = to.x - from.x;
      if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
      caravan.x = r1(((from.x + dx * t) % W + W) % W);
      caravan.y = r1(from.y + (to.y - from.y) * t);
    }
    const merchant = s.residents.find((p) => p.id === caravan.merchantId);
    if (merchant) {
      merchant.x = caravan.x; merchant.y = caravan.y;
      merchant.act = { kind: "trade", x: caravan.x, y: caravan.y, nodeId: null };
    }
    // hazards and war can rob a caravan on the road — cargo is really lost
    const hazardHere = (s.hazards ?? []).find((h) =>
      distW(h.x, h.y, caravan.x, caravan.y) <= h.radius);
    if (hazardHere && r.chance(hazardHere.severity * 0.16)) {
      for (const k of Object.keys(caravan.cargo) as ResourceKind[]) {
        caravan.cargo[k] = Math.round((caravan.cargo[k] ?? 0) * r.range(0.35, 0.7));
      }
      if (merchant) residentLog(merchant, `${s.year}年，商队遭遇${HAZARD_LABELS[hazardHere.kind]}，货物损失惨重。`);
    }
    if (caravan.progress < 1) continue;
    const rel = relationBetween(s, from.id, to.id);
    if (caravan.phase === "out") {
      const delivered = caravan.cargo[caravan.giveKind] ?? 0;
      const popTo = tribePopOf(tribeMembers(s, to.id));
      deposit(to, popTo, caravan.giveKind, delivered);
      // load the return cargo from what the partner can actually spare
      const load = Math.round(Math.min(caravan.getQty,
        Math.max(0, surplusOf(to, popTo, caravan.getKind) * 0.85)));
      to.store[caravan.getKind] -= load;
      caravan.cargo = { [caravan.getKind]: load };
      caravan.phase = "back"; caravan.progress = 0;
      rel.tradeVol += delivered + load;
      rel.score = clamp(rel.score + 2.2, -100, 100);
      rel.trust = clamp(rel.trust + 2.6, 0, 100);
      rel.lastContactSeason = s.seasonCount;
      from.market = clamp((from.market ?? 4) + 3.6, 0, 100);
      to.market = clamp((to.market ?? 4) + 3.6, 0, 100);
      exchangeKnowledge(s, r, from, to, 1);
      noteCultureContact(s, from, to, 2.2);
      // cross-border trade pays real tariffs into the importer's treasury
      const destNation = stateOfTribe(s, to);
      const homeNation = stateOfTribe(s, from);
      const tradeValue = delivered *
        ((from.prices[caravan.giveKind] + to.prices[caravan.giveKind]) / 2);
      if (destNation && destNation.id !== homeNation?.id) {
        collectTariff(s, empireCtx(), destNation,
          `${from.name}商队`, tradeValue,
          `${Math.round(delivered)}份${RESOURCE_LABELS[caravan.giveKind]}`);
      }
      if (homeNation) {
        homeNation.tradeBalance = r1((homeNation.tradeBalance ?? 0) +
          tradeValue);
      }
      pushLedger(s, "贸易", from.cityName, to.cityName,
        `商队${caravan.bySea ? "海运" : "陆运"}${Math.round(delivered)}份${RESOURCE_LABELS[caravan.giveKind]}，换回${load}份${RESOURCE_LABELS[caravan.getKind]}`,
        tradeValue);
      if (caravan.path?.length) {
        recordTraffic(s, caravan.path, caravan.bySea ? 0.2 : 1);
        learnFromPath(s, empireCtx(), from.civId, caravan.path, 1.9);
      }
      if (merchant) {
        merchant.goods = r1((merchant.goods ?? 0) + delivered * 0.012);
        addMem(merchant, `${s.year}年在${to.cityName}完成一笔交换，见识了${to.culture?.totem ?? ""}图腾的族人`);
      }
      if (r.chance(0.24)) {
        addEvent(s, "贸易", `${from.name}与${to.name}完成交换`,
          `${caravan.merchantName}的商队抵达${to.cityName}，${Math.round(delivered)}份${RESOURCE_LABELS[caravan.giveKind]}换得${load}份${RESOURCE_LABELS[caravan.getKind]}。篝火旁的交谈让技艺与歌谣一同流动。`,
          from.civId);
      }
    } else {
      const delivered = caravan.cargo[caravan.getKind] ?? 0;
      const popFrom = tribePopOf(tribeMembers(s, from.id));
      deposit(from, popFrom, caravan.getKind, delivered);
      rel.tradeVol += delivered;
      relMem(s, rel, `${s.year}年，商队往来，互通${RESOURCE_LABELS[caravan.giveKind]}与${RESOURCE_LABELS[caravan.getKind]}`);
      const route = s.routes.find((x) =>
        (x.a === from.id && x.b === to.id) || (x.a === to.id && x.b === from.id));
      if (route) {
        route.vol += caravan.giveQty + delivered; route.trips++;
        route.lastSeason = s.seasonCount;
      } else {
        s.routes.push({ a: from.id, b: to.id, vol: caravan.giveQty + delivered,
          trips: 1, lastSeason: s.seasonCount });
        if (s.routes.length > 60) s.routes.splice(0, s.routes.length - 60);
      }
      if (merchant) {
        merchant.fame = clamp((merchant.fame ?? 0) + 1.6, 0, 100);
        merchant.skills.social = r1(clamp(merchant.skills.social + 1.2, 1, 98));
        residentLog(merchant, `${s.year}年，商队满载${RESOURCE_LABELS[caravan.getKind]}回到${from.cityName}。`);
        if ((merchant.fame ?? 0) > 34 && !merchant.title) merchant.title = "远行商人";
      }
      done.push(caravan.id);
    }
  }
  s.caravans = (s.caravans ?? []).filter((c) => !done.includes(c.id));
}

/** Techniques travel with people: trade, marriage and migration all carry
 *  practice experience toward the tribe that lacks it. */
function exchangeKnowledge(s: WorldState, r: Rng, a: Tribe, b: Tribe, strength: number) {
  // language difference throttles knowledge flow; shared script eases it
  const langDist = languageDistance(s, a.languageId, b.languageId);
  const scriptBonus = 1 + Math.min(
    (s.languages ?? []).find((l) => l.id === a.languageId)?.scriptStage ?? 0,
    (s.languages ?? []).find((l) => l.id === b.languageId)?.scriptStage ?? 0) * 0.09;
  strength = strength * (1 - langDist * 0.46) * scriptBonus;
  for (const def of TECH_DEFS) {
    const sa = a.techs[def.id], sb = b.techs[def.id];
    if (!sa || !sb) continue;
    if (sa.m > sb.m + 18) sb.xp += def.threshold * 0.016 * strength;
    if (sb.m > sa.m + 18) sa.xp += def.threshold * 0.016 * strength;
  }
  for (const def of ADV_TECH_DEFS) {
    const sa = a.advTechs?.[def.id], sb = b.advTechs?.[def.id];
    if (!sa || !sb) continue;
    if (sa.m > sb.m + 18) sb.xp += def.threshold * 0.014 * strength;
    if (sb.m > sa.m + 18) sa.xp += def.threshold * 0.014 * strength;
  }
  void r;
}

// ---------- diplomacy ----------
function tickDiplomacy(s: WorldState, r: Rng) {
  const tribes = aliveTribes(s);
  const pops = new Map(tribes.map((t) => [t.id, tribePopOf(tribeMembers(s, t.id))]));
  for (let i = 0; i < tribes.length; i++) for (let j = i + 1; j < tribes.length; j++) {
    const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
    const dist = distW(a.x, a.y, b.x, b.y);
    const existing = peekRelation(s, a.id, b.id);
    if (!existing && dist > 26) continue; // strangers across the world
    const rel = existing ?? relationBetween(s, a.id, b.id);
    if (dist > 30 && s.seasonCount - rel.lastContactSeason > 24) continue;
    const leaderA = leaderOf(s, a), leaderB = leaderOf(s, b);
    const wise = ((leaderA?.pers?.wise ?? 50) + (leaderB?.pers?.wise ?? 50)) / 2;
    const ambition = ((leaderA?.pers?.ambitious ?? 50) + (leaderB?.pers?.ambitious ?? 50)) / 2;
    const inWar = s.conflicts.some((c) => c.phase === "war" &&
      ((c.a === a.id && c.b === b.id) || (c.a === b.id && c.b === a.id)));
    // drift toward what the facts say: kinship, trade, culture, grievance,
    // contested land, complementary needs, fear of the stronger neighbour
    const contested = Math.min(a.contestedCells ?? 0, b.contestedCells ?? 0);
    const powerGap = Math.abs(Math.log10(Math.max(pops.get(a.id) ?? 1, 1)) -
      Math.log10(Math.max(pops.get(b.id) ?? 1, 1)));
    let baseline = (a.civId === b.civId ? 46 : 0)
      + rel.kinship * 7 + clamp(rel.tradeVol / 260, 0, 18)
      - cultureDistance(a, b) * 26 - rel.grievance * 0.85
      - clamp(contested * 0.55, 0, 22) * (rel.borderPact > s.seasonCount ? 0.25 : 1)
      - powerGap * 9 + (wise - 50) * 0.16 - (ambition - 50) * 0.1;
    if (inWar) baseline = Math.min(baseline, -58);
    rel.score = clamp(rel.score + (clamp(baseline, -92, 92) - rel.score) * 0.045 +
      r.range(-0.5, 0.5), -100, 100);
    rel.grievance = clamp(rel.grievance * 0.988 - (wise > 62 ? 0.14 : 0), 0, 100);
    rel.tradeVol *= 0.992;
    if (dist <= 26) rel.lastContactSeason = s.seasonCount;
    if (inWar) continue;

    const needy = (t: Tribe) => {
      const pop = pops.get(t.id) ?? 0;
      return t.store.food < pop * 0.75 || (t.envFx?.hazard && t.store.food < pop * 1.2);
    };
    // ---- aid: a hungry friend asks; the answer depends on surplus & heart
    for (const [asker, giver] of [[a, b], [b, a]] as [Tribe, Tribe][]) {
      if (!needy(asker) || rel.score < 6 || !r.chance(0.1)) continue;
      const popG = pops.get(giver.id) ?? 0, popA = pops.get(asker.id) ?? 0;
      const spare = surplusOf(giver, popG, "food");
      const giverLeader = leaderOf(s, giver);
      const generous = (giverLeader?.pers?.loyal ?? 50) - (giverLeader?.pers?.greedy ?? 50);
      if (spare > 40 && generous > -34) {
        const gift = Math.round(Math.min(spare * 0.5, popA * 0.85, 260));
        giver.store.food -= gift;
        deposit(asker, popA, "food", gift);
        rel.score = clamp(rel.score + 7, -100, 100);
        rel.trust = clamp(rel.trust + 8, 0, 100);
        relMem(s, rel, `${s.year}年，${asker.name}饥荒时${giver.name}送来${gift}份食物`);
        addEvent(s, "外交", `${giver.name}援助${asker.name}`,
          `${asker.name}的仓库见底，首领派人求援。${giver.name}送来${gift}份食物——这份恩情会被写进两族的歌谣。`,
          giver.civId);
      } else if (spare > 40) {
        rel.score = clamp(rel.score - 6, -100, 100);
        rel.grievance = clamp(rel.grievance + 9, 0, 100);
        relMem(s, rel, `${s.year}年，${asker.name}求援被${giver.name}拒绝`);
        addEvent(s, "外交", `${giver.name}拒绝了${asker.name}的求援`,
          `${giver.name}的仓库并不空，可首领选择关上营门。${asker.name}的使者空手而归，怨气在篝火旁蔓延。`,
          asker.civId);
      }
    }
    // ---- alliance: trust + a shared worry makes it real
    if (!rel.allied && rel.score > 44 && rel.trust > 34 && dist <= 26 && r.chance(0.07)) {
      const sharedThreat = tribes.some((t) => t.id !== a.id && t.id !== b.id &&
        ((peekRelation(s, a.id, t.id)?.score ?? 0) < -34 ||
         (peekRelation(s, b.id, t.id)?.score ?? 0) < -34));
      if (sharedThreat || rel.tradeVol > 320 || rel.kinship >= 2) {
        rel.allied = true;
        relMem(s, rel, `${s.year}年，${a.name}与${b.name}缔结联盟`);
        addEvent(s, "外交", `${a.name}与${b.name}结盟`,
          `两位首领在${a.cityName}与${b.cityName}之间的土地上交换图腾信物：${sharedThreat ? "共同的威胁让他们站到一起" : "长久的贸易与联姻终于结成盟约"}。一方受袭，另一方将送粮助战。`,
          a.civId);
      }
    }
    // ---- alliance breakdown
    if (rel.allied && (rel.grievance > 46 || rel.score < 2) && r.chance(0.12)) {
      rel.allied = false;
      rel.score = clamp(rel.score - 14, -100, 100);
      relMem(s, rel, `${s.year}年，盟约破裂`);
      addEvent(s, "外交", `${a.name}与${b.name}盟约破裂`,
        `积怨终于压垮了盟约。信物被退回，两族的商队开始绕道，边境重新紧张起来。`, a.civId);
    }
    // ---- marriage alliance: real people move, kinship is real
    if (rel.score > 26 && dist <= 22 && r.chance(0.035)) {
      marryAcrossTribes(s, r, a, b, rel);
    }
    // ---- border negotiation over contested land
    if (contested >= 6 && rel.borderPact <= s.seasonCount && rel.score > -26 &&
        wise > 46 && r.chance(0.09)) {
      rel.borderPact = s.seasonCount + 40;
      rel.grievance = clamp(rel.grievance - 12, 0, 100);
      rel.score = clamp(rel.score + 5, -100, 100);
      relMem(s, rel, `${s.year}年，就争议土地达成边界协定`);
      addEvent(s, "外交", `${a.name}与${b.name}划定边界`,
        `两族猎手在争议的${contested}片土地上立起石堆为界，约定猎场与水源的时节。摩擦的火种被暂时压下。`,
        a.civId);
    }
    // ---- insult / encroachment when relations rot
    if (rel.score < -38 && contested >= 4 && rel.borderPact <= s.seasonCount && r.chance(0.06)) {
      rel.grievance = clamp(rel.grievance + 8, 0, 100);
      relMem(s, rel, `${s.year}年，边境猎场发生争执`);
      if (r.chance(0.5)) {
        addEvent(s, "外交", `${a.name}与${b.name}边境摩擦`,
          `两族猎手在争议猎场相遇，猎物归属之争演变成推搡。首领们尚未表态，但族人的怨气在累积。`,
          a.civId);
      }
    }
  }
  // civ relations are the aggregate of tribe relations
  for (const ca of s.civs.filter((c) => c.alive)) {
    for (const cb of s.civs.filter((c) => c.alive && c.id > ca.id)) {
      const pairs: number[] = [];
      for (const ta of tribes.filter((t) => t.civId === ca.id)) {
        for (const tb of tribes.filter((t) => t.civId === cb.id)) {
          pairs.push(relationBetween(s, ta.id, tb.id).score);
        }
      }
      if (pairs.length) {
        s.relations[relKey(ca.id, cb.id)] = Math.round(
          pairs.reduce((x, y) => x + y, 0) / pairs.length);
      }
    }
  }
}

function marryAcrossTribes(s: WorldState, r: Rng, a: Tribe, b: Tribe, rel: TribeRelation) {
  const singles = (t: Tribe, sex: "男" | "女") => tribeMembers(s, t.id).filter((p) =>
    p.sex === sex && !p.spouseId && p.age >= 17 && p.age <= 42 && p.sick === 0);
  const brideFirst = r.chance(0.5);
  const from = brideFirst ? a : b, to = brideFirst ? b : a;
  const mover = singles(from, brideFirst ? "女" : "男")
    .sort((x, y) => (y.fame ?? 0) - (x.fame ?? 0))[0];
  const partner = singles(to, brideFirst ? "男" : "女")
    .sort((x, y) => (y.fame ?? 0) - (x.fame ?? 0))[0];
  if (!mover || !partner) return;
  noteMigration(s, mover.n);
  mover.tribeId = to.id; mover.civId = to.civId;
  mover.x = to.x; mover.y = to.y;
  mover.spouseId = partner.id; partner.spouseId = mover.id;
  setBond(s, mover, partner, "love", 48, `${s.year}年联姻`);
  rel.kinship++;
  rel.score = clamp(rel.score + 8, -100, 100);
  rel.trust = clamp(rel.trust + 7, 0, 100);
  relMem(s, rel, `${s.year}年，${mover.name}与${partner.name}联姻`);
  addMem(mover, `${s.year}年嫁娶到${to.name}，与${partner.name}结为伴侣`);
  residentLog(mover, `${s.year}年，离开${from.name}，与${to.name}的${partner.name}联姻。`);
  // dowry: real goods travel with the spouse
  const dowry = Math.round(Math.min(Math.max(0, surplusOf(from,
    tribePopOf(tribeMembers(s, from.id)), "hide") * 0.3), 46));
  if (dowry > 4) {
    from.store.hide -= dowry;
    deposit(to, tribePopOf(tribeMembers(s, to.id)), "hide", dowry);
  }
  exchangeKnowledge(s, r, from, to, 0.8);
  noteCultureContact(s, to, from, 12); // the newcomer carries songs and customs
  addEvent(s, "外交", `${from.name}与${to.name}联姻`,
    `${mover.name}带着${dowry > 4 ? `${dowry}份兽皮嫁妆与` : ""}故乡的歌谣来到${to.cityName}，与${partner.name}结为伴侣。两族从此有了血脉相连的理由。`,
    to.civId);
}

// ---------- conflict ----------
function tickConflicts(s: WorldState, r: Rng) {
  const tribes = aliveTribes(s);
  const pops = new Map(tribes.map((t) => [t.id, tribePopOf(tribeMembers(s, t.id))]));
  // ongoing wars
  for (const conflict of s.conflicts.filter((c) => c.phase === "war")) {
    const a = tribeById(s, conflict.a), b = tribeById(s, conflict.b);
    if (!a || !b || !a.alive || !b.alive) { conflict.phase = "done"; continue; }
    if (s.seasonCount - conflict.lastBattleSeason >= 1) {
      fightBattle(s, r, conflict, a, b);
    }
    a.warExhaustion = clamp((a.warExhaustion ?? 0) + 2.6, 0, 100);
    b.warExhaustion = clamp((b.warExhaustion ?? 0) + 2.6, 0, 100);
    const popA = pops.get(a.id) ?? 0, popB = pops.get(b.id) ?? 0;
    const exhausted = (a.warExhaustion ?? 0) > 62 || (b.warExhaustion ?? 0) > 62 ||
      popA < 70 || popB < 70 || s.year - conflict.startYear >= 6;
    if (exhausted && r.chance(0.55)) settleConflict(s, r, conflict, a, b);
  }
  // new conflicts from real tension
  const activeWars = s.conflicts.filter((c) => c.phase === "war").length;
  for (let i = 0; i < tribes.length; i++) for (let j = i + 1; j < tribes.length; j++) {
    const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
    if (a.civId === b.civId) continue;
    if (a.stateId != null && a.stateId === b.stateId) continue; // one state, one peace
    // tribes of two different states: the state-war system (military.ts)
    // owns that conflict; tribal raids here would double-settle losses
    if (a.stateId != null && b.stateId != null) continue;
    if (statesAllied(s, a.stateId, b.stateId)) continue; // treaty alliance holds
    const dist = distW(a.x, a.y, b.x, b.y);
    if (dist > 24) continue;
    const rel = relationBetween(s, a.id, b.id);
    if (rel.allied || rel.score > -30) continue;
    if (s.conflicts.some((c) => c.phase === "war" &&
        ((c.a === a.id && c.b === b.id) || (c.a === b.id && c.b === a.id)))) continue;
    const popA = pops.get(a.id) ?? 0, popB = pops.get(b.id) ?? 0;
    const hungry = (t: Tribe, pop: number) => clamp(1 - t.store.food / Math.max(pop * 1.2, 1), 0, 1);
    const contested = Math.min(a.contestedCells ?? 0, b.contestedCells ?? 0);
    const leaderA = leaderOf(s, a), leaderB = leaderOf(s, b);
    const aggression = Math.max(
      (leaderA?.pers?.brave ?? 50) * 0.5 + (leaderA?.pers?.ambitious ?? 50) * 0.5,
      (leaderB?.pers?.brave ?? 50) * 0.5 + (leaderB?.pers?.ambitious ?? 50) * 0.5);
    const tension = rel.grievance * 0.9 + contested * 1.15 +
      Math.max(hungry(a, popA), hungry(b, popB)) * 34 +
      Math.max(0, -rel.score - 30) * 0.7 + (aggression - 50) * 0.35 -
      (rel.borderPact > s.seasonCount ? 26 : 0);
    if (tension < 68 || !r.chance(clamp((tension - 60) / 170, 0.02, 0.28))) continue;
    const stronger = tribeStrength(s, a) >= tribeStrength(s, b) ? a : b;
    const weaker = stronger === a ? b : a;
    const ratio = tribeStrength(s, stronger) / Math.max(tribeStrength(s, weaker), 1);
    const cause = contested >= 6 ? "领地争议"
      : Math.max(hungry(a, popA), hungry(b, popB)) > 0.55 ? "资源短缺"
      : "历史积怨";
    // the weaker side chooses: retreat, negotiate, or stand and fight
    const weakLeader = leaderOf(s, weaker);
    const weakWise = weakLeader?.pers?.wise ?? 50;
    if (ratio > 2.1 && weakWise > 52 && r.chance(0.55)) {
      // negotiated tribute instead of a hopeless war
      const tributeKind: ResourceKind = weaker.store.hide > 40 ? "hide" : "food";
      const tribute = Math.round(Math.min(weaker.store[tributeKind] * 0.32, 130));
      if (tribute > 10) {
        weaker.store[tributeKind] -= tribute;
        deposit(stronger, tribePopOf(tribeMembers(s, stronger.id)), tributeKind, tribute);
        rel.grievance = clamp(rel.grievance + 10, 0, 100);
        rel.score = clamp(rel.score - 4, -100, 100);
        relMem(s, rel, `${s.year}年，${weaker.name}以${tribute}份${RESOURCE_LABELS[tributeKind]}换取和平`);
        addEvent(s, "冲突", `${weaker.name}向${stronger.name}纳贡求和`,
          `实力悬殊，${weaker.name}首领选择谈判：送出${tribute}份${RESOURCE_LABELS[tributeKind]}，换取${stronger.name}的猎手退回边界。屈辱被记在心里。`,
          weaker.civId);
        continue;
      }
    }
    if (ratio > 2.6 && (weakLeader?.pers?.brave ?? 50) < 42 && r.chance(0.4)) {
      const site = bestCampSite(s, r, weaker.x, weaker.y, 7, 15);
      if (site) {
        weaker.x = site.x; weaker.y = site.y;
        weaker.cityName = `${personName(r)}${r.pick(CITY_SUFFIX)}`;
        weaker.buildings.huts = Math.floor(weaker.buildings.huts * 0.5);
        weaker.settlements = [];
        weaker.lastMoveSeason = s.seasonCount;
        for (const p of tribeMembers(s, weaker.id)) {
          p.x = site.x + r.range(-1, 1); p.y = site.y + r.range(-1, 1);
        }
        rel.grievance = clamp(rel.grievance + 14, 0, 100);
        relMem(s, rel, `${s.year}年，${weaker.name}被迫迁徙避战`);
        addEvent(s, "冲突", `${weaker.name}迁徙避战`,
          `面对${stronger.name}的压力，${weaker.name}放弃营地，迁往${weaker.cityName}。旧领地空了出来，仇恨却没有。`,
          weaker.civId);
        computeTerritory(s);
        continue;
      }
    }
    if (activeWars >= 3) continue;
    const isWar = tension > 88 && ratio < 2.4;
    const conflict: Conflict = {
      id: s.nextId++, a: a.id, b: b.id, cause,
      phase: isWar ? "war" : "raid",
      startYear: s.year, endYear: null,
      intensity: clamp(tension / 130, 0.3, 1),
      casualtiesA: 0, casualtiesB: 0, lastBattleSeason: s.seasonCount,
      outcome: "",
    };
    s.conflicts.push(conflict);
    rel.score = clamp(rel.score - 16, -100, 100);
    rel.allied = false;
    relMem(s, rel, `${s.year}年，因${cause}爆发${isWar ? "战争" : "袭击"}`);
    addEvent(s, "冲突", `${a.name}与${b.name}${isWar ? "爆发战争" : "发生袭击"}`,
      `${cause}终于点燃了火药桶。${stronger.name}的猎手越过边界，${weaker.name}的篝火旁响起警报。`,
      stronger.civId);
    fightBattle(s, r, conflict, a, b);
    if (!isWar) {
      conflict.phase = "done"; conflict.endYear = s.year;
      conflict.outcome = "袭击后各自退回边界";
    }
  }
  s.conflicts = s.conflicts.filter((c, i) =>
    c.phase === "war" || i >= s.conflicts.length - 24);
}

function allySupport(s: WorldState, tribe: Tribe): { strength: number; from: Tribe | null } {
  // fellow members of the same state march together
  if (tribe.stateId != null) {
    const nation = (s.states ?? []).find((n) => n.id === tribe.stateId && n.alive);
    if (nation) {
      let strength = 0; let from: Tribe | null = null;
      for (const tid of nation.tribeIds) {
        if (tid === tribe.id) continue;
        const mate = tribeById(s, tid);
        if (mate?.alive) { strength += tribeStrength(s, mate) * 0.22; from = from ?? mate; }
      }
      if (strength > 0) return { strength, from };
    }
  }
  for (const rel of s.diplomacy ?? []) {
    if (!rel.allied) continue;
    const otherId = rel.a === tribe.id ? rel.b : rel.b === tribe.id ? rel.a : null;
    if (otherId == null) continue;
    const ally = tribeById(s, otherId);
    if (ally?.alive) return { strength: tribeStrength(s, ally) * 0.3, from: ally };
  }
  return { strength: 0, from: null };
}

function fightBattle(s: WorldState, r: Rng, conflict: Conflict, a: Tribe, b: Tribe) {
  conflict.lastBattleSeason = s.seasonCount;
  const supportA = allySupport(s, a), supportB = allySupport(s, b);
  const powerA = tribeStrength(s, a) * r.range(0.78, 1.26) + supportA.strength;
  const powerB = tribeStrength(s, b) * r.range(0.78, 1.26) + supportB.strength *
    (1.08); // defenders know the land
  const [winner, loser, winPower, losePower] = powerA >= powerB
    ? [a, b, powerA, powerB] : [b, a, powerB, powerA];
  const margin = clamp((winPower - losePower) / Math.max(winPower, 1), 0, 0.85);
  const loserSeverity = clamp(0.028 + conflict.intensity * 0.075 * (0.55 + margin), 0.02, 0.17);
  const winnerSeverity = loserSeverity * clamp(0.75 - margin * 0.55, 0.16, 0.75);
  const deathsLoser = damageTribe(s, r, loser, loserSeverity, "在冲突中死去");
  const deathsWinner = damageTribe(s, r, winner, winnerSeverity, "在冲突中死去");
  if (winner === a) { conflict.casualtiesA += deathsWinner; conflict.casualtiesB += deathsLoser; }
  else { conflict.casualtiesB += deathsWinner; conflict.casualtiesA += deathsLoser; }
  // loot is carried home, not conjured
  let lootText = "";
  for (const kind of ["food", "hide", "ore"] as ResourceKind[]) {
    const loot = Math.round(Math.min(loser.store[kind] * (0.1 + margin * 0.22), 170));
    if (loot > 6) {
      loser.store[kind] -= loot;
      deposit(winner, tribePopOf(tribeMembers(s, winner.id)), kind, loot);
      lootText += `${loot}份${RESOURCE_LABELS[kind]} `;
    }
  }
  loser.unrest = clamp((loser.unrest ?? 20) + 9, 0, 100);
  loser.legitimacy = clamp((loser.legitimacy ?? 55) - 5, 2, 97);
  winner.morale = clamp(winner.morale + 4, 0, 100);
  const rel = relationBetween(s, a.id, b.id);
  rel.grievance = clamp(rel.grievance + 9, 0, 100);
  rel.score = clamp(rel.score - 6, -100, 100);
  const allyNote = (winner === a ? supportA.from : supportB.from)
    ? `盟友${(winner === a ? supportA.from : supportB.from)?.name}的援军起了作用。` : "";
  addEvent(s, "冲突", `${winner.name}在交锋中占上风`,
    `${loser.name}约${Math.round(deathsLoser)}人死伤，${winner.name}约${Math.round(deathsWinner)}人${lootText ? `，营地被劫走${lootText.trim()}` : ""}。${allyNote}茅屋与仓库的损伤要靠族人一砖一木重建。`,
    winner.civId);
  aggregateCiv(s, s.civs.find((c) => c.id === a.civId) as Civ);
  aggregateCiv(s, s.civs.find((c) => c.id === b.civId) as Civ);
}

function settleConflict(s: WorldState, r: Rng, conflict: Conflict, a: Tribe, b: Tribe) {
  const popA = tribePopOf(tribeMembers(s, a.id));
  const popB = tribePopOf(tribeMembers(s, b.id));
  const strengthA = tribeStrength(s, a), strengthB = tribeStrength(s, b);
  const [winner, loser] = strengthA >= strengthB ? [a, b] : [b, a];
  const loserPop = winner === a ? popB : popA;
  const rel = relationBetween(s, a.id, b.id);
  conflict.phase = "done"; conflict.endYear = s.year;
  a.warExhaustion = clamp((a.warExhaustion ?? 0) * 0.4, 0, 100);
  b.warExhaustion = clamp((b.warExhaustion ?? 0) * 0.4, 0, 100);
  // fusion: a shattered tribe is absorbed, culture and all
  if (loserPop < 64 && r.chance(0.72)) {
    const members = tribeMembers(s, loser.id);
    let absorbed = 0;
    for (const p of members) {
      absorbed += p.n;
      p.tribeId = winner.id; p.civId = winner.civId;
      p.x = winner.x + r.range(-1, 1); p.y = winner.y + r.range(-1, 1);
      residentLog(p, `${s.year}年，${loser.name}战败并入${winner.name}。`);
    }
    noteMigration(s, absorbed);
    for (const k of STORE_KINDS) winner.store[k] += loser.store[k];
    winner.settlements = [...(winner.settlements ?? []), ...(loser.settlements ?? [])].slice(0, 6);
    noteCultureContact(s, winner, loser, 34);
    loser.alive = false; loser.settlements = [];
    detachTribeFromState(s, loser, "被征服融合");
    conflict.outcome = `${loser.name}并入${winner.name}`;
    relMem(s, rel, `${s.year}年，${loser.name}战败融合`);
    addEvent(s, "冲突", `${loser.name}并入${winner.name}`,
      `战争耗尽了${loser.name}，约${Math.round(absorbed)}名幸存者带着${loser.culture?.totem ?? ""}图腾与歌谣成为${winner.name}的一员。两个部落的文化从此在同一堆篝火旁交融。`,
      winner.civId);
    computeTerritory(s);
    return;
  }
  // reparations + territory transfer
  const reparations: string[] = [];
  for (const kind of ["food", "hide", "ore"] as ResourceKind[]) {
    const pay = Math.round(Math.min(loser.store[kind] * 0.26, 220));
    if (pay > 8) {
      loser.store[kind] -= pay;
      deposit(winner, tribePopOf(tribeMembers(s, winner.id)), kind, pay);
      reparations.push(`${pay}份${RESOURCE_LABELS[kind]}`);
    }
  }
  let territoryNote = "";
  const ceded = (loser.settlements ?? [])
    .sort((x, y) => distW(x.x, x.y, winner.x, winner.y) - distW(y.x, y.y, winner.x, winner.y))[0];
  if (ceded) {
    loser.settlements = loser.settlements.filter((x) => x.id !== ceded.id);
    winner.settlements = [...(winner.settlements ?? []), ceded].slice(0, 6);
    // some of the settlement's families stay and change allegiance
    const families = r.shuffle(tribeMembers(s, loser.id)
      .filter((p) => p.age >= 14 && p.id !== loser.leaderId));
    let moved = 0;
    for (const p of families) {
      if (moved >= ceded.pop * 0.55) break;
      p.tribeId = winner.id; p.civId = winner.civId;
      p.x = ceded.x + r.range(-1, 1); p.y = ceded.y + r.range(-1, 1);
      moved += p.n;
      residentLog(p, `${s.year}年，${ceded.name}割让给${winner.name}，我们留了下来。`);
    }
    noteMigration(s, moved);
    territoryNote = `聚落${ceded.name}连同约${Math.round(moved)}名居民一并割让`;
  } else {
    loser.landBonus = clamp((loser.landBonus ?? 0) - 0.55, -1.6, 1.6);
    winner.landBonus = clamp((winner.landBonus ?? 0) + 0.4, -1.6, 1.6);
    territoryNote = "边界向败方一侧推移";
  }
  rel.borderPact = s.seasonCount + 60;
  rel.score = clamp(rel.score + 13, -100, 100);
  onConflictSettled(s, r, winner, loser); // annexation / vassalage / grievance
  rel.grievance = clamp(rel.grievance - 16, 0, 100);
  conflict.outcome = `停战：${territoryNote}${reparations.length ? `，赔偿${reparations.join("、")}` : ""}`;
  relMem(s, rel, `${s.year}年停战，${territoryNote}`);
  addEvent(s, "冲突", `${a.name}与${b.name}停战议和`,
    `疲惫压倒了仇恨。${loser.name}付出${reparations.join("、") || "沉重代价"}作为赔偿，${territoryNote}。这场因${conflict.cause}而起的战争共造成约${Math.round(conflict.casualtiesA + conflict.casualtiesB)}人死伤，石堆重新立起为界。`,
    winner.civId);
  computeTerritory(s);
}

// ---------- culture diffusion, fusion & divergence ----------
/** Contact points accumulate from trade, marriage, migration and absorption.
 *  Enough contact and the host adopts real elements of the other culture;
 *  deep two-way mixing births a new branch in the genealogy. */
function noteCultureContact(s: WorldState, host: Tribe, source: Tribe, amount: number) {
  if (!host.culture || !source.culture || host.id === source.id) return;
  if (!host.cultureContact) host.cultureContact = {};
  const key = String(source.id);
  host.cultureContact[key] = (host.cultureContact[key] ?? 0) + amount;
  const total = host.cultureContact[key] ?? 0;
  const adopted = host.adopted ?? (host.adopted = []);
  const tryAdopt = (label: string, apply: () => string) => {
    if (adopted.includes(label)) return false;
    adopted.push(label);
    if (adopted.length > 8) adopted.splice(0, adopted.length - 8);
    const text = apply();
    addEvent(s, "文化", `${host.name}吸收了${source.name}的文化`,
      text, host.civId);
    return true;
  };
  if (total >= 48 && source.culture.values.some((v) => !host.culture?.values.includes(v))) {
    const value = source.culture.values.find((v) => !host.culture?.values.includes(v)) as string;
    tryAdopt(`价值观:${value}`, () => {
      host.culture?.values.push(value);
      if (host.culture && host.culture.values.length > 4) host.culture.values.shift();
      return `长久往来之后，「${value}」成为${host.name}篝火旁的新信条——这是从${source.name}那里学来的。`;
    });
  } else if (total >= 92 && host.culture.festival !== source.culture.festival) {
    const fest = source.culture.festival;
    tryAdopt(`节日:${fest}`, () => {
      if (host.culture) {
        host.culture.custom = `${host.culture.custom}；也庆祝来自${source.name}的${fest}`;
      }
      return `${host.name}开始在${seasonName(source.culture?.festivalSeason ?? 2)}季庆祝${fest}，最初只是为了招待${source.name}的商队，如今已是自家的日子。`;
    });
  } else if (total >= 140 && host.culture.faith !== source.culture.faith &&
      !host.culture.faith.includes("交融")) {
    const faith = source.culture.faith;
    tryAdopt(`信仰:${faith}`, () => {
      if (host.culture) host.culture.faith = `${host.culture.faith}与${faith}交融`;
      return `${host.name}的祭坛上，${source.culture?.totem ?? ""}的象征被摆在${host.culture?.totem ?? ""}旁边。两种信仰没有互相吞没，而是长成了新的样子。`;
    });
  } else if (total >= 195 && host.culture.language !== source.culture.language &&
      !host.culture.language.includes("借词")) {
    const lang = source.culture.language;
    tryAdopt(`语言:${lang}`, () => {
      if (host.culture) host.culture.language = `${host.culture.language}（含${lang}借词）`;
      return `${host.name}的语言里多了许多来自${lang}的词——多半是货物、亲戚与远方的名字。孩子们说得比老人还顺。`;
    });
  }
  // deep mixing: a genuinely new culture branch is born
  if (total >= 275 && host.cultureId && source.cultureId &&
      host.cultureId !== source.cultureId) {
    const parentId = host.cultureId;
    host.cultureId = registerCulture(s, host, parentId,
      [parentId, source.cultureId],
      `${host.name}与${source.name}长期通婚贸易，语言、信仰与习俗深度交融，${s.year}年形成独立的文化分支。`);
    host.cultureContact[key] = 40;
    host.culture.cohesion = clamp(host.culture.cohesion + 6, 5, 100);
    addEvent(s, "文化", `${host.name}形成新的文化分支`,
      `既不完全是${host.culture.totem}的后裔，也不再是${source.name}的客人——${host.name}的歌谣、节日与禁忌长成了自己的模样，文化谱系上多了一条新枝。`,
      host.civId);
  }
}

function tickCulture(s: WorldState, r: Rng) {
  const tribes = aliveTribes(s);
  // neighbour contact: shared borders and roads carry songs both ways
  for (let i = 0; i < tribes.length; i++) for (let j = i + 1; j < tribes.length; j++) {
    const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
    const dist = distW(a.x, a.y, b.x, b.y);
    if (dist > 15) continue;
    const rel = relationBetween(s, a.id, b.id);
    if (rel.score < -30) continue;
    const flow = clamp((15 - dist) * 0.032 + (rel.allied ? 0.2 : 0) +
      clamp(rel.tradeVol / 1400, 0, 0.5), 0, 1.1);
    if (flow > 0.25) {
      noteCultureContact(s, a, b, flow);
      noteCultureContact(s, b, a, flow);
    }
  }
  // divergence: separated tribes drift apart as environments differ
  if (s.season !== 3) return; // yearly
  for (const tribe of tribes) {
    if (!tribe.culture) continue;
    const parent = tribe.parentTribeId ? tribeById(s, tribe.parentTribeId) : undefined;
    const isolation = parent?.alive
      ? clamp(distW(tribe.x, tribe.y, parent.x, parent.y) / 16, 0.15, 1.4)
      : 0.35;
    const contact = Object.values(tribe.cultureContact ?? {})
      .reduce((x, y) => x + y, 0);
    tribe.cultureDrift = clamp((tribe.cultureDrift ?? 0) +
      isolation * r.range(1.2, 2.6) - clamp(contact / 260, 0, 1.1), 0, 130);
    if (tribe.cultureDrift >= 100 && tribe.cultureId) {
      const oldCulture = s.cultures.find((c) => c.id === tribe.cultureId);
      // language and totem take a local turn, read off the new homeland
      const civ = s.civs.find((c) => c.id === tribe.civId);
      const local = civ ? deriveCulture(s, civ, tribe.x, tribe.y) : null;
      if (local && local.totem !== tribe.culture.totem) {
        tribe.culture.totem = `${tribe.culture.totem}与${local.totem}`;
      }
      tribe.culture.language = tribe.culture.language.replace(/语.*$/, "语·新方言");
      const parentId = tribe.cultureId;
      tribe.cultureId = registerCulture(s, tribe, parentId, [],
        `与母文化「${oldCulture?.name ?? "源头"}」分离多年，在${tribe.cityName}一带的环境与历史中逐渐形成独立认同。`);
      tribe.cultureDrift = 18;
      tribe.culture.cohesion = clamp(tribe.culture.cohesion + 5, 5, 100);
      tribe.culture.origin = `${tribe.culture.origin} 后来与母族渐行渐远，方言与图腾都带上了${tribe.cityName}的印记。`;
      addEvent(s, "文化", `${tribe.name}形成独立的文化认同`,
        `几代人过去，${tribe.name}的孩子已经听不太懂母族的歌谣。${tribe.culture.language}、${tribe.culture.totem}图腾——他们有了自己的名字。`,
        tribe.civId);
    }
  }
}

// ---------- climate & hazards ----------
function tickHazards(s: WorldState, r: Rng) {
  // climate drifts slowly; rainfall follows it with its own momentum
  s.climate = clamp(s.climate + r.range(-0.012, 0.012), -1, 1);
  s.rainfall = clamp((s.rainfall ?? 0) * 0.86 + r.range(-0.34, 0.34) -
    s.climate * 0.05, -1, 1);
  const tribes = aliveTribes(s);
  // expire finished hazards
  for (const hazard of [...(s.hazards ?? [])]) {
    if (s.seasonCount >= hazard.endsSeason) {
      s.hazards = s.hazards.filter((h) => h.id !== hazard.id);
      const affected = tribes.filter((t) =>
        distW(t.x, t.y, hazard.x, hazard.y) <= hazard.radius);
      for (const t of affected) {
        t.stockpile = Math.max(0, (t.stockpile ?? 0) - 0.3);
        if (t.culture) t.culture.cohesion = clamp(t.culture.cohesion + 2.5, 5, 100);
      }
      if (affected.length) {
        addEvent(s, "灾害", `${HAZARD_LABELS[hazard.kind]}结束`,
          `${affected.map((t) => t.name).join("、")}熬过了${HAZARD_LABELS[hazard.kind]}。族人修补茅屋、清点仓库，把这段日子编进歌谣，也把教训刻进禁忌。`,
          affected[0]?.civId ?? null);
      }
    }
  }
  // new hazards arise from the conditions that actually cause them
  const activeKinds = new Set((s.hazards ?? []).map((h) => h.kind));
  const startHazard = (kind: HazardKind, tribe: Tribe, severity: number, seasons: number, note: string) => {
    const hazard: Hazard = {
      id: s.nextId++, kind, x: tribe.x, y: tribe.y,
      radius: r.range(6, 10), severity: clamp(severity, 0.25, 1),
      startedSeason: s.seasonCount, endsSeason: s.seasonCount + seasons, note,
    };
    s.hazards.push(hazard);
    // residents respond from what they have: stored food, cohesion, faith
    for (const t of tribes.filter((x) => distW(x.x, x.y, hazard.x, hazard.y) <= hazard.radius)) {
      t.stockpile = clamp((t.stockpile ?? 0) + 0.45, 0, 0.9); // 储粮
      const civ = s.civs.find((c) => c.id === t.civId);
      if (civ) civ.faith = clamp(civ.faith + 3.5, 0, 100);
      const leader = leaderOf(s, t);
      if (leader) addMem(leader, `${s.year}年${HAZARD_LABELS[kind]}来袭，带领族人储粮应对`);
    }
    addEvent(s, "灾害", `${tribe.name}一带遭遇${HAZARD_LABELS[kind]}`,
      note, tribe.civId);
    return hazard;
  };
  for (const tribe of tribes) {
    const pop = tribePopOf(tribeMembers(s, tribe.id));
    const biome = biomeAt(s, Math.round(tribe.x), Math.round(tribe.y));
    const nearBiomes = new Set<Biome>();
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      nearBiomes.add(biomeAt(s, ((Math.round(tribe.x) + dx) % W + W) % W,
        clamp(Math.round(tribe.y) + dy, 1, H - 2)));
    }
    if (!activeKinds.has("drought") && s.season >= 1 && s.season <= 2 &&
        (s.rainfall ?? 0) < -0.42 && s.climate > -0.1 &&
        r.chance(0.034 + Math.abs(s.rainfall) * 0.06)) {
      startHazard("drought", tribe, 0.45 + Math.abs(s.rainfall) * 0.5, r.int(3, 6),
        `雨季爽约，${tribe.cityName}一带的水源一天天变浅。野果干瘪、猎物远走，族人开始定量分配口粮、加深储藏坑——干旱将真实地压低每一份收成。`);
      activeKinds.add("drought");
    } else if (!activeKinds.has("flood") && (s.season === 0 || s.season === 1) &&
        (s.rainfall ?? 0) > 0.48 && (nearBiomes.has("swamp") || nearBiomes.has("sea") || nearBiomes.has("beach")) &&
        r.chance(0.034 + s.rainfall * 0.055)) {
      const hazard = startHazard("flood", tribe, 0.4 + s.rainfall * 0.45, r.int(1, 3),
        `连日暴雨让河水漫过${tribe.cityName}的低地，农田与储藏坑进水。族人把粮食搬上高处，茅屋的地基在泥水里泡软。`);
      damageHazardArea(s, r, hazard, 0.05);
      activeKinds.add("flood");
    } else if (!activeKinds.has("coldsnap") && s.season === 3 && s.climate < -0.3 &&
        r.chance(0.04 + Math.abs(s.climate) * 0.07)) {
      startHazard("coldsnap", tribe, 0.45 + Math.abs(s.climate) * 0.5, r.int(1, 2),
        `寒潮自极地压下，${tribe.cityName}的篝火彻夜不熄仍驱不散寒意。衣物与柴火的储备，决定了这个冬天谁能熬过去。`);
      activeKinds.add("coldsnap");
    } else if (!activeKinds.has("wildfire") && (s.season === 1 || s.season === 2) &&
        (s.rainfall ?? 0) < -0.25 && nearBiomes.has("forest") &&
        r.chance(0.024 + Math.abs(s.rainfall) * 0.035)) {
      const hazard = startHazard("wildfire", tribe, r.range(0.45, 0.85), r.int(1, 2),
        `干雷点燃了${tribe.cityName}旁的林地，火线借风推进。猎场与木材在烈焰中化为灰烬，族人提水开辟隔离带。`);
      damageHazardArea(s, r, hazard, 0.09);
      activeKinds.add("wildfire");
    } else if (!activeKinds.has("epidemic") && pop > 150) {
      const housing = housingCapacity(tribe);
      const density = pop / Math.max(housing, 1);
      const tradeContact = (s.caravans ?? []).some((c) => c.toTribe === tribe.id) ||
        (s.routes ?? []).some((rt) => (rt.a === tribe.id || rt.b === tribe.id) &&
          s.seasonCount - rt.lastSeason < 8);
      const sickNow = tribeMembers(s, tribe.id).filter((p) => p.sick > 0).length;
      if (density > 1.02 && (tradeContact || sickNow > 4) &&
          r.chance(0.02 + (density - 1) * 0.09 + (tradeContact ? 0.02 : 0))) {
        startHazard("epidemic", tribe, r.range(0.4, 0.8), r.int(2, 4),
          `疾病在${tribe.cityName}拥挤的茅屋间蔓延${tradeContact ? "，往来商队也可能把病气带向远方" : ""}。医者隔离病人、焚烧衣物，集市与远行被迫暂停。`);
        activeKinds.add("epidemic");
      }
    }
    void biome;
  }
  // per-tribe environmental effects for this season's labour & health
  for (const tribe of tribes) {
    const fx = { yieldMul: 1, farmMul: 1, healthDrain: 0, sickChance: 0, hazard: "" };
    for (const hazard of s.hazards ?? []) {
      if (distW(tribe.x, tribe.y, hazard.x, hazard.y) > hazard.radius) continue;
      const sev = hazard.severity;
      fx.hazard = hazard.kind;
      if (hazard.kind === "drought") {
        fx.yieldMul *= 1 - sev * 0.42; fx.farmMul *= 1 - sev * 0.55;
        fx.healthDrain += sev * 1.1;
      } else if (hazard.kind === "flood") {
        fx.yieldMul *= 1 - sev * 0.3; fx.farmMul *= 1 - sev * 0.62;
        fx.sickChance += sev * 0.03;
      } else if (hazard.kind === "coldsnap") {
        const clothingShield = clamp(tribe.clothing / 85, 0.25, 1);
        const fireShield = tribe.buildings.campfire && hasTech(tribe, "fire") ? 0.55 : 1;
        fx.yieldMul *= 1 - sev * 0.26;
        fx.healthDrain += sev * 3.4 * (1.15 - clothingShield) * fireShield;
      } else if (hazard.kind === "wildfire") {
        fx.yieldMul *= 1 - sev * 0.38; fx.healthDrain += sev * 1.6;
      } else if (hazard.kind === "epidemic") {
        const healers = tribeMembers(s, tribe.id).filter((p) => p.job === "healer").length;
        fx.yieldMul *= 1 - sev * 0.2;
        fx.sickChance += sev * 0.085 * clamp(1.15 - healers * 0.09, 0.4, 1.15);
        fx.healthDrain += sev * 0.8;
      }
    }
    tribe.envFx = fx;
    // stockpiling relaxes when no hazard threatens
    if (!fx.hazard) tribe.stockpile = Math.max(0, (tribe.stockpile ?? 0) - 0.06);
  }
  // hazards eat the land itself, season by season
  for (const hazard of s.hazards ?? []) {
    for (const nd of s.nodes) {
      if (distW(hazard.x, hazard.y, nd.x, nd.y) > hazard.radius) continue;
      if (hazard.kind === "drought" && (nd.kind === "food" || nd.kind === "water" || nd.kind === "game")) {
        nd.amount *= 1 - hazard.severity * 0.09;
      } else if (hazard.kind === "wildfire" && (nd.kind === "wood" || nd.kind === "game" || nd.kind === "food")) {
        nd.amount *= 1 - hazard.severity * 0.16;
      } else if (hazard.kind === "flood" && nd.kind === "food") {
        nd.amount *= 1 - hazard.severity * 0.1;
      }
    }
  }
}

function damageHazardArea(s: WorldState, r: Rng, hazard: Hazard, severity: number) {
  for (const tribe of aliveTribes(s)) {
    if (distW(tribe.x, tribe.y, hazard.x, hazard.y) > hazard.radius) continue;
    const storageShield = hasTech(tribe, "storage") && tribe.buildings.storage > 0 ? 0.55 : 1;
    const deaths = damageTribe(s, r, tribe,
      severity * hazard.severity * storageShield,
      `在${HAZARD_LABELS[hazard.kind]}中死去`);
    if (deaths > 2) {
      addEvent(s, "灾害", `${tribe.name}在${HAZARD_LABELS[hazard.kind]}中受创`,
        `约${Math.round(deaths)}人死伤，茅屋与仓库受损。${storageShield < 1 ? "储藏室保住了一部分粮食，" : ""}重建将占用接下来几个季节的劳动力。`,
        tribe.civId);
    }
    // farms in the path are washed / burned away
    if (hazard.kind === "flood" || hazard.kind === "wildfire") {
      tribe.buildings.farms = Math.max(0,
        tribe.buildings.farms - Math.ceil(tribe.buildings.farms * hazard.severity * 0.4));
      for (const st of tribe.settlements ?? []) {
        if (distW(st.x, st.y, hazard.x, hazard.y) <= hazard.radius) {
          st.farms = Math.max(0, st.farms - 1);
          st.huts = Math.max(0, st.huts - Math.ceil(st.huts * hazard.severity * 0.3));
        }
      }
    }
  }
}

// ---------- observation reports ----------
function generateReport(s: WorldState, initial = false) {
  const tribes = aliveTribes(s);
  if (!tribes.length) return;
  const ranked = [...tribes].sort((a, b) =>
    tribePopOf(tribeMembers(s, b.id)) - tribePopOf(tribeMembers(s, a.id)));
  const prev = s.reports[s.reports.length - 1];
  const total = totalPop(s);
  const lines: string[] = [];
  lines.push(`全球人口${total.toLocaleString()}${prev ? `（${total >= prev.pop ? "较上期 +" : "较上期 "}${(total - prev.pop).toLocaleString()}）` : ""}，存活文明${s.civs.filter((c) => c.alive).length}个、部落${tribes.length}个。气候${s.climate > 0.25 ? "偏暖" : s.climate < -0.25 ? "偏冷" : "温和"}，降雨${(s.rainfall ?? 0) > 0.35 ? "丰沛" : (s.rainfall ?? 0) < -0.35 ? "稀少" : "适中"}。`);
  const nations = (s.states ?? []).filter((n) => n.alive);
  if (nations.length) {
    lines.push(`国家格局：${nations.map((n) =>
      `${n.flag.symbol}${n.name}（${POLITY_LABELS[n.polity]}，都${n.capitalName}，${Math.round(n.pop)}人，${n.currencyKind !== "none" ? n.currencyName : "以物易物"}，满意度${n.satisfaction.toFixed(0)}${n.vassalOf ? "，附属国" : ""}）`).join("；")}。`);
  }
  const eraLine = s.civs.filter((c) => c.alive)
    .map((c) => `${c.name}·${ERAS[c.eraIdx ?? 0]}（${(c.eraScore ?? 0).toFixed(0)}分）`).join("、");
  if (eraLine) lines.push(`时代分布：${eraLine}。`);
  for (const tribe of ranked.slice(0, 6)) {
    const pop = Math.round(tribePopOf(tribeMembers(s, tribe.id)));
    const leader = leaderOf(s, tribe);
    const civ = s.civs.find((c) => c.id === tribe.civId);
    lines.push(`· ${tribe.name}（${civ?.name ?? ""}）：${pop.toLocaleString()}人，${GOV_LABELS[tribe.gov ?? "election"]}${leader ? `，首领${leader.name}` : ""}；领地${tribe.landCells ?? 0}格、聚落${(tribe.settlements?.length ?? 0) + 1}处；特产${tribe.specialty}；${tribe.culture?.totem ?? ""}图腾、${tribe.culture?.faith ?? ""}；科技${knownTechCount(tribe)}/12，士气${tribe.morale.toFixed(0)}${tribe.fair ? "，设有集市" : ""}。`);
  }
  const alliances = (s.diplomacy ?? []).filter((d) => d.allied);
  const hostile = (s.diplomacy ?? []).filter((d) => dipStatusOf(d) === "hostile");
  const wars = (s.conflicts ?? []).filter((c) => c.phase === "war");
  const nameOf = (id: number) => tribeById(s, id)?.name ?? "已消亡的部落";
  if (alliances.length) {
    lines.push(`外交：${alliances.map((d) => `${nameOf(d.a)}—${nameOf(d.b)}结盟`).join("；")}。`);
  }
  if (hostile.length) {
    lines.push(`紧张关系：${hostile.map((d) => `${nameOf(d.a)}与${nameOf(d.b)}敌对`).join("；")}。`);
  }
  if (wars.length) {
    lines.push(`进行中的战争：${wars.map((c) => `${nameOf(c.a)} vs ${nameOf(c.b)}（因${c.cause}，自${c.startYear}年）`).join("；")}。`);
  }
  const routes = [...(s.routes ?? [])].sort((a, b) => b.vol - a.vol).slice(0, 3);
  if (routes.length) {
    lines.push(`最繁忙的商路：${routes.map((rt) => `${nameOf(rt.a)}—${nameOf(rt.b)}（往来${rt.trips}趟）`).join("；")}。`);
  }
  if ((s.hazards ?? []).length) {
    lines.push(`当前灾害：${s.hazards.map((h) => HAZARD_LABELS[h.kind]).join("、")}。`);
  }
  const decadeEvents = s.events.filter((e) => e.year > s.year - 10 &&
    ["冲突", "外交", "领土", "文化", "科技", "灭亡", "时代", "国家", "王朝", "经济", "法律"].includes(e.kind));
  if (decadeEvents.length && !initial) {
    lines.push(`近十年大事：${decadeEvents.slice(-5).map((e) => `${e.year}年${e.title}`).join("；")}。`);
  }
  const topFigure = [...s.residents].sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0))[0];
  if (topFigure && (topFigure.fame ?? 0) > 26) {
    lines.push(`最负盛名的人物：${topFigure.name}${topFigure.title ? `（${topFigure.title}）` : ""}，${tribeById(s, topFigure.tribeId ?? -1)?.name ?? ""}。`);
  }
  s.reports.push({
    id: s.nextId++, year: s.year,
    title: initial ? `${s.year}年 · 世界观察报告（首期）` : `${s.year}年 · 文明观察报告`,
    body: lines.join("\n"), pop: total, tribes: tribes.length,
  });
  if (s.reports.length > 30) s.reports.splice(0, s.reports.length - 30);
}

// ---------- world season orchestration ----------
function tickWorldSeason(s: WorldState, r: Rng) {
  // new tribes (splits, god-created, wanderers) join the culture genealogy
  for (const tribe of aliveTribes(s)) {
    if (tribe.culture && !tribe.cultureId) {
      tribe.cultureId = registerCulture(s, tribe, null, [],
        `${tribe.name}在${tribe.cityName}一带形成的生活方式。`);
    }
    if (!tribe.cultureContact) tribe.cultureContact = {};
  }
  tickSettlements(s, r);
  if (s.season === 0) computeTerritory(s); // borders redrawn each spring
  updatePricesAndSpecialty(s);
  tickDiplomacy(s, r);
  dispatchCaravans(s, r);
  moveCaravans(s, r);
  tickConflicts(s, r);
  pruneArmyRolls(s);
  tickMaritimeSeason(s, r, empireCtx()); // ships sail real sea paths
  tickExpeditionsSeason(s, r, empireCtx());
  tickCulture(s, r);
  tickStateSeason(s, r); // cities, construction, succession, relief
  for (const tribe of aliveTribes(s)) {
    tribe.warExhaustion = clamp((tribe.warExhaustion ?? 0) - 0.7, 0, 100);
  }
  aggregateAll(s);
}

/** Historical power snapshot: territory owners run-length encoded once a
 *  decade, so the map can review past spheres of influence. Bounded at
 *  160 snapshots (1600 years); older ones retire to the archive. */
function recordPowerHistory(s: WorldState) {
  if (!Array.isArray(s.powerHistory)) s.powerHistory = [];
  const map = s.territoryMap ?? [];
  if (!map.length) return;
  if (s.powerHistory.some((h) => h.year === s.year)) return;
  const runs: string[] = [];
  let cur = map[0] ?? 0, count = 0;
  for (const v of map) {
    if (v === cur) count++;
    else { runs.push(`${cur}:${count}`); cur = v; count = 1; }
  }
  runs.push(`${cur}:${count}`);
  s.powerHistory.push({ year: s.year, rle: runs.join(",") });
  if (s.powerHistory.length > 160) {
    for (const old of s.powerHistory.splice(0, s.powerHistory.length - 160)) {
      pushArchive(s, "历史", `${old.year}年势力范围`,
        `${old.year}年的势力范围快照转入永久档案。`,
        { payload: old.rle });
    }
  }
  pushArchive(s, "历史", `${s.year}年世界概览`,
    `${s.year}年：总人口${totalPop(s)}，存活文明${s.civs.filter((c) => c.alive).length}个，国家${(s.states ?? []).filter((n) => n.alive).length}个，宗教${(s.religions ?? []).filter((x) => x.alive).length}种，语言${(s.languages ?? []).filter((l) => l.speakers > 0).length}种，作品${(s.works ?? []).filter((w) => w.status !== "lost").length}件，奇观${(s.wonders ?? []).filter((w) => w.phase === "done").length}座。`,
    {});
}

/** Nation-territory replay snapshot: territory owners mapped to nation
 *  ids, run-length encoded once a decade (bounded, overflow archived). */
function recordNationHistory(s: WorldState) {
  if (!Array.isArray(s.nationHistory)) s.nationHistory = [];
  const map = s.territoryMap ?? [];
  if (!map.length) return;
  if (s.nationHistory.some((h) => h.year === s.year)) return;
  const nationOfTribe = new Map<number, number>();
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    for (const tid of n.tribeIds) nationOfTribe.set(tid, n.id);
  }
  const runs: string[] = [];
  let cur = nationOfTribe.get(map[0] ?? 0) ?? 0, count = 0;
  for (const v of map) {
    const nv = nationOfTribe.get(v) ?? 0;
    if (nv === cur) count++;
    else { runs.push(`${cur}:${count}`); cur = nv; count = 1; }
  }
  runs.push(`${cur}:${count}`);
  s.nationHistory.push({ year: s.year, rle: runs.join(",") });
  if (s.nationHistory.length > 140) {
    for (const old of s.nationHistory.splice(0, s.nationHistory.length - 140)) {
      pushArchive(s, "历史", `${old.year}年国家疆域`,
        `${old.year}年的国家疆域快照转入永久档案。`, { payload: old.rle });
    }
  }
}

/** Snapshot the start of an offline/background catch-up so its report
 *  can accumulate across chunks. Events are captured by id (not year),
 *  so same-year events are never dropped and later chunks append
 *  instead of overwriting earlier ones. */
export function startBriefingReport(s: WorldState, label: string): BriefingReport {
  const st = ensureStats(s);
  return {
    id: `brief-${s.seasonCount}-${s.nextId}`,
    label,
    fromYear: s.year, fromSeason: s.season, fromSeasonCount: s.seasonCount,
    fromPop: totalPop(s),
    fromCivs: s.civs.filter((c) => c.alive).length,
    fromNations: (s.states ?? []).filter((n) => n.alive).length,
    fromBirths: st.births, fromDeaths: st.deaths,
    seasons: 0, eventIds: [], highlights: [], kinds: {}, totalEvents: 0,
  };
}

/** Append the events generated since `cursorEventId` to the report.
 *  Returns the new cursor (highest event id seen). */
export function appendBriefingEvents(
  s: WorldState, report: BriefingReport, cursorEventId: number,
): number {
  const seen = new Set(report.eventIds);
  let cursor = cursorEventId;
  for (const e of s.events) {
    if (e.id <= cursorEventId || seen.has(e.id)) continue;
    seen.add(e.id);
    report.eventIds.push(e.id);
    report.totalEvents++;
    report.kinds[e.kind] = (report.kinds[e.kind] ?? 0) + 1;
    report.highlights.push({
      id: e.id, year: e.year, season: e.season ?? 0, title: e.title,
    });
    if (e.id > cursor) cursor = e.id;
  }
  // bounded: keep the full count/kind tally, cap stored highlights
  if (report.highlights.length > 60) {
    report.highlights.splice(0, report.highlights.length - 60);
  }
  if (report.eventIds.length > 4000) {
    report.eventIds.splice(0, report.eventIds.length - 4000);
  }
  return cursor;
}

export function briefingFrom(
  s: WorldState, fromYear: number, label: string,
  report?: BriefingReport | null,
): string {
  const evs = report
    ? report.highlights
    : s.events.filter((e) => e.year >= fromYear)
      .map((e) => ({ id: e.id, year: e.year, season: e.season ?? 0, title: e.title }));
  const shown = evs.slice(-12);
  const highlights = shown
    .map((e) => `· ${e.year}年${seasonName(e.season)}季 ${e.title}`).join("\n");
  const alive = s.civs.filter((c) => c.alive);
  const leader = [...alive].sort((a, b) => b.pop - a.pop)[0];
  const tribes = (s.tribes ?? []).filter((t) => t.alive);
  const techsKnown = tribes.length ? Math.max(...tribes.map((t) => knownTechCount(t))) : 0;
  const govForms = [...new Set(tribes.map((t) => GOV_LABELS[t.gov ?? "election"]))].join("、");
  const topFigure = [...(s.residents ?? [])].sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0))[0];
  const alliances = (s.diplomacy ?? []).filter((d) => d.allied).length;
  const wars = (s.conflicts ?? []).filter((c) => c.phase === "war").length;
  const caravans = (s.caravans ?? []).length;
  const hazards = (s.hazards ?? []).map((h) => HAZARD_LABELS[h.kind]);
  const worldLine = tribes.length
    ? `部落间结盟${alliances}组${wars ? `、进行中的战争${wars}场` : ""}${caravans ? `、在途商队${caravans}支` : ""}${hazards.length ? `；当前灾害：${[...new Set(hazards)].join("、")}` : ""}。`
    : "";
  const society = tribes.length
    ? `各部落的治理形态：${govForms || "推举制"}${topFigure && (topFigure.fame ?? 0) > 30 ? `；最负盛名的是${topFigure.name}${topFigure.title ? `（${topFigure.title}）` : ""}` : ""}。`
    : "";
  const nations = (s.states ?? []).filter((n) => n.alive);
  const stateLine = nations.length
    ? `现存国家${nations.length}个：${nations.map((n) => `${n.name}（${POLITY_LABELS[n.polity]}）`).join("、")}。`
    : "尚无国家诞生，部落仍在积累建国的条件。";
  const empires = nations.filter((n) => n.isEmpire);
  const ships = (s.ships ?? []).filter((sh) => sh.phase !== "wrecked");
  const overseas = (s.overseas ?? []).filter((o) => o.alive);
  const knownBest = alive.length
    ? Math.max(...alive.map((c) => (c.knownCells ?? 0) / (W * H) * 100)) : 0;
  const hegemon = [...nations].sort((a, b) =>
    (b.powerScore ?? 0) - (a.powerScore ?? 0))[0];
  const empireLine = nations.length
    ? `${empires.length ? `帝国${empires.length}个（${empires.map((n) => n.name).join("、")}）` : "尚无帝国"}${hegemon && (hegemon.powerScore ?? 0) > 0 ? `，国力最强的是${hegemon.name}` : ""}${ships.length ? `，在役船只${ships.length}艘` : ""}${overseas.length ? `，海外聚落${overseas.length}处` : ""}${knownBest > 12 ? `，最博学的文明已认知世界${Math.round(knownBest)}%` : ""}。`
    : "";
  let changeLine = "";
  if (report) {
    const st = ensureStats(s);
    const popNow = totalPop(s);
    const delta = popNow - report.fromPop;
    const births = Math.round(st.births - report.fromBirths);
    const deaths = Math.round(st.deaths - report.fromDeaths);
    const kindText = Object.entries(report.kinds)
      .sort((a, b) => b[1] - a[1]).slice(0, 6)
      .map(([k, v]) => `${k}${v}件`).join("、");
    changeLine = `这段时间人口从${report.fromPop.toLocaleString()}变为${popNow.toLocaleString()}（${delta >= 0 ? "+" : ""}${delta.toLocaleString()}，出生约${births.toLocaleString()}、死亡约${deaths.toLocaleString()}），` +
      `文明${report.fromCivs}→${alive.length}个、国家${report.fromNations}→${nations.length}个，` +
      `共发生${report.totalEvents}件大事${kindText ? `（${kindText}）` : ""}，全部已进入永久历史档案。`;
  }
  const moreLine = report && report.totalEvents > shown.length
    ? `\n· …另有${report.totalEvents - shown.length}件大事，可在文明百科的历史档案中按年份查阅`
    : "";
  return `${label}：世界从${fromYear}年演化到${s.year}年${seasonName(s.season)}季，全球人口${totalPop(s).toLocaleString()}，存活文明${alive.length}个、部落${tribes.length}个，最先进的部落已掌握${techsKnown}/12项原始科技${leader ? `，最强盛的是${leader.name}（${ERAS[leader.eraIdx ?? 0]}，${Math.round(leader.pop).toLocaleString()}人）` : ""}。${changeLine}${stateLine}${empireLine}${society}${worldLine}\n${highlights || "· 这段时间风平浪静"}${moreLine}`;
}

// ---------- state formation / city / economy / law / era layer ----------
// Tribes that jointly sustain population, economic, territorial, governance
// and technology thresholds found states — never by calendar or one metric.
// Cities grow through planned, hauled and built construction paid from real
// stores; currency, tax, wages, laws and courts move real goods between
// residents, tribe stores, reserves and the treasury. Era judgement scores
// technology + productivity + population + economy + culture + institutions
// per civilization and can regress. Everything reads and writes the same
// residents / tribes / stores as the layers below.

export type PolityKind = "alliance" | "citystate" | "monarchy" | "aristocracy" | "republic";
export const POLITY_LABELS: Record<PolityKind, string> = {
  alliance: "部落联盟", citystate: "城邦", monarchy: "君主制",
  aristocracy: "贵族议会", republic: "共和制",
};
export const CITY_TIER_LABELS = ["聚落", "村庄", "城镇", "城市", "都城"] as const;

export interface AdvTechDef {
  id: string; name: string; domain: SkillKind; threshold: number;
  prereq: string[]; weight: number; desc: string;
}
export const ADV_TECH_DEFS: AdvTechDef[] = [
  { id: "bronze", name: "冶铜术", domain: "craft", threshold: 3500, prereq: ["pottery", "stoneTools"], weight: 9, desc: "铜锡合炼成青铜，工具、武器与礼器全面升级，金属货币成为可能。" },
  { id: "writing", name: "文字", domain: "social", threshold: 3300, prereq: ["language"], weight: 9, desc: "账目、律法与史诗被刻写下来，知识不再随人死去，官署与学校有了根基。" },
  { id: "wheel", name: "车轮与道路", domain: "build", threshold: 2700, prereq: ["woodTools", "domestication"], weight: 6, desc: "车轮与驮畜让商队走得更远、载得更多，道路把聚落连成网络。" },
  { id: "irrigation", name: "灌溉", domain: "farm", threshold: 3000, prereq: ["agriculture"], weight: 7, desc: "沟渠引水入田，收成不再完全看天，干旱的打击被削弱。" },
  { id: "masonry", name: "石造建筑", domain: "build", threshold: 3200, prereq: ["stoneTools", "hut"], weight: 7, desc: "石墙、石基与拱券让城墙、官署与神庙拔地而起。" },
  { id: "sailing", name: "航海术", domain: "explore", threshold: 2700, prereq: ["woodTools", "fishing"], weight: 6, desc: "帆船与星图打开海路，港口成为财富与消息的门户。" },
  { id: "medicine", name: "医学", domain: "social", threshold: 3000, prereq: ["pottery"], weight: 6, desc: "草药、接骨与隔离之法被系统记录，医馆能真正挽回生命。" },
  { id: "astronomy", name: "历法与天文", domain: "craft", threshold: 3900, prereq: ["agriculture", "language"], weight: 6, desc: "观星定历，播种与祭祀有了准确的日子，文化凝聚力提升。" },
  { id: "philosophy", name: "哲学与学派", domain: "social", threshold: 5400, prereq: ["writing"], weight: 7, desc: "学者们追问世界与人生的秩序，思想成为可传承的力量。" },
  { id: "iron", name: "冶铁术", domain: "craft", threshold: 6800, prereq: ["bronze"], weight: 11, desc: "铁器比青铜更硬更廉价，农具、兵器与工具迎来革命。" },
  { id: "coinage", name: "铸币术", domain: "craft", threshold: 3100, prereq: ["bronze"], weight: 6, desc: "统一形制的铸币让税收、工资与远距离贸易精确结算。" },
  { id: "lawcode", name: "成文法典", domain: "social", threshold: 4400, prereq: ["writing"], weight: 7, desc: "律法刻上石碑公之于众，司法从首领的裁量变成制度。" },
  // ---- medieval transition (no modern tech / industrial revolution) ----
  { id: "paper", name: "纸张制造", domain: "craft", threshold: 5200, prereq: ["writing"], weight: 7, desc: "植物纤维造纸取代昂贵兽皮，抄写与档案成本大降，识字率攀升。" },
  { id: "math", name: "数学", domain: "craft", threshold: 6000, prereq: ["writing", "astronomy"], weight: 7, desc: "算术与代数让账目、历法与工程计算精确化。" },
  { id: "geometry", name: "几何学", domain: "build", threshold: 6600, prereq: ["math", "masonry"], weight: 7, desc: "几何测量支撑大型建筑、土地丈量与奇观施工。" },
  { id: "printing", name: "印刷术", domain: "craft", threshold: 9200, prereq: ["paper"], weight: 9, desc: "雕版与活字让著作批量复制，知识与思想加速传播。" },
  { id: "mechEng", name: "机械工程", domain: "craft", threshold: 7600, prereq: ["wheel", "iron"], weight: 8, desc: "齿轮、杠杆与传动机构放大人力，作坊与工程提速。" },
  { id: "watermill", name: "水力机械", domain: "build", threshold: 6400, prereq: ["wheel", "irrigation"], weight: 7, desc: "水车磨坊与水力锻锤日夜不停，粮食加工与冶炼增产。" },
  { id: "windmill", name: "风力机械", domain: "build", threshold: 7000, prereq: ["wheel", "sailing"], weight: 6, desc: "风车在平原与海岸转动，弥补水力不足之地。" },
  { id: "metallurgy", name: "冶金改良", domain: "craft", threshold: 8200, prereq: ["iron"], weight: 8, desc: "高炉与淬火工艺让钢铁更廉价坚韧，工具武器升级。" },
  { id: "shipbuilding", name: "造船技术", domain: "build", threshold: 7200, prereq: ["sailing", "masonry"], weight: 7, desc: "龙骨与多桅帆船能远航载重，海贸规模扩大。" },
  { id: "cartography", name: "航海制图", domain: "explore", threshold: 6800, prereq: ["sailing", "astronomy"], weight: 7, desc: "海图与罗盘让远航可重复，商路与探索更安全。" },
  { id: "sanitation", name: "城市卫生", domain: "build", threshold: 6600, prereq: ["masonry", "medicine"], weight: 7, desc: "排水、净水与垃圾处理降低城市疾病与食物腐损。" },
  { id: "medicalTheory", name: "医学理论", domain: "social", threshold: 7800, prereq: ["medicine", "philosophy"], weight: 7, desc: "体液与病因理论系统化，医师培养与疗效提升。" },
  { id: "cropRotation", name: "农业轮作", domain: "farm", threshold: 6200, prereq: ["irrigation", "astronomy"], weight: 7, desc: "休耕与豆科轮作恢复地力，粮食产量显著提升。" },
  { id: "finance", name: "金融与信用", domain: "social", threshold: 8200, prereq: ["coinage", "math"], weight: 8, desc: "票据、借贷与合伙让资本跨越距离，财政与商贸扩张。" },
  { id: "archEng", name: "建筑工程", domain: "build", threshold: 8400, prereq: ["geometry", "masonry"], weight: 8, desc: "拱券、穹顶与施工组织让大型建筑与奇观成为可能。" },
  // ---- renaissance & age of sail (practice/research driven, no calendar) ----
  { id: "precisionMech", name: "精密机械", domain: "craft", threshold: 11800, prereq: ["mechEng", "metallurgy"], weight: 8, desc: "齿轮、发条与精密传动让钟表与仪器走进作坊，机械精度跃升。" },
  { id: "advPrinting", name: "高级印刷术", domain: "craft", threshold: 11200, prereq: ["printing", "paper"], weight: 9, desc: "活字与油墨改良让书籍廉价普及，思想传播的速度超过了马蹄。" },
  { id: "advMath", name: "高等数学", domain: "craft", threshold: 12400, prereq: ["math", "geometry"], weight: 8, desc: "代数、三角与无穷级数的雏形支撑航海、天文与工程计算。" },
  { id: "optics", name: "光学", domain: "craft", threshold: 10800, prereq: ["geometry", "astronomy"], weight: 7, desc: "透镜与折射规律被摸清，望远镜与显微镜的门被推开。" },
  { id: "compass", name: "指南针", domain: "explore", threshold: 8600, prereq: ["cartography", "metallurgy"], weight: 8, desc: "磁针在阴云与黑夜里也指向南方，远洋航行不再看天吃饭。" },
  { id: "oceanSail", name: "远洋帆船", domain: "build", threshold: 12600, prereq: ["shipbuilding", "compass"], weight: 9, desc: "多桅横帆与坚固船体能跨越深海，载货与载人规模再上台阶。" },
  { id: "navInstruments", name: "精密航海仪器", domain: "explore", threshold: 11800, prereq: ["compass", "advMath"], weight: 8, desc: "星盘、象限仪与测速绳让船长算得出纬度与航程。" },
  { id: "globalCartography", name: "全球制图", domain: "explore", threshold: 13200, prereq: ["cartography", "advMath"], weight: 9, desc: "投影法把球面摊成海图，整颗星球第一次能被画在一张纸上。" },
  { id: "advMetallurgy", name: "高级冶金", domain: "craft", threshold: 12000, prereq: ["metallurgy", "mechEng"], weight: 8, desc: "坩埚钢与水力锻锤让优质钢铁量产，工具、武器与船件全面升级。" },
  { id: "doubleEntry", name: "复式记账", domain: "social", threshold: 9800, prereq: ["finance", "math"], weight: 7, desc: "借贷双记让商行与国家的账目第一次真正算得清、查得明。" },
  { id: "bankingCredit", name: "银行与信用制度", domain: "social", threshold: 11600, prereq: ["finance", "doubleEntry"], weight: 8, desc: "汇票、信用证与存款让资本跨越海洋流动，国家也能举债度日。" },
  { id: "oceanGeography", name: "海洋地理学", domain: "explore", threshold: 11000, prereq: ["cartography", "astronomy"], weight: 7, desc: "洋流、季风与海底地形被系统记录，航线选择从运气变成学问。" },
  { id: "experimentalScience", name: "实验科学", domain: "craft", threshold: 13800, prereq: ["philosophy", "optics", "advMath"], weight: 9, desc: "假设—实验—验证成为共识，知识增长从积累变成加速。" },
  { id: "modernMedicine", name: "近代医学", domain: "social", threshold: 12200, prereq: ["medicalTheory", "optics"], weight: 8, desc: "解剖与显微观察推翻旧说，外科与公共卫生真正挽回生命。" },
  { id: "advArchEng", name: "高级建筑工程", domain: "build", threshold: 12400, prereq: ["archEng", "geometry"], weight: 8, desc: "结构计算与施工组织让穹顶、桥梁与港口工程突破旧极限。" },
];
export const MEDIEVAL_TECH_IDS = [
  "paper", "math", "geometry", "printing", "mechEng", "watermill",
  "windmill", "metallurgy", "shipbuilding", "cartography", "sanitation",
  "medicalTheory", "cropRotation", "finance", "archEng",
];
export const RENAISSANCE_TECH_IDS = [
  "precisionMech", "advPrinting", "advMath", "optics", "compass",
  "oceanSail", "navInstruments", "globalCartography", "advMetallurgy",
  "doubleEntry", "bankingCredit", "oceanGeography",
  "experimentalScience", "modernMedicine", "advArchEng",
];
export const advTechName = (id: string) =>
  ADV_TECH_DEFS.find((t) => t.id === id)?.name ?? techName(id);

const ACTION_ADV_TECH: Partial<Record<ActionKind, string[]>> = {
  craft: ["bronze", "iron", "coinage", "paper", "printing", "mechEng",
    "metallurgy", "shipbuilding", "precisionMech", "advPrinting",
    "optics", "advMetallurgy", "compass"],
  ore: ["bronze", "iron", "metallurgy", "advMetallurgy"],
  stone: ["masonry", "archEng", "advArchEng"],
  build: ["masonry", "wheel", "geometry", "watermill", "windmill",
    "sanitation", "archEng", "shipbuilding", "oceanSail", "advArchEng"],
  farm: ["irrigation", "astronomy", "cropRotation", "watermill", "windmill"],
  teach: ["writing", "philosophy", "lawcode", "paper", "math", "printing",
    "finance", "advMath", "doubleEntry", "advPrinting"],
  social: ["writing", "lawcode", "philosophy", "finance", "doubleEntry",
    "bankingCredit"],
  research: ["bronze", "iron", "writing", "astronomy", "philosophy",
    "medicine", "paper", "math", "geometry", "printing", "mechEng",
    "medicalTheory", "finance", "archEng", "cartography",
    "precisionMech", "advMath", "optics", "experimentalScience",
    "modernMedicine", "globalCartography", "oceanGeography",
    "navInstruments", "bankingCredit"],
  explore: ["sailing", "astronomy", "cartography", "shipbuilding",
    "compass", "oceanGeography", "globalCartography", "navInstruments"],
  care: ["medicine", "medicalTheory", "sanitation", "modernMedicine"],
  fish: ["sailing", "shipbuilding"],
  trade: ["coinage", "wheel", "sailing", "finance", "cartography",
    "shipbuilding", "doubleEntry", "bankingCredit", "compass"],
  wood: ["wheel", "sailing", "paper", "shipbuilding", "windmill",
    "oceanSail"],
  gather: ["medicine"], herd: ["wheel"],
  water: ["watermill", "sanitation"],
  serve: ["metallurgy", "advMetallurgy"],
  sail: ["sailing", "cartography", "compass", "oceanSail",
    "navInstruments", "oceanGeography", "globalCartography"],
};

export function hasAdv(tribe: Tribe, id: string, min = 22): boolean {
  return (tribe.advTechs?.[id]?.m ?? 0) >= min;
}
function advPrereqMet(tribe: Tribe, def: AdvTechDef): boolean {
  return def.prereq.every((pre) =>
    ADV_TECH_DEFS.some((d) => d.id === pre) ? hasAdv(tribe, pre, 18) : hasTech(tribe, pre, 18));
}
function advMasteryScore(tribe: Tribe): number {
  // each tech tier adds on top of the previous instead of diluting the
  // average, so extending the tree never regresses an era judgement
  const tierAvg = (ids: string[] | null) => {
    const defs = ADV_TECH_DEFS.filter((d) => ids
      ? ids.includes(d.id)
      : !MEDIEVAL_TECH_IDS.includes(d.id) &&
        !RENAISSANCE_TECH_IDS.includes(d.id));
    return defs.reduce((a, d) => a + (tribe.advTechs?.[d.id]?.m ?? 0), 0) /
      Math.max(defs.length, 1);
  };
  return clamp(
    tierAvg(null) * 0.72 + tierAvg(MEDIEVAL_TECH_IDS) * 0.4 +
    tierAvg(RENAISSANCE_TECH_IDS) * 0.34, 0, 100);
}
export function renaissanceTechCount(tribe: Tribe): number {
  return RENAISSANCE_TECH_IDS.filter((id) => hasAdv(tribe, id)).length;
}
export function medievalTechCount(tribe: Tribe): number {
  return MEDIEVAL_TECH_IDS.filter((id) => hasAdv(tribe, id)).length;
}

export type BuildingKind = "housing" | "granary" | "workshop" | "market" | "road"
  | "wall" | "school" | "hospital" | "port" | "admin" | "temple"
  | "academy" | "library" | "institute" | "observatory";
export const BUILDING_LABELS: Record<BuildingKind, string> = {
  housing: "住宅区", granary: "粮仓", workshop: "作坊", market: "市场",
  road: "道路", wall: "城墙", school: "学校", hospital: "医馆",
  port: "港口", admin: "官署", temple: "神庙",
  academy: "学院", library: "图书馆", institute: "研究院",
  observatory: "天文台",
};
interface BuildingDef {
  cost: Partial<Store>; labor: number; prereq: string[]; minTier: number;
  desc: string;
}
const BUILDING_DEFS: Record<BuildingKind, BuildingDef> = {
  housing: { cost: { wood: 42, stone: 10, hide: 4 }, labor: 171, prereq: ["hut"], minTier: 0, desc: "成排的坚固住宅，容纳更多家庭" },
  granary: { cost: { wood: 36, stone: 16 }, labor: 190, prereq: ["storage"], minTier: 1, desc: "国家储备与赈灾粮的归宿" },
  workshop: { cost: { wood: 30, stone: 22, ore: 5 }, labor: 209, prereq: ["stoneTools"], minTier: 1, desc: "工匠聚集，工具与器物产量提升" },
  market: { cost: { wood: 30, hide: 8 }, labor: 171, prereq: [], minTier: 1, desc: "固定市集，商队与价格在此汇聚" },
  road: { cost: { stone: 26, wood: 10 }, labor: 228, prereq: [], minTier: 1, desc: "驿道连接聚落，运输与商队加速" },
  wall: { cost: { stone: 95, wood: 22 }, labor: 494, prereq: ["stoneTools"], minTier: 2, desc: "城墙守护居民与仓库" },
  school: { cost: { wood: 46, hide: 6 }, labor: 247, prereq: ["language"], minTier: 1, desc: "孩童与学徒在此系统学习技艺" },
  hospital: { cost: { wood: 36, hide: 10 }, labor: 228, prereq: ["pottery"], minTier: 1, desc: "医者集中照料病人与产妇" },
  port: { cost: { wood: 62, stone: 20 }, labor: 342, prereq: ["fishing"], minTier: 1, desc: "码头与船坞，海路贸易的门户" },
  admin: { cost: { wood: 52, stone: 38 }, labor: 361, prereq: [], minTier: 2, desc: "官员办公、档案与税收的中枢" },
  temple: { cost: { stone: 62, wood: 26 }, labor: 399, prereq: ["fire"], minTier: 2, desc: "祭祀与庆典的中心，凝聚人心" },
  academy: { cost: { wood: 72, stone: 44, hide: 14 }, labor: 430, prereq: ["writing"], minTier: 2, desc: "高等学府，教师与学者在此授业研究" },
  library: { cost: { wood: 58, stone: 36, hide: 30 }, labor: 380, prereq: ["writing"], minTier: 2, desc: "收藏抄本与档案，知识得以跨代保存" },
  institute: { cost: { wood: 66, stone: 52, ore: 12 }, labor: 470, prereq: ["philosophy"], minTier: 3, desc: "研究院汇聚学者，系统研究与实验的场所" },
  observatory: { cost: { stone: 78, wood: 34, ore: 10 }, labor: 420, prereq: ["astronomy"], minTier: 2, desc: "天文台观测星辰，校准历法与航海" },
};

export interface UrbanProject {
  kind: BuildingKind; phase: "plan" | "transport" | "build";
  progress: number; needed: number;
  cost: Partial<Store>; paid: Partial<Store>;
  startedYear: number; stalled: boolean;
}
export interface UrbanState {
  tier: number; industry: string;
  buildings: Record<string, number>;
  project: UrbanProject | null;
  sanitation: number; infra: number; density: number;
}
function emptyUrban(): UrbanState {
  return { tier: 0, industry: "自给自足", buildings: {}, project: null, sanitation: 40, infra: 0, density: 0 };
}

export interface Official {
  role: string; residentId: number; name: string; since: number; competence: number;
}
export interface Law {
  id: number; domain: string; name: string; strictness: number;
  enactedYear: number; revisedYear: number; origin: string;
}
export interface RulerRecord {
  residentId: number; name: string; house: string;
  fromYear: number; toYear: number | null; how: string; note: string;
}
export interface Nation {
  id: number; name: string;
  flag: { color: string; symbol: string; pattern: string };
  civId: number; tribeIds: number[];
  capitalTribeId: number; capitalName: string;
  foundedYear: number; alive: boolean; diedYear: number | null;
  polity: PolityKind;
  rulerId: number | null; rulerName: string; rulerSince: number;
  dynasty: string; dynastySince: number; heirId: number | null;
  ideology: string; goal: string;
  officials: Official[];
  legitimacy: number; stability: number; satisfaction: number;
  taxRate: number; treasury: number; reserves: Store;
  currencyKind: "none" | "commodity" | "metal"; currencyName: string;
  coinSupply: number; priceLevel: number; inflation: number; wage: number;
  output: number; outputTrend: number; prevStoreValue: number;
  budget: { income: number; infra: number; military: number; relief: number; admin: number };
  laws: Law[]; court: { cases: number; resolved: number; backlog: number };
  strata: { noble: number; official: number; commoner: number };
  pop: number; landCells: number;
  vassalOf: number | null; federationId: number | null;
  crisisYears: number; declineYears: number;
  history: string[]; rulers: RulerRecord[]; foundingNote: string;
  // culture layer: official faith/language, ideology, education funding
  officialReligionId?: number | null; religiousPolicy?: string;
  officialLanguageId?: number | null;
  ideaShares?: Record<string, number>; ideaStance?: string; ideaRoute?: string;
  educationFund?: number; heritageDone?: boolean;
  // empire layer: political form, imperial status, lifecycle, power,
  // administrative/military cost, finance (debt, exchange, credit)
  form?: EmpireForm; isEmpire?: boolean; empireSince?: number | null;
  empireScore?: number; empireStreak?: number;
  lifecycle?: Lifecycle; powerScore?: number; peakPower?: number;
  influence?: number; powerTags?: string[];
  adminCost?: number; militarySpend?: number;
  debt?: number; exchangeRate?: number; creditRating?: number;
  tradeBalance?: number; successorOf?: number | null;
}
export interface StateRelation {
  a: number; b: number; score: number; trust: number; grievance: number;
  tradePact: boolean; borderPact: boolean; alliance: boolean;
  envoyYear: number; mem: string[];
}
export interface Federation {
  id: number; name: string; memberIds: number[]; foundedYear: number; alive: boolean;
}
export interface ChronicleEntry {
  id: number; year: number; kind: string; text: string;
}

function nationById(s: WorldState, id: number | null | undefined): Nation | undefined {
  if (id == null) return undefined;
  const n = entityIndex(s).nationById.get(id);
  return n?.alive ? n : undefined;
}
export function stateOfTribe(s: WorldState, tribe: Tribe): Nation | undefined {
  return nationById(s, tribe.stateId);
}
function addChronicle(s: WorldState, kind: string, text: string) {
  if (!Array.isArray(s.chronicle)) s.chronicle = [];
  s.chronicle.push({ id: s.nextId++, year: s.year, kind, text });
  if (s.chronicle.length > 240) s.chronicle.splice(0, s.chronicle.length - 240);
  // chronicle lines accompany archived events; no duplicate archive row
}
function nationHistory(n: Nation, text: string) {
  n.history.push(text);
  if (n.history.length > 26) n.history.splice(0, n.history.length - 26);
}
function stateRelBetween(s: WorldState, a: number, b: number): StateRelation {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  let rel = (s.stateRelations ?? []).find((d) => d.a === lo && d.b === hi);
  if (!rel) {
    // seed from the lived relations between member tribes
    const na = nationById(s, lo), nb = nationById(s, hi);
    let score = 0, trust = 16, grievance = 0, count = 0;
    if (na && nb) {
      for (const ta of na.tribeIds) for (const tb of nb.tribeIds) {
        const tr = (s.diplomacy ?? []).find((d) =>
          (d.a === Math.min(ta, tb) && d.b === Math.max(ta, tb)));
        if (tr) { score += tr.score; trust += tr.trust; grievance += tr.grievance; count++; }
      }
    }
    rel = {
      a: lo, b: hi,
      score: count ? Math.round(score / count) : 0,
      trust: count ? Math.round(trust / (count + 1)) : 16,
      grievance: count ? Math.round(grievance / count) : 0,
      tradePact: false, borderPact: false, alliance: false, envoyYear: 0, mem: [],
    };
    if (!Array.isArray(s.stateRelations)) s.stateRelations = [];
    s.stateRelations.push(rel);
  }
  return rel;
}
function statesAllied(s: WorldState, a: number | null, b: number | null): boolean {
  if (a == null || b == null || a === b) return false;
  const rel = (s.stateRelations ?? []).find((d) =>
    (d.a === Math.min(a, b) && d.b === Math.max(a, b)));
  if (rel?.alliance) return true;
  const na = nationById(s, a), nb = nationById(s, b);
  if (na && nb && na.federationId != null && na.federationId === nb.federationId) return true;
  if (na?.vassalOf === b || nb?.vassalOf === a) return true;
  return false;
}
function stateTradePact(s: WorldState, a: number | null, b: number | null): boolean {
  if (a == null || b == null) return false;
  if (a === b) return true; // internal trade of one state
  const rel = (s.stateRelations ?? []).find((d) =>
    (d.a === Math.min(a, b) && d.b === Math.max(a, b)));
  return !!rel?.tradePact;
}
function figureRoleType(p: Resident, wasRuler: boolean): string {
  if (wasRuler || p.job === "leader") return "君主";
  if (p.job === "official") return "政治家";
  if (p.job === "merchant") return "商人";
  if (p.job === "scholar" || (p.deeds ?? []).some((d) => d.includes("发明"))) return "科学家";
  if ((p.pers?.wise ?? 50) > 68 && p.job === "elder") return "哲学家";
  if (p.job === "healer" || p.job === "explorer") return "文化名人";
  return "历史人物";
}
function detachTribeFromState(s: WorldState, tribe: Tribe, _reason: string) {
  const nation = nationById(s, tribe.stateId);
  if (nation) {
    nation.tribeIds = nation.tribeIds.filter((id) => id !== tribe.id);
    if (nation.capitalTribeId === tribe.id) {
      const next = nation.tribeIds
        .map((id) => tribeById(s, id)).filter((t): t is Tribe => !!t && t.alive)
        .sort((a, b) => tribePopOf(tribeMembers(s, b.id)) - tribePopOf(tribeMembers(s, a.id)))[0];
      if (next) { nation.capitalTribeId = next.id; nation.capitalName = next.cityName; }
    }
  }
  tribe.stateId = null;
  tribe.indepPressure = 0;
}

/** Migrate an old save into the state layer in place: advanced techniques are
 *  seeded from the civilization's recorded knowledge, cities from the
 *  buildings that actually stand, era scores from current conditions. The
 *  world, its people and its history are preserved. */
function ensureStateLayer(s: WorldState, r?: Rng): boolean {
  if ((s.stateVersion ?? 0) >= 1 && Array.isArray(s.states) &&
      Array.isArray(s.chronicle)) return false; // new tribes are born migrated
  if (!Array.isArray(s.states)) s.states = [];
  if (!Array.isArray(s.stateRelations)) s.stateRelations = [];
  if (!Array.isArray(s.federations)) s.federations = [];
  if (!Array.isArray(s.chronicle)) s.chronicle = [];
  let changed = false;
  for (const civ of s.civs) {
    if (civ.eraIdx == null) { civ.eraIdx = 0; changed = true; }
    if (civ.eraScore == null) civ.eraScore = 0;
    if (!civ.eraParts) civ.eraParts = { tech: 0, prod: 0, pop: 0, econ: 0, culture: 0, inst: 0 };
  }
  for (const tribe of s.tribes ?? []) {
    if (!tribe.advTechs) { tribe.advTechs = {}; changed = true; }
    if (!tribe.urban) { tribe.urban = emptyUrban(); changed = true; }
    if (tribe.stateId === undefined) tribe.stateId = null;
    if (tribe.stateStreak == null) tribe.stateStreak = 0;
    if (tribe.indepPressure == null) tribe.indepPressure = 0;
    for (const st of tribe.settlements ?? []) {
      if (st.tier == null) st.tier = st.pop >= 240 ? 2 : st.pop >= 140 ? 1 : 0;
      if (!st.buildings) st.buildings = {};
    }
    // seed advanced knowledge from what the civilization already recorded
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (civ && tribe.alive) {
      const seed = (id: string, m: number) => {
        const def = ADV_TECH_DEFS.find((d) => d.id === id) as AdvTechDef;
        const slot = tribe.advTechs[id] ?? { m: 0, xp: 0 };
        if (slot.m < m) {
          slot.m = m;
          slot.xp = Math.max(slot.xp, Math.round(def.threshold * (m / 60)));
          tribe.advTechs[id] = slot;
          changed = true;
        }
      };
      if (civ.tech >= 30 || civ.inventions.includes("青铜冶炼")) seed("bronze", 52);
      if (civ.tech >= 62 || civ.inventions.includes("铁器锻造")) seed("iron", 46);
      if (civ.tech >= 26 || civ.inventions.includes("文字雏形")) seed("writing", 44);
      if (civ.tech >= 34 || civ.inventions.includes("车轮")) seed("wheel", 48);
      if (civ.tech >= 40) seed("irrigation", 42);
      if (civ.tech >= 48) seed("masonry", 44);
      if (civ.tech >= 44 || civ.inventions.includes("帆船")) seed("sailing", 42);
      if (civ.tech >= 56) seed("medicine", 40);
      if (civ.tech >= 52 || civ.inventions.includes("历法")) seed("astronomy", 44);
      if (civ.tech >= 96) seed("philosophy", 40);
      if (civ.tech >= 70) seed("coinage", 42);
      if (civ.tech >= 84) seed("lawcode", 40);
    }
    // cities from standing buildings
    if (tribe.alive && !Object.keys(tribe.urban.buildings).length) {
      const pop = tribePopOf(tribeMembers(s, tribe.id));
      if (pop >= 170) {
        tribe.urban.buildings.housing = Math.max(1, Math.floor(pop / 130));
        if (tribe.fair || (tribe.market ?? 0) > 34) tribe.urban.buildings.market = 1;
        if (tribe.buildings.storage >= 2) tribe.urban.buildings.granary = 1;
        if (tribe.tools > 52) tribe.urban.buildings.workshop = 1;
        changed = true;
      }
    }
  }
  for (const f of s.figures ?? []) {
    if (f.evaluation == null) f.evaluation = clamp(38 + f.fame * 0.55, 5, 97);
    if (!f.roleType) f.roleType = "历史人物";
    if (!f.evalNote) f.evalNote = "同时代人的评价";
  }
  if ((s.stateVersion ?? 0) < 1) {
    // chronicle opens with the major recorded past, not invented history
    const major = (s.events ?? []).filter((e) =>
      ["创世", "时代", "灭亡", "发现", "革命", "冲突"].includes(e.kind)).slice(-36);
    for (const e of major) {
      s.chronicle.push({ id: s.nextId++, year: e.year, kind: e.kind, text: e.title });
    }
    const rng = r ?? new Rng(s.rng);
    judgeEras(s, rng, true);
    for (const tribe of aliveTribes(s)) updateUrban(s, tribe);
    s.stateVersion = 1;
    if (!r) s.rng = rng.s;
    return true;
  }
  return changed;
}

// ---- advanced technology discovery / mastery / loss ----
function checkAdvTechDiscovery(s: WorldState, tribe: Tribe, members: Resident[]) {
  if (!tribe.advTechs) tribe.advTechs = {};
  for (const def of ADV_TECH_DEFS) {
    let slot = tribe.advTechs[def.id];
    if (!slot) { slot = { m: 0, xp: 0 }; tribe.advTechs[def.id] = slot; }
    if (slot.m >= 22 || slot.xp < def.threshold) continue;
    if (!advPrereqMet(tribe, def)) continue;
    // physical possibility here, as with primitive techs
    if (def.id === "bronze" && tribe.store.ore < 1 &&
        !nearestNodes(s, tribe, "ore", 15).length) continue;
    if (def.id === "sailing" && !nearestNodes(s, tribe, "fish", 9).length) continue;
    if (def.id === "irrigation" && tribe.buildings.farms === 0) continue;
    if (def.id === "coinage" && tribe.store.ore < 2) continue;
    if (def.id === "compass" && tribe.store.ore < 1 &&
        !nearestNodes(s, tribe, "ore", 15).length) continue;
    if ((def.id === "oceanSail" || def.id === "oceanGeography") &&
        !isCoastalCell(s.biomes, tribe.x, tribe.y)) continue;
    if (def.id === "bankingCredit" && tribe.stateId == null &&
        (tribe.market ?? 0) < 40) continue;
    const discoverer = [...members.filter((p) => p.age >= 14)].sort((a, b) =>
      (b.skills[def.domain] + (b.pers?.curious ?? 50) * 0.34 + (b.pers?.wise ?? 50) * 0.24) -
      (a.skills[def.domain] + (a.pers?.curious ?? 50) * 0.34 + (a.pers?.wise ?? 50) * 0.24))[0];
    slot.m = 26;
    if (discoverer) {
      if (!discoverer.techs.includes(def.id)) discoverer.techs.push(def.id);
      residentLog(discoverer, `${s.year}年，在反复实践中摸索出了「${def.name}」。`);
      discoverer.fame = clamp((discoverer.fame ?? 0) + 16 * (1 - (discoverer.fame ?? 0) / 135), 0, 100);
      addDeed(discoverer, `${s.year}年发明${def.name}`);
      addMem(discoverer, `${s.year}年摸索出${def.name}，匠人与学者开始向我请教`);
      const inventions = (discoverer.deeds ?? []).filter((d) => d.includes("发明")).length;
      if (inventions >= 2 && !discoverer.title) discoverer.title = "发明家";
      if (def.id === "philosophy" && !discoverer.title) discoverer.title = "思想家";
    }
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (civ && !civ.inventions.includes(def.name)) civ.inventions.push(def.name);
    addEvent(s, "科技", `${tribe.name}掌握了${def.name}`,
      `${discoverer ? `${discoverer.name}（${SKILL_LABELS[def.domain]}${discoverer.skills[def.domain].toFixed(0)}）` : "族中的匠人"}` +
      `在长期实践中积累经验，终于掌握${def.name}。${def.desc}`,
      tribe.civId);
    if (["bronze", "iron", "writing"].includes(def.id)) {
      addChronicle(s, "科技", `${tribe.name}掌握${def.name}`);
    }
    tribe.morale = clamp(tribe.morale + 5, 0, 100);
  }
  // mastery follows living knowers; writing preserves what people forget
  const adults = members.filter((p) => p.age >= 13);
  for (const def of ADV_TECH_DEFS) {
    const slot = tribe.advTechs[def.id];
    if (!slot || slot.m < 22) continue;
    const knowers = adults.filter((p) => p.techs.includes(def.id)).length;
    const target = adults.length ? clamp(30 + (knowers / adults.length) * 70, 30, 100) : slot.m;
    slot.m = r1(slot.m + (target - slot.m) * 0.4);
    if (knowers === 0) {
      slot.m = r1(slot.m - (hasAdv(tribe, "writing") ? 1.6 : 6.5));
      if (slot.m < 12) {
        slot.m = 0; slot.xp = def.threshold * 0.35;
        addEvent(s, "科技", `${tribe.name}失传了${def.name}`,
          `最后掌握${def.name}的匠人离世，${hasAdv(tribe, "writing") ? "残存的记录也无人能解" : "又没有文字记录"}，技艺就此中断，只能在劳动中重新摸索。`,
          tribe.civId);
        addChronicle(s, "科技", `${tribe.name}失传${def.name}，文明出现倒退`);
      }
    }
  }
}

// ---- cities: tiers, industry, sanitation, planned construction ----
function coastalTribe(s: WorldState, tribe: Tribe): boolean {
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const x = ((Math.round(tribe.x) + dx) % W + W) % W;
    const y = Math.round(tribe.y) + dy;
    if (y < 0 || y >= H) continue;
    const b = biomeAt(s, x, y);
    if (b === "sea" || b === "beach") return true;
  }
  return false;
}
function updateUrban(s: WorldState, tribe: Tribe) {
  if (!tribe.urban) tribe.urban = emptyUrban();
  const u = tribe.urban;
  const pop = tribePopOf(tribeMembers(s, tribe.id));
  const buildingTotal = Object.values(u.buildings).reduce((a, b) => a + b, 0);
  const nation = stateOfTribe(s, tribe);
  const isCapital = nation?.capitalTribeId === tribe.id;
  let tier = 0;
  if (pop >= 150 && tribe.buildings.huts >= 14) tier = 1;
  if (pop >= 255 && (u.buildings.market || u.buildings.workshop || tribe.fair)) tier = 2;
  if (pop >= 365 && u.buildings.admin && (u.buildings.market ?? 0) >= 1) tier = 3;
  if (isCapital && pop >= 295 && (u.buildings.admin ?? 0) >= 1) tier = 4;
  // decline is real: a shrunken city loses its rank (with hysteresis)
  if (pop < 105) tier = Math.min(tier, 0);
  else if (pop < 185) tier = Math.min(tier, 1);
  else if (pop < 270 && !isCapital) tier = Math.min(tier, 2);
  if (tier !== u.tier) {
    const grew = tier > u.tier;
    u.tier = tier;
    if (pop > 60 && s.year > 2) {
      addEvent(s, "城市", `${tribe.cityName}${grew ? "升为" : "降为"}${CITY_TIER_LABELS[tier]}`,
        grew
          ? `${tribe.cityName}人口约${Math.round(pop)}，${buildingTotal}座公共建筑矗立其间，${tribe.name}的聚落正式成为${CITY_TIER_LABELS[tier]}。`
          : `${tribe.cityName}人口萎缩至约${Math.round(pop)}，街道冷清，它退回了${CITY_TIER_LABELS[tier]}的规模。`,
        tribe.civId);
      if (tier >= 3) addChronicle(s, "城市", `${tribe.cityName}成为${CITY_TIER_LABELS[tier]}`);
    }
  }
  // industry from geography, specialty and what actually stands here
  u.industry =
    (u.buildings.port ?? 0) > 0 && (tribe.market ?? 0) > 42 ? "港口商业"
    : (u.buildings.school ?? 0) + (u.buildings.temple ?? 0) >= 2 ? "文化中心"
    : (u.buildings.workshop ?? 0) >= 2 || tribe.specialty?.includes("矿石") ? "工业"
    : (u.buildings.market ?? 0) >= 2 || (tribe.market ?? 0) > 58 ? "商业"
    : tribe.buildings.farms >= 6 || tribe.specialty?.includes("谷物") ? "农业"
    : tribe.buildings.pens >= 3 ? "牧业"
    : tribe.specialty?.includes("渔") ? "渔业" : "自给自足";
  const housingCap = Math.max(housingCapacity(tribe), 1);
  u.density = r1(pop / housingCap * 100) / 100;
  u.sanitation = clamp(
    34 + clamp(tribe.store.water / Math.max(pop, 1), 0, 1.6) * 13 +
    (u.buildings.hospital ?? 0) * 13 + (hasTech(tribe, "pottery") ? 7 : 0) +
    (hasAdv(tribe, "medicine") ? 9 : 0) +
    clamp(housingCap / Math.max(pop, 1), 0, 1.2) * 12 -
    Math.max(0, u.density - 1) * 26, 3, 97);
  u.infra = clamp((u.buildings.road ?? 0) * 17 + (u.buildings.admin ?? 0) * 15 +
    (u.buildings.granary ?? 0) * 10 + (u.buildings.market ?? 0) * 10 +
    (u.buildings.port ?? 0) * 13 + (u.buildings.wall ?? 0) * 6, 0, 100);
  // settlements share the same ladder
  for (const st of tribe.settlements ?? []) {
    if (!st.buildings) st.buildings = {};
    let stTier = st.pop >= 300 && (st.buildings.market || st.buildings.admin) ? 3
      : st.pop >= 230 ? 2 : st.pop >= 135 ? 1 : 0;
    if (st.pop < 95) stTier = Math.min(stTier, 0);
    st.tier = stTier;
  }
}

function buildingCap(tribe: Tribe, kind: BuildingKind, pop: number): number {
  const tier = tribe.urban?.tier ?? 0;
  switch (kind) {
    case "housing": return Math.ceil(pop / 115) + 1;
    case "road": return 1 + tier;
    case "market": case "workshop": case "granary": return 1 + Math.floor(tier / 3) + (pop > 470 ? 1 : 0);
    case "school": case "hospital": return 1 + (tier >= 3 ? 1 : 0);
    case "academy": case "library": return 1 + (tier >= 4 ? 1 : 0);
    default: return 1;
  }
}
function chooseUrbanProject(s: WorldState, tribe: Tribe, pop: number): BuildingKind | null {
  const u = tribe.urban;
  const nation = stateOfTribe(s, tribe);
  const isCapital = nation?.capitalTribeId === tribe.id;
  const sick = tribeMembers(s, tribe.id).filter((p) => p.sick > 0).length;
  const needs: [BuildingKind, number][] = [
    ["housing", housingCapacity(tribe) < pop * 1.02 ? 90 : 12],
    ["granary", tribe.store.food > pop * 2.4 || nation ? 52 : 18],
    ["market", (tribe.market ?? 0) > 26 || tribe.fair ? 58 + (tribe.market ?? 0) * 0.3 : 14],
    ["workshop", tribe.tools < 66 || hasAdv(tribe, "bronze") ? 54 : 20],
    ["school", knownTechCount(tribe) >= 8 ? 46 + advMasteryScore(tribe) * 0.4 : 8],
    ["hospital", sick > 4 || pop > 300 ? 50 : 16],
    ["road", (tribe.settlements?.length ?? 0) > 0 || nation ? 48 : 12],
    ["wall", (tribe.warExhaustion ?? 0) > 14 || isCapital ? 56 : 10],
    ["admin", nation ? (isCapital ? 92 : 62) : 6],
    ["temple", (tribe.culture?.cohesion ?? 50) > 52 && pop > 290 ? 40 : 8],
    ["port", coastalTribe(s, tribe) && (tribe.market ?? 0) > 24 ? 60 : 0],
    ["academy", (tribe.edu?.academia ?? 0) > 24 || (u.buildings.school ?? 0) > 0 && pop > 420 ? 54 + (tribe.edu?.academia ?? 0) * 0.3 : 10],
    ["library", (tribe.edu?.literacy ?? 0) > 18 ? 50 + (tribe.edu?.literacy ?? 0) * 0.32 : 8],
    ["institute", (tribe.edu?.academia ?? 0) > 38 && nation ? 56 + (tribe.edu?.academia ?? 0) * 0.3 : 6],
    ["observatory", hasAdv(tribe, "astronomy") && (tribe.edu?.academia ?? 0) > 20 ? 52 : 6],
  ];
  let best: BuildingKind | null = null, bestScore = 41;
  for (const [kind, score] of needs) {
    const def = BUILDING_DEFS[kind];
    if ((u.buildings[kind] ?? 0) >= buildingCap(tribe, kind, pop)) continue;
    if (u.tier < def.minTier && !(kind === "admin" && isCapital) &&
        !(kind === "housing")) continue;
    if (!def.prereq.every((pre) =>
      ADV_TECH_DEFS.some((d) => d.id === pre) ? hasAdv(tribe, pre, 16) : hasTech(tribe, pre, 16))) continue;
    if (kind === "admin" && !nation && !hasAdv(tribe, "writing")) continue;
    if (kind === "wall" && !hasAdv(tribe, "masonry") && tribe.store.stone < 130) continue;
    if (score > bestScore) { bestScore = score; best = kind; }
  }
  return best;
}

/** Construction is a real pipeline: planning, hauling materials out of the
 *  store (carriers limited by roads/ports/builders), then building with
 *  builder labour. Shortages stall the site; nothing appears for free. */
function tickUrbanSeason(s: WorldState, r: Rng, tribe: Tribe) {
  updateUrban(s, tribe);
  const u = tribe.urban;
  const pop = tribePopOf(tribeMembers(s, tribe.id));
  if (pop < 120 && !stateOfTribe(s, tribe)) return;
  if (!u.project) {
    if (s.seasonCount % 2 !== 0) return; // councils meet every other season
    const kind = chooseUrbanProject(s, tribe, pop);
    if (!kind) return;
    const def = BUILDING_DEFS[kind];
    u.project = {
      kind, phase: "plan", progress: 0, needed: def.labor,
      cost: { ...def.cost }, paid: {}, startedYear: s.year, stalled: false,
    };
    const nation = stateOfTribe(s, tribe);
    addEvent(s, "建设", `${tribe.cityName}规划兴建${BUILDING_LABELS[kind]}`,
      `${nation ? `${nation.name}的工务官` : `${tribe.name}的长者`}勘定地基：${BUILDING_DEFS[kind].desc}。` +
      `需运入${Object.entries(def.cost).map(([k, v]) => `${v}份${RESOURCE_LABELS[k as ResourceKind]}`).join("、")}，材料齐备后才动工。`,
      tribe.civId);
    return;
  }
  const proj = u.project;
  const builders = tribe.labor.build ?? 0;
  if (proj.phase === "plan") { proj.phase = "transport"; return; }
  if (proj.phase === "transport") {
    const nation = stateOfTribe(s, tribe);
    let capacity = 16 + (u.buildings.road ?? 0) * 9 + (u.buildings.port ?? 0) * 11 +
      builders * 1.5 + (hasAdv(tribe, "wheel") ? 12 : 0);
    // the treasury hires carriers: currency becomes wages, wages become hauling
    if (nation && nation.treasury > 30 && nation.currencyKind !== "none") {
      const hire = Math.min(nation.treasury * 0.04, 26);
      nation.treasury -= hire;
      capacity += hire * 0.7;
      const carriers = tribeMembers(s, tribe.id)
        .filter((p) => p.age >= 16 && p.age < 55).slice(0, 8);
      for (const c of carriers) c.goods = r1((c.goods ?? 0) + hire / Math.max(carriers.length, 1));
    }
    let remaining = 0;
    for (const [k, v] of Object.entries(proj.cost)) {
      const kind = k as ResourceKind;
      const owed = (v as number) - (proj.paid[kind] ?? 0);
      if (owed <= 0) continue;
      const move = Math.min(owed, tribe.store[kind], capacity);
      tribe.store[kind] -= move;
      proj.paid[kind] = (proj.paid[kind] ?? 0) + move;
      capacity -= move;
      remaining += owed - move;
    }
    const wasStalled = proj.stalled;
    proj.stalled = remaining > 0.5 && capacity <= 0.5;
    if (proj.stalled && !wasStalled && r.chance(0.5)) {
      addEvent(s, "建设", `${tribe.cityName}的${BUILDING_LABELS[proj.kind]}工地停工待料`,
        `仓库里凑不齐材料，${BUILDING_LABELS[proj.kind]}的地基上堆着半截木石。族人被派去加紧采集与采石。`,
        tribe.civId);
    }
    if (remaining <= 0.5) {
      proj.phase = "build";
      addEvent(s, "建设", `${tribe.cityName}的${BUILDING_LABELS[proj.kind]}材料齐备`,
        `木石粮草已运抵工地，建筑师带着工匠正式动工。`, tribe.civId);
    }
    return;
  }
  // build phase: builder labour, administration and tools decide the pace
  const pace = Math.max(1.0, builders * 1.45) *
    (1 + (u.buildings.admin ?? 0) * 0.12 + tribe.tools / 320 +
      (hasAdv(tribe, "archEng") ? 0.3 : 0) +
      (hasAdv(tribe, "geometry") ? 0.16 : 0) +
      (hasAdv(tribe, "mechEng") ? 0.14 : 0)) *
    (tribe.envFx?.hazard ? 0.55 : 1);
  proj.progress += pace;
  if (proj.progress >= proj.needed) {
    u.buildings[proj.kind] = (u.buildings[proj.kind] ?? 0) + 1;
    const nation = stateOfTribe(s, tribe);
    addEvent(s, "建设", `${tribe.cityName}建成${BUILDING_LABELS[proj.kind]}`,
      `历经规划、运输与施工，${BUILDING_LABELS[proj.kind]}在${tribe.cityName}落成（共${u.buildings[proj.kind]}座）。${BUILDING_DEFS[proj.kind].desc}。` +
      `${nation ? `这是${nation.name}财政与劳力共同支撑的工程。` : ""}`,
      tribe.civId);
    if (proj.kind === "admin" || proj.kind === "wall" || proj.kind === "temple") {
      addChronicle(s, "城市", `${tribe.cityName}建成${BUILDING_LABELS[proj.kind]}`);
    }
    if (proj.kind === "market") tribe.market = clamp((tribe.market ?? 0) + 9, 0, 100);
    if (proj.kind === "school") tribe.culture && (tribe.culture.cohesion =
      clamp(tribe.culture.cohesion + 2, 5, 100));
    u.project = null;
    updateUrban(s, tribe);
  }
}

// ---- state founding readiness: five dimensions, sustained ----
export interface Readiness {
  pop: number; econ: number; land: number; gov: number; tech: number;
  total: number; popCount: number; qualifies: boolean;
}
export function readinessOf(s: WorldState, tribes: Tribe[]): Readiness {
  const pops = tribes.map((t) => tribePopOf(tribeMembers(s, t.id)));
  const popCount = pops.reduce((a, b) => a + b, 0);
  const pop = clamp(26 + Math.log10(Math.max(popCount, 10) / 110) * 54, 0, 100);
  const storeValue = tribes.reduce((a, t) =>
    a + STORE_KINDS.reduce((x, k) => x + t.store[k] * BASE_PRICE[k], 0), 0);
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / Math.max(tribes.length, 1);
  const tradeTrips = (s.routes ?? []).filter((rt) =>
    tribes.some((t) => t.id === rt.a || t.id === rt.b))
    .reduce((a, rt) => a + rt.trips, 0);
  const econ = clamp(storeValue / Math.max(popCount, 1) / 19 * 58 +
    marketAvg * 0.3 + Math.min(12, tradeTrips * 0.7), 0, 100);
  const landCells = tribes.reduce((a, t) => a + (t.landCells ?? 0), 0);
  const land = clamp(landCells / 4.1, 0, 100);
  const govBonus = Math.max(...tribes.map((t) =>
    t.gov === "hereditary" ? 13 : t.gov === "council" ? 11 : t.gov === "chiefdom" ? 9 : 5));
  const gov = clamp(
    tribes.reduce((a, t) => a + (t.legitimacy ?? 50), 0) / Math.max(tribes.length, 1) * 0.55 +
    (100 - tribes.reduce((a, t) => a + (t.unrest ?? 25), 0) / Math.max(tribes.length, 1)) * 0.3 +
    govBonus + Math.max(0, ...tribes.map((t) => (t.urban?.buildings.admin ?? 0) * 6)), 0, 100);
  const primMast = Math.max(0, ...tribes.map((t) =>
    TECH_DEFS.reduce((a, d) => a + (t.techs[d.id]?.m ?? 0), 0) / TECH_DEFS.length));
  const tech = clamp(primMast * 0.62 + Math.max(0, ...tribes.map(advMasteryScore)) * 0.55, 0, 100);
  const total = pop * 0.24 + econ * 0.2 + land * 0.16 + gov * 0.18 + tech * 0.22;
  const qualifies = popCount >= 300 && total >= 59 &&
    pop >= 40 && econ >= 40 && land >= 36 && gov >= 42 && tech >= 44;
  return { pop, econ, land, gov, tech, total, popCount, qualifies };
}

// ---- founding, officials, succession ----
const OFFICIAL_ROLES: { role: string; skill: SkillKind; pers: PersKey }[] = [
  { role: "财政官", skill: "social", pers: "greedy" },
  { role: "军事官", skill: "hunt", pers: "brave" },
  { role: "司法官", skill: "social", pers: "wise" },
  { role: "工务官", skill: "build", pers: "diligent" },
  { role: "外交官", skill: "social", pers: "curious" },
  { role: "学官", skill: "craft", pers: "wise" },
];
function stateMembers(s: WorldState, n: Nation): Resident[] {
  return s.residents.filter((p) => p.tribeId != null && n.tribeIds.includes(p.tribeId));
}
function appointOfficials(s: WorldState, r: Rng, n: Nation, announce: boolean) {
  const members = stateMembers(s, n).filter((p) =>
    p.age >= 20 && p.age <= 68 && p.sick === 0 && p.id !== n.rulerId);
  const taken = new Set(n.officials.map((o) => o.residentId));
  for (const spec of OFFICIAL_ROLES) {
    const current = n.officials.find((o) => o.role === spec.role);
    const holder = current ? s.residents.find((p) => p.id === current.residentId) : undefined;
    if (holder && holder.age <= 74 && holder.tribeId != null &&
        n.tribeIds.includes(holder.tribeId)) continue;
    if (current) {
      n.officials = n.officials.filter((o) => o !== current);
      taken.delete(current.residentId);
    }
    const candidates = members.filter((p) => !taken.has(p.id));
    if (!candidates.length) continue;
    const pick = [...candidates].sort((a, b) =>
      (b.skills[spec.skill] + (b.pers?.[spec.pers] ?? 50) * 0.42 + (b.fame ?? 0) * 0.5 +
        (b.rank ?? 50) * 0.16 + r.range(0, 6)) -
      (a.skills[spec.skill] + (a.pers?.[spec.pers] ?? 50) * 0.42 + (a.fame ?? 0) * 0.5 +
        (a.rank ?? 50) * 0.16 + r.range(0, 6)))[0] as Resident;
    const competence = clamp(pick.skills[spec.skill] * 0.62 +
      (pick.pers?.wise ?? 50) * 0.24 + (pick.jobXp ?? 0) * 0.14, 5, 98);
    n.officials.push({
      role: spec.role, residentId: pick.id, name: pick.name,
      since: s.year, competence: Math.round(competence),
    });
    taken.add(pick.id);
    if (pick.job !== "leader") pick.job = "official";
    pick.fame = clamp((pick.fame ?? 0) + 5, 0, 100);
    addMem(pick, `${s.year}年被任命为${n.name}${spec.role}`);
    if (announce && r.chance(0.4)) {
      addEvent(s, "国家", `${pick.name}出任${n.name}${spec.role}`,
        `${n.rulerName}任命${pick.house}${pick.name}（${pick.age.toFixed(0)}岁）为${spec.role}，其能力将真实影响${spec.role === "财政官" ? "税收效率" : spec.role === "司法官" ? "司法公正" : spec.role === "工务官" ? "工程进度" : spec.role === "外交官" ? "外交成败" : spec.role === "军事官" ? "军力与治安" : "教育与知识传承"}。`,
        n.civId);
    }
  }
}
function officialCompetence(n: Nation, role: string): number {
  return n.officials.find((o) => o.role === role)?.competence ?? 38;
}
function rulerIdeology(p: Resident): { ideology: string; goal: string } {
  const pers = p.pers ?? ({} as Record<PersKey, number>);
  if ((pers.ambitious ?? 50) > 66 && (pers.brave ?? 50) > 58)
    return { ideology: "开疆拓土", goal: "让旗帜插上更远的土地" };
  if ((pers.greedy ?? 50) > 64)
    return { ideology: "富国强商", goal: "让国库与市集一同充盈" };
  if ((pers.wise ?? 50) > 66)
    return { ideology: "崇文重教", goal: "让知识与律法治理国家" };
  if ((pers.loyal ?? 50) > 66)
    return { ideology: "守成安民", goal: "让百姓安居、边境无事" };
  return { ideology: "务实治国", goal: "在稳定中求发展" };
}
function setRuler(s: WorldState, r: Rng, n: Nation, ruler: Resident, how: string) {
  const prev = n.rulers[n.rulers.length - 1];
  if (prev && prev.toYear == null) prev.toYear = s.year;
  const newDynasty = n.dynasty !== "" && ruler.house !== n.dynasty &&
    (n.polity === "monarchy" || n.polity === "aristocracy");
  n.rulerId = ruler.id;
  n.rulerName = ruler.name;
  n.rulerSince = s.year;
  if (newDynasty) {
    addEvent(s, "王朝", `${n.name}王朝更替：${ruler.house}取代${n.dynasty}`,
      `${n.dynasty}的统治终结，${ruler.house}${ruler.name}经${how}登上权力之巅，${n.name}进入${ruler.house}时代。旧臣与新贵都在重新站队。`,
      n.civId);
    addChronicle(s, "王朝", `${n.name}王朝更替，${ruler.house}取代${n.dynasty}`);
    nationHistory(n, `${s.year}年王朝更替：${n.dynasty}→${ruler.house}`);
    n.dynasty = ruler.house;
    n.dynastySince = s.year;
    n.legitimacy = clamp(n.legitimacy - 9, 0, 100);
  } else if (!n.dynasty) {
    n.dynasty = ruler.house;
    n.dynastySince = s.year;
  }
  const { ideology, goal } = rulerIdeology(ruler);
  n.ideology = ideology;
  n.goal = goal;
  n.rulers.push({
    residentId: ruler.id, name: ruler.name, house: ruler.house,
    fromYear: s.year, toYear: null, how,
    note: `${ideology}，志在${goal}`,
  });
  if (n.rulers.length > 40) n.rulers.splice(0, n.rulers.length - 40);
  ruler.job = "leader";
  ruler.fame = clamp((ruler.fame ?? 0) + 12, 0, 100);
  if (!ruler.title) {
    ruler.title = n.polity === "monarchy" ? `${n.name}君主`
      : n.polity === "republic" ? `${n.name}执政官` : `${n.name}领袖`;
  }
  addDeed(ruler, `${s.year}年经${how}成为${n.name}统治者`);
  addMem(ruler, `${s.year}年成为${n.name}统治者，决意${goal}`);
  residentLog(ruler, `${s.year}年，经${how}成为${n.name}统治者。`);
  // heir for hereditary polities: eldest capable child of the ruler
  const children = stateMembers(s, n).filter((p) =>
    p.parentIds.includes(ruler.id) && p.age >= 14)
    .sort((a, b) => (b.fame ?? 0) + (b.pers?.ambitious ?? 50) * 0.4 + b.age -
      ((a.fame ?? 0) + (a.pers?.ambitious ?? 50) * 0.4 + a.age));
  n.heirId = children[0]?.id ?? null;
  appointOfficials(s, r, n, false);
}
function succession(s: WorldState, r: Rng, n: Nation) {
  const members = stateMembers(s, n).filter((p) =>
    p.age >= 17 && p.age <= 74 && p.sick === 0);
  if (!members.length) return;
  const capital = tribeById(s, n.capitalTribeId);
  let ruler: Resident | undefined;
  let how = "";
  if (n.polity === "monarchy" && n.heirId != null && n.legitimacy > 26) {
    ruler = members.find((p) => p.id === n.heirId);
    if (ruler) how = "世袭继承";
  }
  if (!ruler && (n.polity === "republic" || n.polity === "aristocracy")) {
    const pool = members.filter((p) =>
      n.officials.some((o) => o.residentId === p.id) ||
      (capital && p.id === capital.leaderId) || (p.rank ?? 50) > 78 ||
      (p.fame ?? 0) > 34);
    const scored = (pool.length ? pool : members).map((p) => ({
      p,
      score: leaderScore(s, capital ?? (tribeById(s, n.tribeIds[0] ?? -1) as Tribe), p) +
        (p.rank ?? 50) * (n.polity === "aristocracy" ? 0.55 : 0.2) +
        (n.officials.some((o) => o.residentId === p.id) ? 14 : 0) + r.range(0, 8),
    })).sort((a, b) => b.score - a.score);
    ruler = scored[0]?.p;
    how = n.polity === "republic" ? "公民选举" : "贵族议会推举";
  }
  if (!ruler) {
    const leaders = n.tribeIds.map((id) => tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive)
      .map((t) => leaderOf(s, t)).filter((p): p is Resident => !!p);
    ruler = [...(leaders.length ? leaders : members)].sort((a, b) =>
      leaderScore(s, capital as Tribe, b) - leaderScore(s, capital as Tribe, a))[0];
    how = n.polity === "alliance" ? "联盟推举" : n.polity === "citystate" ? "城邦推举" : "强者继位";
  }
  if (!ruler) return;
  const prevName = n.rulerName;
  setRuler(s, r, n, ruler, how);
  addEvent(s, "王朝", `${ruler.name}成为${n.name}统治者`,
    `${prevName ? `${prevName}的时代结束。` : ""}${ruler.house}${ruler.name}（${ruler.age.toFixed(0)}岁，智慧${(ruler.pers?.wise ?? 50).toFixed(0)}、野心${(ruler.pers?.ambitious ?? 50).toFixed(0)}、贪婪${(ruler.pers?.greedy ?? 50).toFixed(0)}）经${how}执掌${n.name}，理念是「${n.ideology}」。` +
    `${n.heirId ? "继承人已被确立。" : "继承人尚未确立，宫廷暗流涌动。"}`,
    n.civId);
  addChronicle(s, "王朝", `${ruler.name}经${how}成为${n.name}统治者`);
}

function foundState(s: WorldState, r: Rng, tribes: Tribe[], readiness: Readiness): Nation {
  const dominant = [...tribes].sort((a, b) =>
    tribePopOf(tribeMembers(s, b.id)) - tribePopOf(tribeMembers(s, a.id)))[0] as Tribe;
  const civ = s.civs.find((c) => c.id === dominant.civId) as Civ;
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / tribes.length;
  let polity: PolityKind;
  if (tribes.length >= 3 && dominant.gov !== "hereditary") polity = "alliance";
  else if (dominant.gov === "hereditary" || dominant.gov === "chiefdom") polity = "monarchy";
  else if (dominant.gov === "council" && dominant.inequality > 0.42 && marketAvg > 40) polity = "aristocracy";
  else if (hasAdv(dominant, "writing") && marketAvg > 44) polity = "republic";
  else if (tribes.length === 1) polity = "citystate";
  else polity = "alliance";
  const root = dominant.cityName.replace(/(城|港|镇|都|堡|湾|原|丘|泽|崖)$/, "") ||
    dominant.name.replace(/部落$/, "");
  const suffix = polity === "monarchy" ? "王国" : polity === "citystate" ? "城邦"
    : polity === "republic" ? "共和国" : polity === "aristocracy" ? "议会国" : "联盟";
  const name = `${root}${suffix}`;
  const totemSymbol: Record<string, string> = {
    "海龟": "⚓", "巨鲸": "⚓", "太阳与骆驼": "☀", "雪狼": "☾", "山鹰": "▲",
    "白鹤": "✦", "黑熊": "◆", "羚羊": "❀", "野马": "♞", "向日葵": "☀",
  };
  const nation: Nation = {
    id: s.nextId++, name,
    flag: {
      color: civ.color,
      symbol: totemSymbol[dominant.culture?.totem ?? ""] ?? civ.symbol,
      pattern: polity === "monarchy" ? "王冠纹" : polity === "republic" ? "横条纹"
        : polity === "alliance" ? "环纹" : polity === "aristocracy" ? "菱格纹" : "城墙纹",
    },
    civId: dominant.civId, tribeIds: tribes.map((t) => t.id),
    capitalTribeId: dominant.id, capitalName: dominant.cityName,
    foundedYear: s.year, alive: true, diedYear: null, polity,
    rulerId: null, rulerName: "", rulerSince: s.year,
    dynasty: "", dynastySince: s.year, heirId: null,
    ideology: "", goal: "", officials: [],
    legitimacy: clamp(46 + readiness.gov * 0.32, 20, 88),
    stability: clamp(40 + readiness.total * 0.4, 20, 90),
    satisfaction: 55, taxRate: polity === "republic" ? 0.08 : 0.11,
    treasury: 0, reserves: emptyStore(),
    currencyKind: "none", currencyName: "", coinSupply: 0,
    priceLevel: 1, inflation: 0, wage: 6,
    output: 0, outputTrend: 0, prevStoreValue: 0,
    budget: { income: 0, infra: 0, military: 0, relief: 0, admin: 0 },
    laws: [], court: { cases: 0, resolved: 0, backlog: 0 },
    strata: { noble: 4, official: 2, commoner: 94 },
    pop: readiness.popCount,
    landCells: tribes.reduce((a, t) => a + (t.landCells ?? 0), 0),
    vassalOf: null, federationId: null, crisisYears: 0, declineYears: 0,
    history: [], rulers: [],
    foundingNote: "",
  };
  // founding endowment is transferred from member stores, not conjured
  for (const t of tribes) {
    for (const k of STORE_KINDS) {
      const give = t.store[k] * 0.1;
      t.store[k] -= give;
      nation.reserves[k] += give;
    }
    t.stateId = nation.id;
    t.stateStreak = 0;
    t.indepPressure = 0;
  }
  nation.foundingNote =
    `${tribes.map((t) => t.name).join("、")}在人口${Math.round(readiness.popCount)}、领地${nation.landCells}格、` +
    `经济与治理持续达标后，${tribes.length > 1 ? "结盟建国" : "自立为国"}，定都${dominant.cityName}，实行${POLITY_LABELS[polity]}。`;
  nationHistory(nation, `${s.year}年建国：${nation.foundingNote}`);
  s.states.push(nation);
  const ruler = leaderOf(s, dominant) ??
    stateMembers(s, nation).filter((p) => p.age >= 18)
      .sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0))[0];
  if (ruler) setRuler(s, r, nation, ruler, tribes.length > 1 ? "联盟推举" : "建国登基");
  enactInitialLaws(s, nation, dominant);
  addEvent(s, "国家", `${name}建国`,
    `${nation.foundingNote}旗帜为${nation.flag.pattern}，图腾${dominant.culture?.totem ?? ""}绣于其上。` +
    `${ruler ? `${ruler.name}成为首任统治者，理念「${nation.ideology}」。` : ""}` +
    `建国评分——人口${readiness.pop.toFixed(0)}、经济${readiness.econ.toFixed(0)}、领土${readiness.land.toFixed(0)}、治理${readiness.gov.toFixed(0)}、科技${readiness.tech.toFixed(0)}。`,
    dominant.civId);
  addChronicle(s, "国家", `${name}建国，定都${dominant.cityName}（${POLITY_LABELS[polity]}）`);
  updateUrban(s, dominant);
  return nation;
}

function tickFormation(s: WorldState, r: Rng) {
  const free = aliveTribes(s).filter((t) => t.stateId == null);
  const formed = new Set<number>();
  const candidates = free.map((dominant) => {
    const partners = free.filter((t) => t.id !== dominant.id &&
      distW(dominant.x, dominant.y, t.x, t.y) <= 23)
      .map((t) => ({ t, rel: relationBetween(s, dominant.id, t.id) }))
      .filter(({ rel }) => rel.allied || rel.score >= 32)
      .sort((a, b) => b.rel.score - a.rel.score)
      .slice(0, 3).map(({ t }) => t);
    const group = [dominant, ...partners];
    const readiness = readinessOf(s, group);
    const solo = readinessOf(s, [dominant]);
    // prefer the grouping that actually qualifies with the least coercion
    const useGroup = readiness.qualifies && (!solo.qualifies || partners.length > 0);
    return {
      dominant,
      tribes: useGroup ? group : [dominant],
      readiness: useGroup ? readiness : solo,
    };
  }).sort((a, b) => b.readiness.total - a.readiness.total);
  for (const cand of candidates) {
    if (formed.has(cand.dominant.id) || cand.dominant.stateId != null) continue;
    if (cand.readiness.qualifies) {
      cand.dominant.stateStreak = (cand.dominant.stateStreak ?? 0) + 1;
      if (cand.dominant.stateStreak >= 4 &&
          cand.tribes.every((t) => t.stateId == null && !formed.has(t.id))) {
        const nation = foundState(s, r, cand.tribes, cand.readiness);
        for (const id of nation.tribeIds) formed.add(id);
      }
    } else {
      cand.dominant.stateStreak = Math.max(0, (cand.dominant.stateStreak ?? 0) - 1);
    }
  }
}

// ---- laws & courts: derived from culture and governance need ----
const LAW_DOMAINS: { domain: string; names: string[] }[] = [
  { domain: "财产", names: ["田产登记令", "仓廪保护法", "盗窃赔偿律"] },
  { domain: "婚姻", names: ["婚嫁礼制", "联姻登记令"] },
  { domain: "继承", names: ["家产继承法", "长子继承令", "均分继承律"] },
  { domain: "商业", names: ["市集公平秤令", "商队通行法", "借贷利息律"] },
  { domain: "秩序", names: ["公共秩序令", "夜巡法", "斗殴惩处律"] },
];
function enactLaw(s: WorldState, n: Nation, domain: string, origin: string, strictness: number) {
  const pool = LAW_DOMAINS.find((d) => d.domain === domain);
  if (!pool || n.laws.some((l) => l.domain === domain)) return;
  const name = pool.names[n.laws.length % pool.names.length] as string;
  n.laws.push({
    id: s.nextId++, domain, name, strictness: Math.round(clamp(strictness, 8, 92)),
    enactedYear: s.year, revisedYear: s.year, origin,
  });
  addEvent(s, "法律", `${n.name}颁布《${name}》`,
    `${origin}。${n.name}就此确立${domain}制度，执行力度${Math.round(strictness)}。` +
    `${hasAdv(tribeById(s, n.capitalTribeId) as Tribe, "lawcode") ? "律文刻上石碑，立于市集。" : "律令由官员在集市上宣读，靠记忆与威望执行。"}`,
    n.civId);
  nationHistory(n, `${s.year}年颁布《${name}》`);
}
function enactInitialLaws(s: WorldState, n: Nation, dominant: Tribe) {
  const values = dominant.culture?.values ?? [];
  const strict = 38 + (values.includes("尊长") || values.includes("守望") ? 16 : 0) +
    (n.polity === "monarchy" ? 10 : 0);
  enactLaw(s, n, "财产",
    `${dominant.culture?.custom ?? "分配习惯"}逐渐固化为成文规则，私有财产与公共仓廪的边界被划清`, strict);
  enactLaw(s, n, "秩序",
    `${dominant.culture?.taboo ?? "古老禁忌"}与治安需求结合，公共秩序有了明文依据`, strict + 4);
  if (n.polity === "monarchy") {
    enactLaw(s, n, "继承", "王位与家产的传承需要规则，继承顺序被确立", strict + 8);
  }
}
function tickLawsAndCourt(s: WorldState, r: Rng, n: Nation) {
  const tribes = n.tribeIds.map((id) => tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
  const members = stateMembers(s, n);
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / Math.max(tribes.length, 1);
  const inequality = tribes.reduce((a, t) => a + t.inequality, 0) / Math.max(tribes.length, 1);
  // new laws answer real pressures
  if (marketAvg > 44 && r.chance(0.5)) {
    enactLaw(s, n, "商业", "市集与商队规模扩大，假秤与赖账纠纷频发", 42 + marketAvg * 0.3);
  }
  if (inequality > 0.44 && r.chance(0.45)) {
    enactLaw(s, n, "继承", "财富分化加剧，家产争夺成为家族矛盾的源头", 48);
  }
  if (n.pop > 520 && r.chance(0.4)) {
    enactLaw(s, n, "婚姻", "人口繁盛、跨部落联姻增多，婚嫁需要统一礼制", 40);
  }
  // revision: strictness drifts toward what society tolerates
  for (const law of n.laws) {
    const tolerated = 34 + (100 - n.satisfaction) * 0.28 +
      (law.domain === "秩序" ? (100 - n.stability) * 0.22 : 0);
    if (Math.abs(law.strictness - tolerated) > 26 && r.chance(0.3)) {
      const before = law.strictness;
      law.strictness = Math.round(law.strictness + (tolerated - law.strictness) * 0.45);
      law.revisedYear = s.year;
      addEvent(s, "法律", `${n.name}修订《${law.name}》`,
        `民意与治安的现实迫使《${law.name}》执行力度从${before}调整为${law.strictness}。法律随社会一起生长。`,
        n.civId);
    }
  }
  // disputes are real: hate bonds, inequality, hunger; the court settles them
  const hatePairs = members.reduce((a, p) =>
    a + (p.bonds ?? []).filter((b) => b.kind === "hate" && b.v < -34).length, 0);
  const hungry = tribes.some((t) =>
    t.store.food < tribePopOf(tribeMembers(s, t.id)) * 0.75);
  const newCases = Math.round(clamp(
    hatePairs * 0.14 + inequality * 16 + (hungry ? 7 : 0) +
    n.pop / 130 - (n.laws.length * 1.6), 0, 42));
  const judicial = officialCompetence(n, "司法官");
  const capacity = Math.round(4 + judicial * 0.34 +
    (hasAdv(tribeById(s, n.capitalTribeId) as Tribe, "lawcode") ? 8 : 0) +
    n.laws.length * 2.2);
  const total = n.court.backlog + newCases;
  const resolved = Math.min(total, capacity);
  n.court.cases += newCases;
  n.court.resolved += resolved;
  n.court.backlog = total - resolved;
  // compensation actually moves between disputants
  if (resolved > 0) {
    const disputants = members.filter((p) =>
      (p.bonds ?? []).some((b) => b.kind === "hate" && b.v < -30) && (p.goods ?? 0) > 2);
    let settled = 0;
    for (const p of disputants.slice(0, Math.min(resolved, 10))) {
      const foe = s.residents.find((q) =>
        q.id === (p.bonds ?? []).find((b) => b.kind === "hate")?.id);
      if (!foe) continue;
      const pay = Math.min(p.goods ?? 0, 1.5 + judicial / 40);
      p.goods = r1((p.goods ?? 0) - pay);
      foe.goods = r1((foe.goods ?? 0) + pay);
      const bond = (p.bonds ?? []).find((b) => b.id === foe.id);
      if (bond) bond.v = clamp(bond.v + 9, -100, 100);
      settled++;
    }
    if (settled > 0 && r.chance(0.35)) {
      addEvent(s, "法律", `${n.name}法庭调解纠纷`,
        `司法官${n.officials.find((o) => o.role === "司法官")?.name ?? ""}今年审理${resolved}起案件，赔偿与道歉让${settled}对宿敌暂时放下仇恨。积压案件${n.court.backlog}起。`,
        n.civId);
    }
  }
  if (n.court.backlog > 26) {
    n.satisfaction = clamp(n.satisfaction - 3.5, 0, 100);
    for (const t of tribes) t.unrest = clamp((t.unrest ?? 25) + 2.4, 0, 100);
  }
}

// ---- currency, tax, budget, wages: conserved transfers ----
function tickEconomy(s: WorldState, r: Rng, n: Nation) {
  const tribes = n.tribeIds.map((id) => tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
  const members = stateMembers(s, n);
  const capital = tribeById(s, n.capitalTribeId) as Tribe;
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / Math.max(tribes.length, 1);
  const tradeTrips = (s.routes ?? []).filter((rt) =>
    n.tribeIds.includes(rt.a) || n.tribeIds.includes(rt.b))
    .reduce((a, rt) => a + rt.trips, 0);
  // currency emerges from trade scale, then from metalworking
  if (n.currencyKind === "none" && marketAvg >= 40 && tradeTrips >= 5) {
    n.currencyKind = "commodity";
    n.currencyName = coastalTribe(s, capital) ? "贝币"
      : capital.specialty?.includes("谷物") ? "谷帛"
      : capital.specialty?.includes("兽皮") ? "皮币" : "盐币";
    n.coinSupply = Math.round(n.pop * 2.2);
    n.treasury += n.pop * 0.55; // seigniorage of the first issue
    addEvent(s, "经济", `${n.name}出现商品货币「${n.currencyName}」`,
      `贸易规模大到以物易物难以结算，${n.currencyName}成为${n.name}通行的交换媒介。价格、工资与税收从此有了共同的尺度。`,
      n.civId);
    addChronicle(s, "经济", `${n.name}出现商品货币${n.currencyName}`);
    nationHistory(n, `${s.year}年商品货币${n.currencyName}通行`);
  }
  if (n.currencyKind === "commodity" && hasAdv(capital, "bronze") &&
      (n.reserves.ore + tribes.reduce((a, t) => a + t.store.ore, 0)) >= 14) {
    // minting consumes real ore from reserves and member stores
    let oreNeeded = 14;
    const fromReserves = Math.min(n.reserves.ore, oreNeeded);
    n.reserves.ore -= fromReserves;
    oreNeeded -= fromReserves;
    for (const t of tribes) {
      if (oreNeeded <= 0) break;
      const take = Math.min(t.store.ore, oreNeeded);
      t.store.ore -= take;
      oreNeeded -= take;
    }
    const minted = Math.round((14 - oreNeeded) * 16);
    n.currencyKind = "metal";
    const root = n.name.replace(/(王国|城邦|共和国|议会国|联盟)$/, "");
    n.currencyName = `${root}币`;
    n.coinSupply += minted;
    n.treasury += minted * 0.32;
    addEvent(s, "经济", `${n.name}铸造金属货币「${n.currencyName}」`,
      `冶铜工坊把矿石熔铸成统一形制的${n.currencyName}（首铸约${minted}枚）。${hasAdv(capital, "coinage") ? "铸币术保证了成色与重量。" : "成色尚不统一，商人仍要称量验看。"}这是${n.name}独立的货币。`,
      n.civId);
    addChronicle(s, "经济", `${n.name}铸造金属货币${n.currencyName}`);
    nationHistory(n, `${s.year}年铸造金属货币${n.currencyName}`);
  }
  // tax rate follows ideology, satisfaction and fiscal need
  const ruler = s.residents.find((p) => p.id === n.rulerId);
  const targetTax = clamp(
    (n.polity === "republic" ? 0.075 : n.polity === "alliance" ? 0.07 : 0.115) +
    ((ruler?.pers?.greedy ?? 50) - 50) / 620 +
    (n.ideology === "开疆拓土" ? 0.028 : n.ideology === "崇文重教" ? 0.012 : 0) -
    Math.max(0, n.satisfaction - 62) / 900 +
    (n.treasury < 0 ? 0.03 : 0), 0.04, 0.21);
  n.taxRate = r1((n.taxRate + (targetTax - n.taxRate) * 0.5) * 1000) / 1000;
  const fiscal = officialCompetence(n, "财政官");
  const efficiency = clamp(0.52 + fiscal / 160 +
    (capital.urban?.buildings.admin ?? 0) * 0.09 +
    (hasAdv(capital, "writing") ? 0.1 : 0) +
    (n.currencyKind === "metal" ? 0.12 : n.currencyKind === "commodity" ? 0.06 : 0) -
    Math.max(0, n.pop - 900) / 9000, 0.3, 1.12);
  let incomeValue = 0;
  let cashIncome = 0;
  for (const t of tribes) {
    const pop = tribePopOf(tribeMembers(s, t.id));
    for (const k of STORE_KINDS) {
      const subsistence = TARGET_PER_POP[k] * pop * (k === "food" ? 0.64 : 0.72);
      const surplus = Math.max(0, t.store[k] - subsistence);
      const levy = surplus * n.taxRate * efficiency * 0.55;
      if (levy <= 0.05) continue;
      t.store[k] -= levy;
      if (n.currencyKind !== "none") {
        const cashShare = n.currencyKind === "metal" ? 0.62 : 0.4;
        n.treasury += levy * BASE_PRICE[k] * cashShare;
        cashIncome += levy * BASE_PRICE[k] * cashShare;
        n.reserves[k] += levy * (1 - cashShare);
      } else {
        n.reserves[k] += levy;
      }
      incomeValue += levy * BASE_PRICE[k];
    }
  }
  // wealthy households pay a goods levy; merchants most of all
  for (const p of members) {
    if ((p.rank ?? 50) < 74 || (p.goods ?? 0) < 3) continue;
    const levy = (p.goods ?? 0) * n.taxRate * (p.job === "merchant" ? 1.5 : 0.8) * efficiency;
    p.goods = r1((p.goods ?? 0) - levy);
    n.treasury += levy * (n.currencyKind !== "none" ? 1 : 0.35);
    cashIncome += levy * (n.currencyKind !== "none" ? 1 : 0.35);
    if (n.currencyKind === "none") n.reserves.hide += levy * 0.4;
    incomeValue += levy;
  }
  // vassal tribute flows upward
  if (n.vassalOf != null) {
    const overlord = nationById(s, n.vassalOf);
    if (overlord) {
      const tribute = Math.min(Math.max(n.treasury, 0) * 0.14, incomeValue * 0.16);
      n.treasury -= tribute;
      overlord.treasury += tribute;
      const grain = Math.min(n.reserves.food * 0.12, n.pop * 0.08);
      n.reserves.food -= grain;
      overlord.reserves.food += grain;
    }
  }
  // reserves are physical goods: they spoil, evaporate and rot
  n.reserves.food *= 0.8;
  n.reserves.water *= 0.62;
  n.reserves.hide *= 0.93;
  n.reserves.wood *= 0.97;
  // output & boom/bust from real store movement and labour
  const storeValue = tribes.reduce((a, t) =>
    a + STORE_KINDS.reduce((x, k) => x + t.store[k] * BASE_PRICE[k], 0), 0);
  const labour = tribes.reduce((a, t) =>
    a + Object.values(t.labor).reduce((x, v) => x + (v ?? 0), 0), 0);
  n.output = Math.round(labour * (0.7 + marketAvg / 160) + tradeTrips * 1.4);
  const prevValue = n.prevStoreValue || storeValue;
  n.outputTrend = clamp((storeValue - prevValue) / Math.max(prevValue, 1) * 100, -42, 42);
  n.prevStoreValue = storeValue;
  // ongoing minting from reserve ore keeps coinage abreast of population;
  // worn coins leave circulation
  if (n.currencyKind === "metal") {
    n.coinSupply = Math.round(n.coinSupply * 0.985);
    if (n.coinSupply < n.pop * 2.6 && n.reserves.ore > 8) {
      const ore = Math.min(n.reserves.ore * 0.3, 16);
      n.reserves.ore -= ore;
      const minted = Math.round(ore * 16);
      n.coinSupply += minted;
      n.treasury += minted * 0.3;
    }
  }
  // price level & inflation: money supply against real output
  if (n.currencyKind !== "none") {
    const fairLevel = clamp(n.coinSupply / Math.max(n.pop * 2.4, 1) *
      (1 + Math.max(0, -n.outputTrend) / 130), 0.35, 4.2);
    const before = n.priceLevel;
    n.priceLevel = r1((n.priceLevel + (fairLevel - n.priceLevel) * 0.55) * 100) / 100;
    n.inflation = r1(((n.priceLevel - before) / Math.max(before, 0.01)) * 1000) / 10;
    // a strained treasury mints more metal — and prices answer for it
    if (n.currencyKind === "metal" && n.treasury < -40 && n.reserves.ore > 6) {
      const ore = Math.min(n.reserves.ore, 14);
      n.reserves.ore -= ore;
      const minted = Math.round(ore * 16);
      n.coinSupply += minted;
      n.treasury += minted * 0.8;
      addEvent(s, "经济", `${n.name}增铸${n.currencyName}弥补财政`,
        `国库吃紧，铸币坊熔掉储备矿石增铸约${minted}枚${n.currencyName}。市集上的物价开始悄悄上涨。`,
        n.civId);
    }
  } else {
    n.inflation = 0;
    n.priceLevel = 1;
  }
  n.wage = r1((2.6 + marketAvg / 26) * n.priceLevel * 10) / 10;
  // budget: wages, military upkeep, infrastructure, relief
  const wageBill = (n.officials.length + 1) * n.wage * 1.15;
  // organized armies are paid by the military layer (military.ts);
  // here only the informal hunter-militia stipend remains, so military
  // spending is never settled twice
  const hasArmies = (s.armies ?? []).some((a) => a.nationId === n.id &&
    a.size > 0);
  const militaryBill = hasArmies ? 0 : tribes.reduce((a, t) =>
    a + tribeMembers(s, t.id).filter((p) => p.job === "hunter").length, 0) * n.wage * 0.17;
  const infraBill = (tribes.some((t) => t.urban?.project) ? 14 + n.pop * 0.012 : 4) +
    cashIncome * 0.2;
  const reliefNeed = tribes.reduce((a, t) => {
    const pop = tribePopOf(tribeMembers(s, t.id));
    return a + Math.max(0, pop * 0.85 - t.store.food);
  }, 0);
  if (n.treasury < -n.pop * 1.6) {
    // austerity: bills are cut, arrears anger officials and soldiers
    n.legitimacy = clamp(n.legitimacy - 1.6, 0, 100);
  }
  n.budget = {
    income: Math.round(incomeValue),
    infra: Math.round(infraBill), military: Math.round(militaryBill),
    relief: Math.round(Math.min(reliefNeed, n.reserves.food)),
    admin: Math.round(wageBill),
  };
  n.treasury -= wageBill + militaryBill + infraBill + cashIncome * 0.14;
  // wages land in real pockets
  for (const o of n.officials) {
    const p = s.residents.find((q) => q.id === o.residentId);
    if (p) p.goods = r1((p.goods ?? 0) + n.wage * 1.6);
  }
  if (ruler) ruler.goods = r1((ruler.goods ?? 0) + n.wage * 3.2);
  for (const t of tribes) {
    const hunters = tribeMembers(s, t.id).filter((p) => p.job === "hunter");
    for (const h of hunters.slice(0, 14)) {
      h.goods = r1((h.goods ?? 0) + n.wage * 0.22);
    }
    if (militaryBill > 4) t.tools = clamp(t.tools + 1.1, 0, 100);
  }
  // relief grain moves from reserves to hungry member stores
  for (const t of tribes) {
    const pop = tribePopOf(tribeMembers(s, t.id));
    const need = Math.max(0, pop * 0.9 - t.store.food);
    if (need > 12 && n.reserves.food > 8) {
      const give = Math.min(need, n.reserves.food * 0.55);
      n.reserves.food -= give;
      deposit(t, pop, "food", give);
      t.morale = clamp(t.morale + 4, 0, 100);
      if (r.chance(0.45)) {
        addEvent(s, "经济", `${n.name}开仓赈济${t.name}`,
          `国家储备粮${Math.round(give)}份运抵${t.cityName}，饥饿的家庭分到了口粮。国家的意义在这一刻变得具体。`,
          n.civId);
      }
    }
  }
  // a swollen treasury funds public works and dividends, not idle hoards
  if (n.treasury > n.pop * 5 && n.currencyKind !== "none") {
    const spend = n.treasury * 0.24;
    n.treasury -= spend;
    for (const t of tribes) {
      t.morale = clamp(t.morale + 2.4, 0, 100);
      const workers = tribeMembers(s, t.id)
        .filter((p) => p.age >= 16 && p.age < 58).slice(0, 26);
      for (const w of workers) {
        w.goods = r1((w.goods ?? 0) + spend / Math.max(tribes.length, 1) /
          Math.max(workers.length, 1) * 0.5);
      }
    }
    if (r.chance(0.5)) {
      addEvent(s, "经济", `${n.name}大兴公共工程`,
        `国库充盈，${n.rulerName}拨款修缮道路、仓廪与市集，并给工匠与农人发放赏钱。财富流回民间，市集愈发热闹。`,
        n.civId);
    }
  }
  // strata from real wealth ranks and offices
  const adults = members.filter((p) => p.age >= 16);
  const noble = adults.filter((p) => (p.rank ?? 50) >= 88).length;
  const officialsShare = adults.length
    ? (n.officials.length + 1) / adults.length * 100 : 2;
  n.strata = {
    noble: r1(clamp(adults.length ? noble / adults.length * 100 : 4, 0.5, 26)),
    official: r1(clamp(officialsShare, 0.4, 18)),
    commoner: 0,
  };
  n.strata.commoner = r1(Math.max(40, 100 - n.strata.noble - n.strata.official));
}

// ---- satisfaction, reform, expansion, secession, collapse ----
function tickNationPolitics(s: WorldState, r: Rng, n: Nation) {
  const tribes = n.tribeIds.map((id) => tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
  const members = stateMembers(s, n);
  const ruler = s.residents.find((p) => p.id === n.rulerId);
  const avgMorale = members.length
    ? members.reduce((a, p) => a + p.morale * p.n, 0) / Math.max(n.pop, 1) : 50;
  const avgHunger = members.length
    ? members.reduce((a, p) => a + p.hunger * p.n, 0) / Math.max(n.pop, 1) : 40;
  const services = tribes.reduce((a, t) =>
    a + (t.urban?.buildings.hospital ?? 0) * 3.5 + (t.urban?.buildings.school ?? 0) * 3.5 +
    (t.urban?.buildings.granary ?? 0) * 2 + (t.urban?.sanitation ?? 40) * 0.06, 0) /
    Math.max(tribes.length, 1);
  const order = clamp(72 - n.court.backlog * 1.1 +
    officialCompetence(n, "司法官") * 0.22 +
    tribes.reduce((a, t) => a + (t.urban?.buildings.wall ?? 0) * 4, 0), 5, 97);
  const incomePerHead = n.budget.income / Math.max(n.pop, 1);
  const satisfactionTarget = clamp(
    avgMorale * 0.42 + (100 - avgHunger) * 0.2 + services * 0.45 + order * 0.15 -
    n.taxRate * 118 - Math.max(0, n.inflation) * 0.85 +
    clamp(n.outputTrend, -18, 18) * 0.32 + clamp(incomePerHead, 0, 6) * 0.55 +
    ((ruler?.pers?.loyal ?? 50) - 50) * 0.07 -
    Math.max(0, (ruler?.pers?.greedy ?? 50) - 66) * 0.22 +
    (n.treasury < -60 ? -7 : 0), 2, 97);
  n.satisfaction = clamp(n.satisfaction + (satisfactionTarget - n.satisfaction) * 0.42, 0, 100);
  const legitimacyTarget = clamp(
    n.satisfaction * 0.52 + (ruler?.fame ?? 30) * 0.24 +
    tribes.reduce((a, t) => a + (t.culture?.cohesion ?? 50), 0) / Math.max(tribes.length, 1) * 0.24 -
    n.crisisYears * 3.2, 2, 97);
  n.legitimacy = clamp(n.legitimacy + (legitimacyTarget - n.legitimacy) * 0.36, 0, 100);
  n.stability = clamp(n.legitimacy * 0.5 + n.satisfaction * 0.34 + order * 0.16 -
    tribes.reduce((a, t) => a + (t.warExhaustion ?? 0), 0) / Math.max(tribes.length, 1) * 0.12,
    0, 100);
  if (n.stability > 52) n.crisisYears = Math.max(0, n.crisisYears - 1);
  // feedback into member tribes: taxes and services are felt at home
  for (const t of tribes) {
    t.unrest = clamp((t.unrest ?? 25) + (46 - n.satisfaction) * 0.045, 2, 97);
    if (n.satisfaction > 62) t.morale = clamp(t.morale + 0.7, 0, 100);
  }
  // ---- reform: polity follows stability, economy, demands, tradition ----
  const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / Math.max(tribes.length, 1);
  const merchantWealth = members.filter((p) => p.job === "merchant")
    .reduce((a, p) => a + wealthOf(p), 0);
  const reform = (to: PolityKind, why: string) => {
    const from = n.polity;
    n.polity = to;
    const suffixOf = (p: PolityKind) => p === "monarchy" ? "王国" : p === "citystate" ? "城邦"
      : p === "republic" ? "共和国" : p === "aristocracy" ? "议会国" : "联盟";
    if (n.name.endsWith(suffixOf(from))) {
      n.name = n.name.slice(0, -suffixOf(from).length) + suffixOf(to);
    }
    n.legitimacy = clamp(n.legitimacy + 7, 0, 100);
    n.crisisYears = 0;
    addEvent(s, "国家", `${n.name}政治改革：${POLITY_LABELS[from]}→${POLITY_LABELS[to]}`,
      `${why}。${n.name}的政体变为${POLITY_LABELS[to]}，税收、继承与官员任命的规则随之调整。`,
      n.civId);
    addChronicle(s, "国家", `${n.name}改革为${POLITY_LABELS[to]}`);
    nationHistory(n, `${s.year}年改革：${POLITY_LABELS[from]}→${POLITY_LABELS[to]}`);
  };
  if (r.chance(0.34)) {
    if (n.polity === "alliance" && n.pop > 640 && n.legitimacy > 56) {
      reform(dominantGov(s, n) === "hereditary" ? "monarchy" : "republic",
        "联盟的松散议事已跟不上领土与人口，成员部落同意建立统一政权");
    } else if (n.polity === "citystate" && n.tribeIds.length >= 2 && n.pop > 560) {
      reform("monarchy", "城邦的疆域超出城墙，统治者加冕为王以统辖诸邑");
    } else if ((n.polity === "monarchy" || n.polity === "citystate") &&
        n.satisfaction < 38 && merchantWealth > 260 && marketAvg > 46) {
      reform("aristocracy", "商人与贵族的财富足以制衡王权，不满迫使统治者与议会分享权力");
    } else if (n.polity === "aristocracy" && n.satisfaction < 36 &&
        hasAdv(tribeById(s, n.capitalTribeId) as Tribe, "philosophy")) {
      reform("republic", "学者的思想与平民的诉求汇合，贵族议会被公民大会取代");
    } else if (n.polity === "republic" &&
        tribes.some((t) => (t.warExhaustion ?? 0) > 46) && ruler &&
        (ruler.pers?.ambitious ?? 50) > 68 && n.legitimacy > 58) {
      reform("monarchy", "连年战争让共和国渴望强人，执政官被拥立为君主");
    }
  }
  // ---- expansion by invitation: neighbours join a thriving state ----
  if (n.stability > 54 && n.satisfaction > 50) {
    for (const t of aliveTribes(s).filter((x) => x.stateId == null)) {
      const capital = tribeById(s, n.capitalTribeId) as Tribe;
      if (distW(capital.x, capital.y, t.x, t.y) > 24) continue;
      const rel = relationBetween(s, capital.id, t.id);
      const benefit = (rel.allied ? 26 : 0) + rel.score * 0.5 +
        (n.satisfaction - 50) * 0.4 - cultureDistance(capital, t) * 30 -
        ((leaderOf(s, t)?.pers?.ambitious ?? 50) - 50) * 0.24;
      if (benefit > 34 && r.chance(0.16)) {
        t.stateId = n.id;
        n.tribeIds.push(t.id);
        t.indepPressure = 0;
        addEvent(s, "国家", `${t.name}加入${n.name}`,
          `在联盟与联姻的纽带下，${t.name}自愿加入${n.name}，接受其律法与税收，也分享其粮仓、市场与庇护。${n.name}的领土随之扩张。`,
          n.civId);
        addChronicle(s, "国家", `${t.name}加入${n.name}`);
        nationHistory(n, `${s.year}年${t.name}加入`);
        break;
      }
    }
  }
  // ---- independence pressure & secession ----
  for (const t of [...tribes]) {
    if (t.id === n.capitalTribeId) { t.indepPressure = 0; continue; }
    const capital = tribeById(s, n.capitalTribeId) as Tribe;
    const pressure = clamp(
      (n.taxRate - 0.09) * 260 + cultureDistance(capital, t) * 34 +
      distW(capital.x, capital.y, t.x, t.y) * 0.85 +
      (52 - n.satisfaction) * 0.5 + (t.unrest ?? 25) * 0.24 -
      (relationBetween(s, capital.id, t.id).kinship ?? 0) * 0.2 -
      (n.legitimacy - 50) * 0.22, 0, 100);
    t.indepPressure = clamp((t.indepPressure ?? 0) +
      (pressure - (t.indepPressure ?? 0)) * 0.3, 0, 100);
    if (t.indepPressure > 74 && r.chance(0.3)) {
      detachTribeFromState(s, t, "独立");
      t.unrest = clamp((t.unrest ?? 30) - 12, 0, 100);
      const rel = relationBetween(s, capital.id, t.id);
      rel.score = clamp(rel.score - 22, -100, 100);
      rel.grievance = clamp(rel.grievance + 16, 0, 100);
      addEvent(s, "国家", `${t.name}脱离${n.name}独立`,
        `税负、文化隔阂与都城的遥远耗尽了忠诚，${t.name}宣布脱离${n.name}。${n.name}的旗帜在${t.cityName}降下，独立的篝火重新点燃。`,
        t.civId);
      addChronicle(s, "国家", `${t.name}脱离${n.name}独立`);
      nationHistory(n, `${s.year}年${t.name}独立`);
      n.legitimacy = clamp(n.legitimacy - 6, 0, 100);
    }
  }
  // ---- decline & collapse ----
  const readiness = readinessOf(s, tribes);
  if (n.pop < 210 || (n.stability < 24 && n.satisfaction < 30)) {
    n.declineYears++;
  } else {
    n.declineYears = Math.max(0, n.declineYears - 1);
  }
  if (n.declineYears >= 4 || n.tribeIds.length === 0 || n.pop < 110) {
    dissolveState(s, r, n, n.pop < 110
      ? "人口凋零到无法维持国家机器"
      : "合法性与满意度长期崩塌，官员散去、税收断绝");
    return;
  }
  // split: a large, fractured state breaks along its member tribes
  if (n.tribeIds.length >= 3 && n.stability < 30 && n.crisisYears >= 3 && r.chance(0.3)) {
    const leaving = tribes.filter((t) => t.id !== n.capitalTribeId)
      .sort((a, b) => (b.indepPressure ?? 0) - (a.indepPressure ?? 0))
      .slice(0, Math.ceil(tribes.length / 2));
    for (const t of leaving) detachTribeFromState(s, t, "分裂");
    n.crisisYears = 0;
    addEvent(s, "国家", `${n.name}分裂`,
      `内乱撕裂了${n.name}：${leaving.map((t) => t.name).join("、")}相继自立，旧都${n.capitalName}只剩残存的疆域。统一的时代结束了。`,
      n.civId);
    addChronicle(s, "国家", `${n.name}分裂`);
    nationHistory(n, `${s.year}年国家分裂`);
  }
  void readiness;
}
function dominantGov(s: WorldState, n: Nation): GovKind {
  const capital = tribeById(s, n.capitalTribeId);
  return capital?.gov ?? "election";
}
function dissolveState(s: WorldState, r: Rng, n: Nation, why: string) {
  // provinces with real substance continue as successor states,
  // inheriting laws, currency and part of the treasury (empire layer)
  if ((s.provinces ?? []).some((p) => p.nationId === n.id &&
      p.dissolvedYear == null && p.kind !== "core" && p.pop >= 260)) {
    spawnSuccessors(s, r, empireCtx(), n);
  }
  const tribes = n.tribeIds.map((id) => tribeById(s, id))
    .filter((t): t is Tribe => !!t && t.alive);
  // reserves return to member stores; the treasury is divided as goods
  for (const t of tribes) {
    const pop = tribePopOf(tribeMembers(s, t.id));
    for (const k of STORE_KINDS) {
      deposit(t, pop, k, n.reserves[k] / Math.max(tribes.length, 1));
    }
    t.stateId = null;
    t.indepPressure = 0;
    t.stateStreak = 0;
  }
  const members = stateMembers(s, n);
  if (n.treasury > 0 && members.length) {
    for (const p of members.slice(0, 40)) {
      p.goods = r1((p.goods ?? 0) + n.treasury / Math.min(members.length, 40) * 0.4);
    }
  }
  n.alive = false;
  n.diedYear = s.year;
  const prev = n.rulers[n.rulers.length - 1];
  if (prev && prev.toYear == null) prev.toYear = s.year;
  for (const other of (s.states ?? []).filter((x) => x.alive && x.vassalOf === n.id)) {
    other.vassalOf = null;
  }
  addEvent(s, "国家", `${n.name}灭亡`,
    `${why}。${n.name}（${n.foundedYear}年建国）就此终结，成员部落重归自治，储备粮分回各仓，${n.currencyName || "旧币"}在市集上渐渐无人接受。它的律法、城市与王朝世系留在了档案里。`,
    n.civId);
  addChronicle(s, "国家", `${n.name}灭亡（${n.foundedYear}–${s.year}年）`);
  nationHistory(n, `${s.year}年灭亡：${why}`);
  void r;
}

/** War outcomes feed the state layer: annexation, vassalage, grievance. */
function onConflictSettled(s: WorldState, r: Rng, winner: Tribe, loser: Tribe) {
  const winnerState = stateOfTribe(s, winner);
  const loserState = stateOfTribe(s, loser);
  if (winnerState && loserState && winnerState.id !== loserState.id) {
    const rel = stateRelBetween(s, winnerState.id, loserState.id);
    rel.grievance = clamp(rel.grievance + 22, 0, 100);
    rel.score = clamp(rel.score - 18, -100, 100);
    rel.alliance = false;
    rel.mem.push(`${s.year}年战争后停战`);
    if (rel.mem.length > 6) rel.mem.splice(0, rel.mem.length - 6);
    // a crushed state may become a vassal of its conqueror
    if (loserState.pop < winnerState.pop * 0.45 && loserState.stability < 42 &&
        r.chance(0.5)) {
      loserState.vassalOf = winnerState.id;
      addEvent(s, "外交", `${loserState.name}成为${winnerState.name}的附属国`,
        `战败与内忧之下，${loserState.name}向${winnerState.name}称臣纳贡，以换取庇护与和平。独立的种子却埋在贡赋的账本里。`,
        loserState.civId);
      addChronicle(s, "外交", `${loserState.name}成为${winnerState.name}附属国`);
    }
    return;
  }
  if (winnerState && !loserState) {
    const loserPop = tribePopOf(tribeMembers(s, loser.id));
    if (loserPop < 240 && r.chance(0.55)) {
      loser.stateId = winnerState.id;
      winnerState.tribeIds.push(loser.id);
      loser.indepPressure = 42;
      addEvent(s, "国家", `${loser.name}被${winnerState.name}征服并入`,
        `战争的结局是吞并：${loser.name}接受${winnerState.name}的律法、税收与旗帜，成为其疆域的一部分。被征服者的忠诚需要时间来证明。`,
        winnerState.civId);
      addChronicle(s, "国家", `${winnerState.name}征服${loser.name}`);
      nationHistory(winnerState, `${s.year}年征服${loser.name}`);
    }
  }
}

// ---- state diplomacy: treaties, envoys, federations, balance of power ----
function tickStateDiplomacy(s: WorldState, r: Rng) {
  const nations = (s.states ?? []).filter((n) => n.alive);
  if (nations.length < 2) return;
  const strongest = [...nations].sort((a, b) => b.pop - a.pop)[0] as Nation;
  for (let i = 0; i < nations.length; i++) for (let j = i + 1; j < nations.length; j++) {
    const a = nations[i] as Nation, b = nations[j] as Nation;
    const rel = stateRelBetween(s, a.id, b.id);
    const capA = tribeById(s, a.capitalTribeId) as Tribe;
    const capB = tribeById(s, b.capitalTribeId) as Tribe;
    const dist = distW(capA.x, capA.y, capB.x, capB.y);
    const cultureGap = cultureDistance(capA, capB);
    const rulerA = s.residents.find((p) => p.id === a.rulerId);
    const rulerB = s.residents.find((p) => p.id === b.rulerId);
    const aggression = Math.max(
      (rulerA?.pers?.ambitious ?? 50) + (rulerA?.pers?.brave ?? 50),
      (rulerB?.pers?.ambitious ?? 50) + (rulerB?.pers?.brave ?? 50)) / 2;
    // relations drift with trade, culture and shared threats
    const tradeBetween = (s.routes ?? []).filter((rt) =>
      (a.tribeIds.includes(rt.a) && b.tribeIds.includes(rt.b)) ||
      (a.tribeIds.includes(rt.b) && b.tribeIds.includes(rt.a)))
      .reduce((x, rt) => x + rt.trips, 0);
    const balanceBonus = strongest.id !== a.id && strongest.id !== b.id &&
      strongest.pop > (a.pop + b.pop) * 0.85 ? 7 : 0;
    const drift = tradeBetween * 0.24 + (rel.tradePact ? 1.6 : 0) +
      balanceBonus - cultureGap * 3.4 - rel.grievance * 0.045 -
      Math.max(0, aggression - 118) * 0.05 - (dist < 9 ? 1.2 : 0);
    rel.score = clamp(rel.score + drift * 0.32 + r.range(-1.4, 1.4), -100, 100);
    rel.trust = clamp(rel.trust + (rel.score > 24 ? 1.3 : rel.score < -24 ? -1.6 : -0.2), 0, 100);
    rel.grievance = clamp(rel.grievance - 1.1, 0, 100);
    const diplomatSkill = (officialCompetence(a, "外交官") +
      officialCompetence(b, "外交官")) / 2;
    const sign = (kind: "tradePact" | "borderPact" | "alliance", label: string, body: string) => {
      rel[kind] = true;
      rel.score = clamp(rel.score + 8, -100, 100);
      rel.trust = clamp(rel.trust + 7, 0, 100);
      rel.mem.push(`${s.year}年缔结${label}`);
      if (rel.mem.length > 6) rel.mem.splice(0, rel.mem.length - 6);
      addEvent(s, "外交", `${a.name}与${b.name}缔结${label}`, body, a.civId);
      addChronicle(s, "外交", `${a.name}与${b.name}缔结${label}`);
    };
    if (!rel.tradePact && rel.score > 12 && tradeBetween >= 2 &&
        r.chance(0.1 + diplomatSkill / 420)) {
      sign("tradePact", "贸易协定",
        `商队往来已成规模，两国约定降低关卡、统一度量衡。${a.currencyName || "货物"}与${b.currencyName || "货物"}开始在对方市集流通，文化与技艺随商队流动。`);
    } else if (!rel.borderPact && dist < 20 && rel.score > -6 && r.chance(0.09)) {
      sign("borderPact", "边境协议",
        `界石重新立起，猎场与牧场的争议有了裁决的依据。边境部落的袭击将大幅减少。`);
      for (const ta of a.tribeIds) for (const tb of b.tribeIds) {
        relationBetween(s, ta, tb).borderPact = s.seasonCount + 160;
      }
    } else if (!rel.alliance && rel.score > 42 && rel.trust > 44 &&
        r.chance(0.08 + balanceBonus / 60)) {
      sign("alliance", "军事联盟",
        `${balanceBonus > 0 ? `面对${strongest.name}的强势，` : ""}两国结成军事联盟：一方受袭，另一方的猎手与士兵将越境支援。势力平衡就此改写。`);
    }
    // envoy visits carry culture and soften grievances
    if (s.year - rel.envoyYear >= 4 && rel.score > -34 && r.chance(0.16)) {
      rel.envoyYear = s.year;
      const envoy = s.residents.find((p) =>
        p.id === a.officials.find((o) => o.role === "外交官")?.residentId);
      rel.score = clamp(rel.score + 3 + diplomatSkill / 30, -100, 100);
      rel.grievance = clamp(rel.grievance - 5, 0, 100);
      noteCultureContact(s, capB, capA, 3.2);
      noteCultureContact(s, capA, capB, 3.2);
      if (envoy) {
        envoy.fame = clamp((envoy.fame ?? 0) + 3, 0, 100);
        addMem(envoy, `${s.year}年出使${b.name}，带回异乡的歌谣与见闻`);
      }
      addEvent(s, "外交", `${a.name}使节访问${b.name}`,
        `${envoy ? `外交官${envoy.name}` : "使节团"}抵达${b.capitalName}，献上礼物并商谈边境与贸易。两国的歌谣、信仰与技艺在宴席间悄悄交融。`,
        a.civId);
    }
    // broken treaties when relations collapse
    if ((rel.alliance || rel.tradePact) && rel.score < -38 && r.chance(0.4)) {
      rel.alliance = false;
      rel.tradePact = false;
      addEvent(s, "外交", `${a.name}与${b.name}条约破裂`,
        `积怨压倒了盟约，两国撤回使节、关闭边境市集。商队绕道而行，猎手在界石两侧对峙。`,
        a.civId);
      addChronicle(s, "外交", `${a.name}与${b.name}条约破裂`);
    }
  }
  // federations crystallise from allied states with deep trust
  for (let i = 0; i < nations.length; i++) for (let j = i + 1; j < nations.length; j++) {
    const a = nations[i] as Nation, b = nations[j] as Nation;
    if (a.federationId != null || b.federationId != null) continue;
    const rel = stateRelBetween(s, a.id, b.id);
    if (rel.alliance && rel.trust > 66 && rel.score > 58 && r.chance(0.06)) {
      const fed: Federation = {
        id: s.nextId++,
        name: `${a.name.replace(/(王国|城邦|共和国|议会国|联盟)$/, "")}·${b.name.replace(/(王国|城邦|共和国|议会国|联盟)$/, "")}联邦`,
        memberIds: [a.id, b.id], foundedYear: s.year, alive: true,
      };
      s.federations.push(fed);
      a.federationId = fed.id;
      b.federationId = fed.id;
      addEvent(s, "外交", `${fed.name}成立`,
        `${a.name}与${b.name}在长期联盟与互信之上结成联邦：保留各自的君主与律法，共享防务与市场。国际格局多了一个举足轻重的 bloc。`.replace(" bloc", "集团"),
        a.civId);
      addChronicle(s, "外交", `${fed.name}成立`);
    }
  }
  // unification of allied states under one crown
  for (let i = 0; i < nations.length; i++) for (let j = i + 1; j < nations.length; j++) {
    const a = nations[i] as Nation, b = nations[j] as Nation;
    if (!a.alive || !b.alive) continue;
    const rel = stateRelBetween(s, a.id, b.id);
    const capA = tribeById(s, a.capitalTribeId) as Tribe;
    const capB = tribeById(s, b.capitalTribeId) as Tribe;
    const kinship = relationBetween(s, capA.id, capB.id).kinship ?? 0;
    if (rel.alliance && rel.trust > 72 && kinship > 14 &&
        cultureDistance(capA, capB) < 0.34 && r.chance(0.045)) {
      const [big, small] = a.pop >= b.pop ? [a, b] : [b, a];
      for (const tid of small.tribeIds) {
        const t = tribeById(s, tid);
        if (t) { t.stateId = big.id; big.tribeIds.push(tid); t.indepPressure = 18; }
      }
      big.treasury += small.treasury;
      for (const k of STORE_KINDS) big.reserves[k] += small.reserves[k];
      small.tribeIds = [];
      small.alive = false;
      small.diedYear = s.year;
      addEvent(s, "国家", `${big.name}统一${small.name}`,
        `联姻的血脉、共同的信仰与多年联盟终于结出果实：${small.name}的旗帜降下，其疆域、城市与人民并入${big.name}。一个更庞大的国家诞生了。`,
        big.civId);
      addChronicle(s, "国家", `${big.name}统一${small.name}`);
      nationHistory(big, `${s.year}年统一${small.name}`);
    }
  }
  // vassal independence movements
  for (const n of nations) {
    if (n.vassalOf == null) continue;
    const overlord = nationById(s, n.vassalOf);
    if (!overlord) { n.vassalOf = null; continue; }
    const urge = (n.satisfaction - 44) * 0.5 + (overlord.stability < 36 ? 26 : 0) +
      (n.pop > overlord.pop * 0.62 ? 18 : 0) +
      ((s.residents.find((p) => p.id === n.rulerId)?.pers?.ambitious ?? 50) - 50) * 0.4;
    if (urge > 34 && r.chance(0.2)) {
      n.vassalOf = null;
      const rel = stateRelBetween(s, n.id, overlord.id);
      rel.score = clamp(rel.score - 26, -100, 100);
      rel.grievance = clamp(rel.grievance + 18, 0, 100);
      addEvent(s, "外交", `${n.name}脱离${overlord.name}独立`,
        `贡赋的账本与民族的记忆让${n.name}不再忍耐：它宣布终止附属关系，恢复完全独立。${overlord.name}的使节被礼送出境，边境的气氛骤然紧张。`,
        n.civId);
      addChronicle(s, "外交", `${n.name}独立，脱离${overlord.name}`);
    }
  }
}

// ---- era judgement: six components, independent per civilization ----
function judgeEras(s: WorldState, r: Rng, silent = false) {
  for (const civ of s.civs) {
    if (!civ.alive) continue;
    const tribes = s.tribes.filter((t) => t.civId === civ.id && t.alive);
    if (!tribes.length) continue;
    const members = s.residents.filter((p) => p.civId === civ.id && p.tribeId != null);
    const primMast = Math.max(0, ...tribes.map((t) =>
      TECH_DEFS.reduce((a, d) => a + (t.techs[d.id]?.m ?? 0), 0) / TECH_DEFS.length));
    const advScore = Math.max(0, ...tribes.map(advMasteryScore));
    const tech = clamp(primMast * 0.42 + advScore * 0.5 +
      Math.min(12, Math.log10(civ.tech + 1) * 5.2), 0, 100);
    const farmsPer = tribes.reduce((a, t) => a + t.buildings.farms, 0) /
      Math.max(civ.pop, 1) * 100;
    const buildingTotal = tribes.reduce((a, t) =>
      a + Object.values(t.urban?.buildings ?? {}).reduce((x, v) => x + v, 0), 0);
    const prod = clamp(
      Math.max(...tribes.map((t) => t.tools)) * 0.3 + farmsPer * 1.8 +
      buildingTotal * 1.15 +
      tribes.reduce((a, t) => a + t.herd, 0) / Math.max(civ.pop, 1) * 26 +
      (tribes.some((t) => hasAdv(t, "irrigation")) ? 7 : 0) +
      (tribes.some((t) => hasAdv(t, "iron")) ? 8 : 0), 0, 100);
    const pop = clamp(18 + Math.log10(Math.max(civ.pop, 10) / 110) * 50, 0, 100);
    const nation = (s.states ?? []).find((n) => n.alive &&
      tribes.some((t) => n.tribeIds.includes(t.id)));
    const marketAvg = tribes.reduce((a, t) => a + (t.market ?? 0), 0) / tribes.length;
    const companies = (s.companies ?? []).filter((c) =>
      c.alive && c.civId === civ.id).length;
    const ships = (s.ships ?? []).filter((sh) =>
      sh.civId === civ.id && sh.phase !== "wrecked" &&
      sh.phase !== "building").length;
    const econ = clamp(
      civ.wealth / Math.max(civ.pop, 1) * 1.5 + marketAvg * 0.34 +
      (nation?.currencyKind === "metal" ? 13 : nation?.currencyKind === "commodity" ? 8 : 0) +
      (nation ? clamp(nation.outputTrend, -14, 14) * 0.4 : 0) +
      companies * 2.6 + ships * 1.5 +
      (tribes.some((t) => hasAdv(t, "bankingCredit")) ? 7 : 0), 0, 100);
    const cohesion = tribes.reduce((a, t) => a + (t.culture?.cohesion ?? 50), 0) / tribes.length;
    const literacyAvg = tribes.reduce((a, t) =>
      a + (t.edu?.literacy ?? 0), 0) / tribes.length;
    const culture = clamp(cohesion * 0.42 + Math.min(18, Math.log10(civ.culture + 2) * 8) +
      tribes.reduce((a, t) => a + (t.urban?.buildings.school ?? 0) * 3.5 +
        (t.urban?.buildings.temple ?? 0) * 3.5, 0) +
      (tribes.some((t) => hasAdv(t, "philosophy")) ? 9 : 0) +
      (tribes.some((t) => hasAdv(t, "writing")) ? 6 : 0) +
      literacyAvg * 0.16 +
      (tribes.some((t) => hasAdv(t, "advPrinting")) ? 6 : 0), 0, 100);
    const govScore = Math.max(...tribes.map((t) =>
      t.gov === "hereditary" ? 44 : t.gov === "council" ? 38 :
      t.gov === "chiefdom" ? 36 : 24));
    const provinces = nation
      ? (s.provinces ?? []).filter((p) => p.nationId === nation.id &&
          p.dissolvedYear == null).length
      : 0;
    const inst = clamp(govScore +
      (nation ? (nation.polity === "alliance" ? 12 : 20) +
        nation.laws.length * 2.4 + nation.officials.length * 1.2 : 0) +
      (tribes.some((t) => hasAdv(t, "lawcode")) ? 8 : 0) +
      provinces * 1.8 + (nation?.isEmpire ? 7 : 0) +
      (tribes.some((t) => hasAdv(t, "doubleEntry")) ? 4 : 0), 0, 100);
    // global integration bonus: a civilization that knows the world,
    // trades across oceans and holds overseas settlements is playing a
    // different game from a landlocked kingdom — this is what carries a
    // renaissance civ into the age of sail without lowering old gates
    const integration = Math.min(4.2,
      (civ.knownCells ?? 0) / (W * H) * 3.4 +
      (s.overseas ?? []).filter((o) => o.alive &&
        o.motherCivId === civ.id).length * 0.8 +
      Math.min(4, (civ.contactCivs ?? []).length) * 0.28);
    const score = Math.min(100, tech * 0.26 + prod * 0.18 + pop * 0.14 +
      econ * 0.14 + culture * 0.13 + inst * 0.15 + integration);
    civ.eraParts = {
      tech: Math.round(tech), prod: Math.round(prod), pop: Math.round(pop),
      econ: Math.round(econ), culture: Math.round(culture), inst: Math.round(inst),
    };
    civ.eraScore = r1(score);
    const has = (id: string) => tribes.some((t) =>
      ADV_TECH_DEFS.some((d) => d.id === id) ? hasAdv(t, id) : hasTech(t, id));
    const gates = [
      true,
      has("agriculture"),
      has("bronze"),
      has("iron"),
      has("writing") && !!nation &&
        tribes.some((t) => (t.urban?.tier ?? 0) >= 3 ||
          (t.urban?.buildings.admin ?? 0) >= 1),
      // medieval: classical foundations + a real medieval tech base +
      // literate institutions (paper/printing/math/mechanics…)
      !!nation && tribes.some((t) => medievalTechCount(t) >= 5) &&
        tribes.some((t) => (t.edu?.literacy ?? 0) > 28 ||
          (t.urban?.buildings.academy ?? 0) > 0 ||
          (t.urban?.buildings.library ?? 0) > 0),
      // renaissance: medieval base + renaissance techs + literate,
      // printing, questioning institutions — earned, never calendared
      !!nation && tribes.some((t) => renaissanceTechCount(t) >= 5) &&
        literacyAvg > 40 &&
        (has("advPrinting") || has("experimentalScience") ||
          has("advMath")) &&
        tribes.some((t) => (t.urban?.buildings.academy ?? 0) > 0 ||
          (t.urban?.buildings.library ?? 0) > 0 ||
          (t.urban?.buildings.institute ?? 0) > 0),
      // age of sail: ocean ships + compass + a genuinely known world +
      // overseas presence or repeated ocean voyages + foreign contacts
      !!nation && has("oceanSail") && has("compass") &&
        (civ.knownCells ?? 0) / (W * H) > 0.3 &&
        ((s.overseas ?? []).some((o) => o.alive &&
            o.motherCivId === civ.id) ||
          (s.ships ?? []).some((sh) => sh.civId === civ.id &&
            (sh.kind === "ocean" || sh.kind === "explorer") &&
            sh.voyages >= 3)) &&
        (civ.contactCivs ?? []).length >= 2,
    ];
    let target = 0;
    for (let i = 1; i <= 7; i++) {
      if (score >= (ERA_SCORE[i] as number) && gates[i]) target = i;
    }
    const current = civ.eraIdx ?? 0;
    if (target > current) {
      civ.eraIdx = target;
      if (!silent) {
        addEvent(s, "时代", `${civ.name}进入${ERAS[target]}`,
          `科技、生产力、人口、经济、文化与制度共同跨过门槛（综合${score.toFixed(0)}分），${civ.name}进入${ERAS[target]}。` +
          `${nation ? `${nation.name}的城市与律法是这一跃升的骨架。` : ""}周边文明开始传颂他们的名字。`,
          civ.id);
        addChronicle(s, "时代", `${civ.name}进入${ERAS[target]}`);
        const leader = members.find((p) => p.id === nation?.rulerId) ??
          members.sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0))[0];
        if (leader) {
          addDeed(leader, `${s.year}年带领${civ.name}进入${ERAS[target]}`);
          leader.fame = clamp((leader.fame ?? 0) + 9, 0, 100);
        }
      }
    } else if (target < current &&
        (score < (ERA_SCORE[current] as number) - 7 || !gates[current])) {
      civ.eraIdx = target;
      if (!silent) {
        addEvent(s, "时代", `${civ.name}倒退回${ERAS[target]}`,
          `灾难、制度崩溃或知识失传让${civ.name}的综合发展跌至${score.toFixed(0)}分，它从${ERAS[current]}倒退回${ERAS[target]}。废墟与传说提醒后人：文明并非单行道。`,
          civ.id);
        addChronicle(s, "时代", `${civ.name}倒退回${ERAS[target]}`);
      }
    }
    void r;
  }
}

// ---- historical figures: living evaluation & legacy ----
function tickFigures(s: WorldState, r: Rng) {
  for (const f of s.figures ?? []) {
    if (f.evaluation == null) f.evaluation = clamp(38 + f.fame * 0.55, 5, 97);
    const civ = s.civs.find((c) => c.id === f.civId);
    const nation = (s.states ?? []).find((n) => n.name === f.stateName);
    let drift = 0;
    if (nation && !nation.alive) drift -= 0.7; // fallen states dim their heroes
    if (civ && (civ.eraIdx ?? 0) >= 3) drift += 0.35; // later ages rediscover
    if (f.roleType === "哲学家" || f.roleType === "科学家") drift += 0.3;
    if (f.roleType === "君主" && nation && nation.satisfaction < 36) drift -= 0.5;
    const before = f.evaluation;
    f.evaluation = clamp(f.evaluation + drift + r.range(-0.5, 0.5), 3, 98);
    const band = (v: number) => v >= 78 ? "被后世奉为圣贤" : v >= 60 ? "备受推崇"
      : v >= 44 ? "评价中肯" : v >= 28 ? "争议渐起" : "多被批判";
    if (band(before) !== band(f.evaluation)) {
      f.evalNote = `${s.year}年，${band(f.evaluation)}`;
      if (r.chance(0.4)) {
        addEvent(s, "人物", `后世重新评价${f.name}`,
          `随着时代变迁，${f.title}${f.name}（${f.bornYear}–${f.diedYear ?? "?"}年）的历史评价发生变化：如今${band(f.evaluation)}。其思想与事迹仍在${f.tribeName}的后代中流传。`,
          f.civId);
      }
    }
  }
  // legacy: remembered figures keep teaching their home tribe
  for (const tribe of aliveTribes(s)) {
    const remembered = (s.figures ?? []).filter((f) =>
      f.tribeName === tribe.name && (f.evaluation ?? 0) > 58);
    if (remembered.length && tribe.culture) {
      tribe.culture.cohesion = clamp(tribe.culture.cohesion + 0.24, 5, 100);
      for (const def of ADV_TECH_DEFS) {
        const slot = tribe.advTechs?.[def.id];
        if (slot && slot.m < 22) slot.xp += remembered.length * 2.4;
      }
    }
  }
  // promote living notables into the archive before they are forgotten
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    const ruler = s.residents.find((p) => p.id === n.rulerId);
    if (ruler && (ruler.fame ?? 0) > 42 &&
        !(s.figures ?? []).some((f) => f.id === ruler.id)) {
      s.figures.push({
        id: ruler.id, name: ruler.name, house: ruler.house,
        tribeName: tribeById(s, ruler.tribeId ?? -1)?.name ?? "",
        civId: ruler.civId, bornYear: ruler.bornYear, diedYear: null,
        title: ruler.title ?? `${n.name}统治者`, job: ruler.job,
        deeds: [...(ruler.deeds ?? [])], fame: ruler.fame ?? 0,
        roleType: "君主", evaluation: clamp(40 + (ruler.fame ?? 0) * 0.5, 5, 97),
        evalNote: "在位期间的评价", stateName: n.name,
        achievements: [...(ruler.deeds ?? [])],
      });
    }
  }
  if ((s.figures ?? []).length > 140) {
    const sorted = [...s.figures].sort((a, b) =>
      (b.evaluation ?? 0) - (a.evaluation ?? 0));
    for (const old of sorted.slice(140)) {
      pushArchive(s, "人物", `${old.name}历史档案`,
        `${old.house}${old.name}（${old.bornYear}–${old.diedYear ?? "?"}年，${old.title}）的档案转入永久历史库。`,
        { civId: old.civId, residentId: old.id, entityKind: "figure",
          entityId: old.id, payload: JSON.stringify(old) });
    }
    s.figures = sorted.slice(0, 140);
  }
}

// ---- seasonal & yearly orchestration ----
function tickStateSeason(s: WorldState, r: Rng) {
  ensureStateLayer(s, r);
  for (const tribe of aliveTribes(s)) tickUrbanSeason(s, r, tribe);
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    // prune dead members, refresh headline numbers
    n.tribeIds = n.tribeIds.filter((id) => tribeById(s, id)?.alive);
    if (!n.tribeIds.length) {
      dissolveState(s, r, n, "成员部落全部消亡");
      continue;
    }
    if (!n.tribeIds.includes(n.capitalTribeId)) {
      const next = n.tribeIds.map((id) => tribeById(s, id))
        .filter((t): t is Tribe => !!t)
        .sort((a, b) => tribePopOf(tribeMembers(s, b.id)) -
          tribePopOf(tribeMembers(s, a.id)))[0] as Tribe;
      n.capitalTribeId = next.id;
      n.capitalName = next.cityName;
      addEvent(s, "国家", `${n.name}迁都${next.cityName}`,
        `旧都陷落或衰败，${n.name}的宫廷与档案迁往${next.cityName}。`, n.civId);
    }
    n.pop = n.tribeIds.reduce((a, id) =>
      a + tribePopOf(tribeMembers(s, id)), 0);
    n.landCells = n.tribeIds.reduce((a, id) =>
      a + (tribeById(s, id)?.landCells ?? 0), 0);
    const rulerAlive = s.residents.some((p) => p.id === n.rulerId &&
      p.tribeId != null && n.tribeIds.includes(p.tribeId));
    if (!rulerAlive) succession(s, r, n);
  }
}
function tickStateYear(s: WorldState, r: Rng) {
  ensureStateLayer(s, r);
  tickFormation(s, r);
  for (const n of [...(s.states ?? [])].filter((x) => x.alive)) {
    if (!n.alive) continue;
    appointOfficials(s, r, n, true);
    tickEconomy(s, r, n);
    tickLawsAndCourt(s, r, n);
    tickNationPolitics(s, r, n);
  }
  tickStateDiplomacy(s, r);
  tickFigures(s, r);
  // era judgement runs in tickYearBody after the empire layer
  // settlement building growth paid from the tribe store
  for (const tribe of aliveTribes(s)) {
    for (const st of tribe.settlements ?? []) {
      if (st.pop < 150 || r.chance(0.45)) continue;
      const want: BuildingKind = !st.buildings.market && (tribe.market ?? 0) > 30
        ? "market" : !st.buildings.housing ? "housing"
        : !st.buildings.granary && tribe.store.food > 500 ? "granary" : "housing";
      const def = BUILDING_DEFS[want];
      const afford = Object.entries(def.cost).every(([k, v]) =>
        tribe.store[k as ResourceKind] > (v as number) * 1.6);
      if (!afford || (st.buildings[want] ?? 0) >= 2) continue;
      for (const [k, v] of Object.entries(def.cost)) {
        tribe.store[k as ResourceKind] -= v as number;
      }
      st.buildings[want] = (st.buildings[want] ?? 0) + 1;
      if (r.chance(0.5)) {
        addEvent(s, "城市", `${st.name}建成${BUILDING_LABELS[want]}`,
          `${tribe.name}的聚落${st.name}（${CITY_TIER_LABELS[st.tier]}，约${Math.round(st.pop)}人）用运来的木石建成${BUILDING_LABELS[want]}。`,
          tribe.civId);
      }
    }
    updateUrban(s, tribe);
  }
}
