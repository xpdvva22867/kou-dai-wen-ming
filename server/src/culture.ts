// Religion / language / ideology layer.
//
// Deepens the tribal faith, totem and creator-legend systems into full
// religions with founders, doctrine, holy sites and believers; languages
// with script stages, dialects, official/lingua-franca/ancient/lost
// status; and idea movements that push law, politics and education.
// Everything here is caused by real residents, events and resources:
// founders and prophets are living residents, conversion flows along
// trade routes, borders, marriage and mission, and every effect lands on
// cohesion, diplomacy, satisfaction, research or law — never on text
// alone. Academia/works live in academia.ts, wonders/heritage in
// heritage.ts, permanent records in archive.ts.

import { pushArchive, type ArchiveIds } from "./archive";
import type {
  AdvTechDef, Nation, Resident, Tribe, WorldState,
} from "./sim";

export interface RngLike {
  next(): number;
  range(a: number, b: number): number;
  int(a: number, b: number): number;
  pick<T>(arr: readonly T[]): T;
  chance(p: number): boolean;
}

/** Callbacks into the core engine, supplied by sim.ts (keeps modules
 *  decoupled: this file never imports sim values). */
export interface SimCtx {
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
  advDefs: AdvTechDef[];
  advName(id: string): string;
  eraName(idx: number): string;
}

export const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, v));
export const r1 = (v: number) => Math.round(v * 10) / 10;
const W = 76;
export const distW = (ax: number, ay: number, bx: number, by: number) => {
  const d = Math.abs(ax - bx);
  return Math.hypot(Math.min(d, W - d), ay - by);
};

// ---------------- religions ----------------
export type ReligionKind = "nature" | "ancestor" | "poly" | "mono" | "atheist";
export const RELIGION_KIND_LABELS: Record<ReligionKind, string> = {
  nature: "自然崇拜", ancestor: "祖先崇拜", poly: "多神信仰",
  mono: "一神信仰", atheist: "无神思想",
};
export interface Religion {
  id: number; name: string; kind: ReligionKind;
  founderId: number | null; founderName: string;
  civId: number; tribeId: number;
  foundedYear: number; diedYear: number | null; alive: boolean;
  x: number; y: number; // birthplace
  doctrine: string; deities: string[]; symbol: string;
  holySite: { name: string; x: number; y: number };
  rituals: string[];
  parentId: number | null; mergedFrom: number[];
  reformLevel: number; tolerance: number; missionary: number;
  /** creator-interpretation: how this faith reads god interventions */
  creatorView: string;
  followers: number; peakFollowers: number;
  lowYears: number; history: string[];
}

// ---------------- languages ----------------
export type LanguageStatus =
  "living" | "official" | "lingua" | "ancient" | "lost" | "deciphered";
export const LANGUAGE_STATUS_LABELS: Record<LanguageStatus, string> = {
  living: "活语言", official: "官方语言", lingua: "通用语言",
  ancient: "古代语言", lost: "失传语言", deciphered: "已破译的古文字",
};
export const SCRIPT_LABELS = [
  "无文字（口传）", "象形符号", "表意文字", "音节文字", "成熟书写系统",
] as const;
export interface Language {
  id: number; name: string; parentId: number | null;
  civId: number; tribeId: number; foundedYear: number;
  scriptStage: number; // 0..4, see SCRIPT_LABELS
  status: LanguageStatus;
  speakers: number; loanwords: number;
  x: number; y: number;
  decipheredYear: number | null; decipheredByTribeId: number | null;
  note: string;
}

// ---------------- ideas ----------------
export type IdeaKind =
  "freedom" | "monarchy" | "equality" | "traditional" | "reform";
export const IDEA_LABELS: Record<IdeaKind, string> = {
  freedom: "自由思想", monarchy: "君权思想", equality: "平等思想",
  traditional: "传统主义", reform: "改革主义",
};
export interface Idea {
  id: number; kind: IdeaKind; name: string;
  founderId: number; founderName: string;
  civId: number; tribeId: number; foundedYear: number;
  cause: string; influence: number; alive: boolean;
  history: string[];
}

// ---------------- academia / works (academia.ts) ----------------
export interface EduState {
  literacy: number; // 0..100 share who can read/write
  schooling: number; // 0..100 children enrolled share
  academia: number; // 0..100 scholarly level
  researchFund: number; // goods/coins set aside this year
  teachers: number; scholars: number;
}
export interface ThoughtSchool {
  id: number; name: string; field: string;
  founderId: number; founderName: string;
  civId: number; tribeId: number; foundedYear: number;
  theory: string;
  status: "active" | "refuted" | "revised";
  adherents: number; influence: number;
  history: string[];
}
export interface ResearchProject {
  id: number; tribeId: number; civId: number;
  leaderId: number; leaderName: string;
  techId: string; techName: string;
  progress: number; needed: number;
  fundingSpent: number; startedYear: number;
  status: "active" | "done" | "failed" | "stalled";
  wrongTheory: boolean; note: string;
}
export type WorkKind =
  "myth" | "literature" | "epic" | "philosophy" | "history" | "medicine"
  | "science" | "painting" | "sculpture" | "architecture";
export const WORK_KIND_LABELS: Record<WorkKind, string> = {
  myth: "神话传说", literature: "文学著作", epic: "史诗与诗歌",
  philosophy: "哲学著作", history: "历史典籍", medicine: "医学典籍",
  science: "科学著作", painting: "绘画", sculpture: "雕塑",
  architecture: "建筑艺术",
};
export interface Work {
  id: number; title: string; kind: WorkKind;
  authorId: number; authorName: string;
  civId: number; tribeId: number; year: number;
  background: string; languageId: number | null;
  condition: number; // 0..100 preservation
  status: "kept" | "copied" | "lost" | "rediscovered";
  copies: number; influence: number;
  locationTribeIds: number[];
  history: string[];
}

// ---------------- wonders / heritage (heritage.ts) ----------------
export type WonderKind =
  "temple" | "tomb" | "palace" | "library" | "statue" | "observatory"
  | "wall" | "monument" | "irrigation";
export const WONDER_LABELS: Record<WonderKind, string> = {
  temple: "巨型神庙", tomb: "皇家陵墓", palace: "大型宫殿",
  library: "古代图书馆", statue: "巨型雕像", observatory: "天文观测建筑",
  wall: "巨型城墙", monument: "纪念碑", irrigation: "大型水利工程",
};
export type WonderPhase =
  "planning" | "gathering" | "building" | "done" | "ruined" | "repairing";
export const WONDER_PHASE_LABELS: Record<WonderPhase, string> = {
  planning: "立项规划", gathering: "筹集运输材料", building: "施工中",
  done: "已建成", ruined: "损毁/烂尾", repairing: "修复中",
};
export interface Wonder {
  id: number; kind: WonderKind; name: string;
  x: number; y: number;
  tribeId: number; civId: number; nationId: number | null;
  builderId: number | null; builderName: string;
  era: string; startedYear: number; completedYear: number | null;
  phase: WonderPhase; progress: number; needed: number;
  cost: Record<string, number>; paid: Record<string, number>;
  condition: number; culturalValue: number;
  religionId: number | null; ruinId: number | null;
  history: string[];
}
export interface Artifact {
  id: number; name: string; material: string;
  year: number; civId: number | null; condition: number;
  foundById: number | null; foundByName: string | null;
  foundYear: number | null;
}

// ---------------- shared helpers ----------------
export function dominantReligionId(tribe: Tribe): number | null {
  const shares = tribe.religionShares ?? {};
  let best: number | null = null, bestV = 0.08;
  for (const [k, v] of Object.entries(shares)) {
    if (v > bestV) { bestV = v; best = Number(k); }
  }
  return best;
}
export function religionById(s: WorldState, id: number | null | undefined) {
  if (id == null) return undefined;
  return (s.religions ?? []).find((x) => x.id === id);
}
export function languageById(s: WorldState, id: number | null | undefined) {
  if (id == null) return undefined;
  return (s.languages ?? []).find((x) => x.id === id);
}
function languageRoot(s: WorldState, lang: Language): number {
  let cur = lang, guard = 0;
  while (cur.parentId != null && guard++ < 24) {
    const parent = languageById(s, cur.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur.id;
}
/** 0 = same language, ~0.35 parent/child dialect, ~0.6 same family, 1 unrelated. */
export function languageDistance(
  s: WorldState, aId: number | null | undefined, bId: number | null | undefined,
): number {
  if (aId == null || bId == null) return 0.7;
  if (aId === bId) return 0;
  const a = languageById(s, aId), b = languageById(s, bId);
  if (!a || !b) return 0.7;
  if (a.parentId === b.id || b.parentId === a.id) return 0.35;
  if (languageRoot(s, a) === languageRoot(s, b)) return 0.6;
  return 1;
}
export function normalizeShares(tribe: Tribe) {
  const shares = tribe.religionShares ?? {};
  let total = 0;
  for (const [k, v] of Object.entries(shares)) {
    if (v < 0.004) delete shares[k];
    else total += v;
  }
  if (total > 1) {
    for (const k of Object.keys(shares)) shares[k] = (shares[k] as number) / total;
  }
  tribe.religionShares = shares;
}
function histPush(list: string[], text: string, cap = 14) {
  list.push(text);
  if (list.length > cap) list.splice(0, list.length - cap);
}
export { histPush };

function kindFromFaith(faith: string): ReligionKind {
  if (/祖先|先祖|亡灵/.test(faith)) return "ancestor";
  if (/造物主|唯一|天父|至高/.test(faith)) return "mono";
  if (/太阳|海神|大地|星辰|风|河|山|火|月/.test(faith)) return "nature";
  return "poly";
}
const DEITY_BY_KIND: Record<ReligionKind, string[]> = {
  nature: ["太阳与雨水之灵", "大地之母", "风与河流之神"],
  ancestor: ["历代先祖之灵", "开族长者之魂"],
  poly: ["天神", "地神", "战神", "丰饶女神"],
  mono: ["唯一的造物主"],
  atheist: [],
};
const RITUAL_BY_KIND: Record<ReligionKind, string[]> = {
  nature: ["春播祭", "望月仪式", "献上初果"],
  ancestor: ["祭祖夜话", "为亡者留一碗饭", "族谱诵读"],
  poly: ["神庙献祭", "节庆巡游", "神谕占卜"],
  mono: ["集体祈祷", "圣典诵读", "斋戒与施舍"],
  atheist: ["公开辩论", "观测记录会", "质疑仪式"],
};

/** Create a religion founded by a real resident. */
export function foundReligion(
  s: WorldState, ctx: SimCtx, tribe: Tribe, founder: Resident,
  kind: ReligionKind, name: string, cause: string,
  parentId: number | null = null,
): Religion {
  const culture = tribe.culture;
  const religion: Religion = {
    id: s.nextId++, name, kind,
    founderId: founder.id, founderName: founder.name,
    civId: tribe.civId, tribeId: tribe.id,
    foundedYear: s.year, diedYear: null, alive: true,
    x: tribe.x, y: tribe.y,
    doctrine: kind === "atheist"
      ? `世界由自然规律运转，神迹须经观察与记录验证；${culture?.values?.[0] ?? "求真"}高于盲从。`
      : kind === "mono"
        ? `万物出自同一位造物主之手，${culture?.totem ?? "图腾"}是祂留给${tribe.name}的记号；行善、守约、纪念神迹。`
        : kind === "ancestor"
          ? `先祖的灵魂仍守护着营地，${culture?.taboo ?? "禁忌"}不可违逆；子孙当铭记来处。`
          : kind === "nature"
            ? `自然有灵，${culture?.totem ?? "万物"}与人同呼吸；取之有度，祭之以诚。`
            : `诸神各司其职，${culture?.festival ?? "节庆"}时向众神献祭，祈求丰饶与胜利。`,
    deities: kind === "poly"
      ? [...DEITY_BY_KIND.poly, `${culture?.totem ?? "图腾"}之神`]
      : [...DEITY_BY_KIND[kind]],
    symbol: culture?.totem ?? "✦",
    holySite: { name: `${tribe.cityName}圣地`, x: tribe.x, y: tribe.y },
    rituals: [...RITUAL_BY_KIND[kind],
      ...(culture?.festival ? [culture.festival] : [])],
    parentId, mergedFrom: [],
    reformLevel: 0,
    tolerance: clamp(38 + (founder.pers?.loyal ?? 50) * 0.3 -
      (founder.pers?.ambitious ?? 50) * 0.18, 8, 92),
    missionary: clamp(18 + (founder.pers?.ambitious ?? 50) * 0.42 +
      (founder.pers?.curious ?? 50) * 0.2, 4, 92),
    creatorView: kind === "mono"
      ? `造物主以${culture?.totem ?? "图腾"}的形象注视着他们`
      : kind === "atheist"
        ? "所谓神迹多半是未被理解的自然现象"
        : `造物主是诸神之上沉默的长者，借${culture?.totem ?? "图腾"}传递征兆`,
    followers: 0, peakFollowers: 0, lowYears: 0,
    history: [`${s.year}年，${founder.name}在${tribe.cityName}创立：${cause}`],
  };
  s.religions.push(religion);
  founder.notable = true;
  if (!founder.title) founder.title = kind === "atheist" ? "无神思想家" : "先知";
  ctx.addDeed(founder, `${s.year}年创立${name}`);
  ctx.log(founder, `${s.year}年，我把多年的感悟讲给族人听，${name}由此诞生。`);
  if (!(s as unknown as { migratingCulture?: boolean }).migratingCulture) {
    ctx.addEvent(s, "宗教", `${name}在${tribe.name}诞生`,
    `${cause}。${founder.name}（${founder.traits.join("、")}）的讲述打动了族人，${RELIGION_KIND_LABELS[kind]}「${name}」以${tribe.cityName}为圣地，教义、仪式与象征（${religion.symbol}）开始成形。`,
    tribe.civId,
    { tribeId: tribe.id, residentId: founder.id, entityKind: "religion", entityId: religion.id });
  }
  return religion;
}

export function foundLanguage(
  s: WorldState, ctx: SimCtx, tribe: Tribe, name: string,
  parentId: number | null, note: string,
): Language {
  const writing = tribe.advTechs?.writing?.m ?? 0;
  const lang: Language = {
    id: s.nextId++, name, parentId,
    civId: tribe.civId, tribeId: tribe.id, foundedYear: s.year,
    scriptStage: writing >= 55 ? 3 : writing >= 22 ? 2
      : ctx.hasTech(tribe, "language") && (tribe.edu?.literacy ?? 0) > 6 ? 1 : 0,
    status: "living", speakers: 0, loanwords: 0,
    x: tribe.x, y: tribe.y,
    decipheredYear: null, decipheredByTribeId: null, note,
  };
  s.languages.push(lang);
  if ((s as unknown as { migratingCulture?: boolean }).migratingCulture) return lang;
  pushArchive(s, "语言", `${name}形成`,
    `${s.year}年，${tribe.name}的语言分化为「${name}」。${note}当前文字阶段：${SCRIPT_LABELS[lang.scriptStage]}。`,
    { civId: tribe.civId, tribeId: tribe.id, entityKind: "language", entityId: lang.id });
  return lang;
}

/** Migrate an old save into the culture layer in place. Religions and
 *  languages are seeded from the faith/language each tribe actually
 *  lives by, founded by its real leader (or eldest wise resident);
 *  education from standing schools and writing mastery. No works,
 *  wonders or ideas are invented for the past — they emerge from here. */
export function ensureCultureLayer(s: WorldState, ctx: SimCtx, r?: RngLike): boolean {
  if ((s.cultureVersion ?? 0) >= 1 && Array.isArray(s.religions)) {
    // keep per-entity fields present for tribes/residents born later
    for (const tribe of s.tribes ?? []) {
      if (!tribe.edu) tribe.edu = { literacy: 0, schooling: 0, academia: 0, researchFund: 0, teachers: 0, scholars: 0 };
      if (!tribe.religionShares) tribe.religionShares = {};
      if (!tribe.ideaShares) tribe.ideaShares = {};
    }
    return false;
  }
  s.religions = Array.isArray(s.religions) ? s.religions : [];
  s.languages = Array.isArray(s.languages) ? s.languages : [];
  s.works = Array.isArray(s.works) ? s.works : [];
  s.wonders = Array.isArray(s.wonders) ? s.wonders : [];
  s.thoughtSchools = Array.isArray(s.thoughtSchools) ? s.thoughtSchools : [];
  s.researchProjects = Array.isArray(s.researchProjects) ? s.researchProjects : [];
  s.ideas = Array.isArray(s.ideas) ? s.ideas : [];
  if (!Array.isArray(s.pendingArchive)) s.pendingArchive = [];
  if (!s.branchId) s.branchId = "main";
  if (!Array.isArray(s.powerHistory)) s.powerHistory = [];
  void r;
  (s as unknown as { migratingCulture?: boolean }).migratingCulture = true;
  try {
  const tribes = (s.tribes ?? []).filter((t) => t.alive);
  for (const tribe of tribes) {
    const members = ctx.members(s, tribe.id);
    const pop = ctx.popOf(members);
    const schools = tribe.urban?.buildings.school ?? 0;
    const writing = tribe.advTechs?.writing?.m ?? 0;
    tribe.edu = {
      literacy: clamp(writing * 0.42 + schools * 7 +
        (ctx.hasTech(tribe, "language") ? 3 : 0), 0, 88),
      schooling: clamp(schools * 26, 0, 92),
      academia: clamp((tribe.urban?.buildings.school ?? 0) * 9 +
        (tribe.urban?.buildings.temple ?? 0) * 3 + writing * 0.24, 0, 92),
      researchFund: 0,
      teachers: members.filter((p) => p.job === "scholar").length,
      scholars: members.filter((p) => p.job === "scholar").length,
    };
    tribe.ideaShares = tribe.ideaShares ?? {};
    // language from the tongue the tribe actually speaks
    const langName = (tribe.culture?.language ?? `${tribe.name}语`)
      .replace(/（含.*$/, "").replace(/·新方言$/, "语");
    let lang = s.languages.find((l) => l.name === langName && l.civId === tribe.civId);
    if (!lang) {
      const takenName = s.languages.some((l) => l.name === langName);
      lang = foundLanguage(s, ctx, tribe,
        takenName ? `${tribe.cityName}${langName}` : langName, null,
        `源自${tribe.name}自${tribe.foundedYear}年以来在${tribe.cityName}一带的生活与迁徙。`);
      lang.foundedYear = tribe.foundedYear;
    }
    tribe.languageId = lang.id;
    // religion from lived faith; same faith within a civ = same religion
    const faith = tribe.culture?.faith ?? "万物有灵";
    let religion = s.religions.find((x) => x.alive && x.civId === tribe.civId &&
      x.name === faith);
    if (!religion) {
      const founder = members.find((p) => p.id === tribe.leaderId) ??
        [...members].filter((p) => p.age >= 30)
          .sort((a, b) => (b.pers?.wise ?? 50) - (a.pers?.wise ?? 50))[0] ??
        members[0];
      if (founder) {
        const taken = s.religions.some((x) => x.alive && x.name === faith);
        religion = foundReligion(s, ctx, tribe, founder, kindFromFaith(faith),
          taken ? `${tribe.name}·${faith}` : faith,
          `${tribe.name}世代相传的${faith}在${tribe.cityName}的篝火旁凝聚成形`,
          null);
        religion.foundedYear = tribe.foundedYear;
        religion.history = [`${tribe.foundedYear}年前后，${faith}在${tribe.name}中成形，${founder.name}是其最早的讲述者之一`];
      }
    }
    tribe.religionShares = religion ? { [religion.id]: clamp(0.55 + (tribe.culture?.cohesion ?? 50) / 220, 0.5, 0.92) } : {};
    const domId = religion?.id ?? null;
    for (const p of members) {
      if (p.religionId === undefined) p.religionId = domId;
      if (p.literacy === undefined) {
        p.literacy = clamp((tribe.edu?.literacy ?? 0) *
          (p.job === "scholar" || p.job === "official" ? 2.4 : p.age < 13 ? 0.7 : 1) +
          ((p.id * 37) % 13), 0, 100);
      }
      if (p.schooling === undefined) p.schooling = p.age < 16 ? (tribe.edu?.schooling ?? 0) : 0;
      if ((p.fame ?? 0) >= 34 || p.id === tribe.leaderId) p.notable = true;
    }
    void pop;
  }
  // dead civilizations: their tongue survives only as ancient/lost script
  for (const civ of s.civs) {
    if (civ.alive) continue;
    if (!s.languages.some((l) => l.civId === civ.id)) {
      const deadTribe = (s.tribes ?? []).find((t) => t.civId === civ.id);
      const lang: Language = {
        id: s.nextId++, name: civ.language || `${civ.name}古语`, parentId: null,
        civId: civ.id, tribeId: deadTribe?.id ?? 0,
        foundedYear: civ.foundedYear,
        scriptStage: civ.inventions.includes("文字雏形") || civ.tech >= 26 ? 2 : 1,
        status: civ.tech >= 26 ? "ancient" : "lost",
        speakers: 0, loanwords: 0, x: civ.x, y: civ.y,
        decipheredYear: null, decipheredByTribeId: null,
        note: `${civ.name}灭亡于${civ.diedYear ?? "?"}年，其语言只留在遗迹与邻国的歌谣里。`,
      };
      s.languages.push(lang);
    }
  }
  for (const ruin of s.ruins ?? []) {
    if (ruin.condition === undefined) ruin.condition = ruin.discovered ? 62 : 78;
    if (!Array.isArray(ruin.artifacts)) ruin.artifacts = [];
    if (ruin.artifacts.length === 0 && ruin.originCivId == null) {
      const mats = ["铭文石板", "玉器", "青铜器", "壁画残片"];
      for (let i = 0; i < 3; i++) {
        ruin.artifacts.push({
          id: s.nextId++, name: `${ruin.name}${mats[i % mats.length]}`,
          material: mats[i % mats.length] as string,
          year: Math.max(1, s.year - 400 - i * 37), civId: null,
          condition: 44 + ((ruin.id * 17 + i * 23) % 44),
          foundById: null, foundByName: null, foundYear: null,
        });
      }
    }
    if (ruin.excavation === undefined) ruin.excavation = 0;
    if (ruin.originCivId === undefined) ruin.originCivId = null;
    if (!ruin.heritageKind) ruin.heritageKind = ruin.kind;
  }
  // nations: official faith/language from their dominant tribe
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    const cap = ctx.tribeById(s, n.capitalTribeId);
    if (n.officialReligionId === undefined) {
      n.officialReligionId = cap ? dominantReligionId(cap) : null;
    }
    if (!n.religiousPolicy) n.religiousPolicy = "共存";
    if (n.officialLanguageId === undefined) n.officialLanguageId = cap?.languageId ?? null;
    if (!n.ideaShares) n.ideaShares = {};
    if (n.educationFund === undefined) n.educationFund = 0;
  }
  s.cultureVersion = 1;
  return true;
  } finally {
    delete (s as unknown as { migratingCulture?: boolean }).migratingCulture;
  }
}

/** Creator interventions shake faith: each civilization reads the same
 *  act through its own religion. Called from godAction. */
export function godReligionShock(
  s: WorldState, ctx: SimCtx, civId: number, kind: string,
) {
  ensureCultureLayer(s, ctx);
  const benevolent = ["bless", "miracle", "grantTech", "grantWealth", "addPop", "peace"].includes(kind);
  for (const tribe of ctx.aliveTribes(s).filter((t) => t.civId === civId)) {
    tribe.religionShock = { kind, year: s.year, benevolent };
    const dom = religionById(s, dominantReligionId(tribe));
    if (dom) {
      histPush(dom.history,
        `${s.year}年，造物主的干预被${tribe.name}解读为：${benevolent ? "眷顾与赐福" : "警示与审判"}（${dom.creatorView}）`);
      if (dom.kind === "mono" && benevolent) {
        const shares = tribe.religionShares ?? (tribe.religionShares = {});
        shares[dom.id] = clamp((shares[dom.id] ?? 0) + 0.05, 0, 0.97);
      }
      if (!benevolent && (tribe.edu?.literacy ?? 0) > 34) {
        // literate doubters drift toward atheist thought after calamity
        const atheist = s.religions.find((x) => x.alive && x.kind === "atheist" &&
          x.civId === civId);
        if (atheist) {
          const shares = tribe.religionShares ?? (tribe.religionShares = {});
          shares[atheist.id] = clamp((shares[atheist.id] ?? 0) + 0.03, 0, 0.9);
        }
      }
      normalizeShares(tribe);
    }
  }
}

function prophetCandidate(members: Resident[], minWise = 62): Resident | undefined {
  return [...members]
    .filter((p) => p.age >= 24 && p.age <= 72 && p.n <= 2.2 &&
      (p.pers?.wise ?? 50) >= minWise && (p.pers?.curious ?? 50) >= 48)
    .sort((a, b) => ((b.pers?.wise ?? 0) + (b.fame ?? 0)) -
      ((a.pers?.wise ?? 0) + (a.fame ?? 0)))[0];
}

/** Yearly religion + language + ideology evolution. */
export function tickCultureYear(s: WorldState, r: RngLike, ctx: SimCtx) {
  ensureCultureLayer(s, ctx, r);
  const tribes = ctx.aliveTribes(s);
  const membersOf = new Map<number, Resident[]>();
  const popOf = new Map<number, number>();
  for (const t of tribes) {
    const m = ctx.members(s, t.id);
    membersOf.set(t.id, m);
    popOf.set(t.id, ctx.popOf(m));
  }

  // new tribes (splits/migration) inherit faith & tongue from their kin
  for (const tribe of tribes) {
    if (!tribe.languageId) {
      const parent = tribe.parentTribeId ? ctx.tribeById(s, tribe.parentTribeId) : undefined;
      const kin = parent?.languageId ? parent
        : tribes.find((t) => t.civId === tribe.civId && t.languageId);
      if (kin?.languageId) {
        tribe.languageId = kin.languageId;
        if (!Object.keys(tribe.religionShares ?? {}).length && kin.religionShares) {
          tribe.religionShares = { ...kin.religionShares };
        }
      } else {
        const lang = foundLanguage(s, ctx, tribe,
          (tribe.culture?.language ?? `${tribe.name}语`).replace(/（含.*$/, ""),
          null, `${tribe.name}在${tribe.cityName}一带形成自己的语言。`);
        tribe.languageId = lang.id;
      }
    }
    if (!Object.keys(tribe.religionShares ?? {}).length) {
      const kin = tribes.find((t) => t.civId === tribe.civId && t.id !== tribe.id &&
        Object.keys(t.religionShares ?? {}).length);
      if (kin?.religionShares) tribe.religionShares = { ...kin.religionShares };
    }
  }

  // ---- birth of new religions from lived experience ----
  for (const tribe of tribes) {
    const members = membersOf.get(tribe.id) ?? [];
    const pop = popOf.get(tribe.id) ?? 0;
    if (pop < 60) continue;
    const shock = tribe.religionShock;
    const recentShock = shock && s.year - shock.year <= 3;
    const hazard = tribe.envFx?.hazard;
    const famine = s.seasonCount - (tribe.lastFamineSeason ?? -999) <= 8;
    const literacy = tribe.edu?.literacy ?? 0;
    const hasAtheist = s.religions.some((x) => x.alive && x.kind === "atheist" &&
      x.civId === tribe.civId);
    const civReligions = s.religions.filter((x) => x.alive && x.civId === tribe.civId).length;
    let kind: ReligionKind | null = null;
    let cause = "";
    if (recentShock && shock?.benevolent && civReligions < 4 &&
        !s.religions.some((x) => x.alive && x.kind === "mono" && x.civId === tribe.civId) &&
        r.chance(0.16)) {
      kind = "mono";
      cause = `造物主的神迹之后，${tribe.name}中有人宣称：诸神之上只有一位造物主，${tribe.culture?.totem ?? "图腾"}正是祂的记号`;
    } else if (literacy > 30 && ctx.hasAdv(tribe, "philosophy", 18) && !hasAtheist &&
        (recentShock && !shock?.benevolent || (tribe.inequality ?? 0) > 0.4) &&
        r.chance(0.1)) {
      kind = "atheist";
      cause = `灾难与不公让${tribe.name}的学者开始质疑：若神明存在，为何沉默？他们转向观察与记录`;
    } else if ((hazard || famine) && civReligions < 3 && r.chance(0.05)) {
      kind = hazard === "epidemic" ? "ancestor" : "nature";
      cause = kind === "ancestor"
        ? `疾病夺走太多亲人，${tribe.name}开始夜夜呼唤先祖之名求庇护`
        : `${hazard ? "天灾" : "饥荒"}之后，${tribe.name}把敬畏投向自然本身`;
    } else if ((tribe.urban?.buildings.temple ?? 0) > 0 && civReligions < 3 &&
        pop > 340 && r.chance(0.03)) {
      kind = "poly";
      cause = `${tribe.cityName}的神庙香火日盛，祭司们为天、地、战争与丰饶各立神位`;
    }
    if (kind) {
      const founder = prophetCandidate(members, kind === "atheist" ? 68 : 58);
      if (founder) {
        const base = tribe.culture?.totem ?? tribe.name.slice(0, 2);
        const name = kind === "mono" ? `${base}一神教`
          : kind === "atheist" ? `${tribe.cityName}求真学派`
          : kind === "ancestor" ? `${tribe.name.slice(0, 2)}祖灵信仰`
          : kind === "nature" ? `${base}自然崇拜`
          : `${tribe.cityName}众神信仰`;
        if (!s.religions.some((x) => x.alive && x.name === name)) {
          const rel = foundReligion(s, ctx, tribe, founder, kind, name, cause);
          const shares = tribe.religionShares ?? (tribe.religionShares = {});
          shares[rel.id] = 0.07 + (founder.fame ?? 0) / 900;
          normalizeShares(tribe);
        }
      }
    }
    if (shock && s.year - shock.year > 6) tribe.religionShock = undefined;
  }

  // ---- spread along borders, trade routes and mission ----
  const priestCounts = new Map<number, number>();
  for (const t of tribes) {
    priestCounts.set(t.id, (membersOf.get(t.id) ?? [])
      .filter((p) => p.job === "priest").length);
  }
  const routePairs = new Set<string>();
  for (const rt of s.routes ?? []) routePairs.add(`${Math.min(rt.a, rt.b)}-${Math.max(rt.a, rt.b)}`);
  for (let i = 0; i < tribes.length; i++) {
    for (let j = i + 1; j < tribes.length; j++) {
      const a = tribes[i] as Tribe, b = tribes[j] as Tribe;
      const dist = distW(a.x, a.y, b.x, b.y);
      const traded = routePairs.has(`${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`);
      if (dist > 17 && !traded) continue;
      const contact = clamp((17 - dist) / 17, 0, 1) * 0.5 + (traded ? 0.55 : 0);
      if (contact <= 0.05) continue;
      const langDist = languageDistance(s, a.languageId, b.languageId);
      const flow = contact * (1 - langDist * 0.42);
      for (const [host, source] of [[a, b], [b, a]] as [Tribe, Tribe][]) {
        const srcDom = dominantReligionId(source);
        if (srcDom == null) continue;
        const rel = religionById(s, srcDom);
        if (!rel?.alive) continue;
        const hostShares = host.religionShares ?? (host.religionShares = {});
        const current = hostShares[srcDom] ?? 0;
        const priests = priestCounts.get(source.id) ?? 0;
        const nation = ctx.nationOf(s, host);
        const suppressed = nation?.religiousPolicy === "压制异教" &&
          nation.officialReligionId != null && nation.officialReligionId !== srcDom;
        const resistance = clamp((host.culture?.cohesion ?? 50) / 130 +
          (suppressed ? 0.55 : 0) - rel.tolerance / 260, 0.08, 1.2);
        const gain = flow * (rel.missionary / 100) * 0.016 *
          (1 + priests * 0.22) * (1 - current) / resistance;
        if (gain > 0.0006) {
          hostShares[srcDom] = clamp(current + gain, 0, 0.96);
          if (current < 0.05 && (hostShares[srcDom] ?? 0) >= 0.05) {
            ctx.addEvent(s, "宗教", `${rel.name}传入${host.name}`,
              `商队、通婚与传教者把${rel.name}带到${host.cityName}。起初只有几户人家在${host.culture?.festival ?? "节庆"}之外另设祭坛，如今信徒已成气候。`,
              host.civId, { tribeId: host.id, entityKind: "religion", entityId: rel.id });
            histPush(rel.history, `${s.year}年传入${host.name}（${host.cityName}）`);
          }
        }
        // loanwords travel with goods and spouses
        const hostLang = languageById(s, host.languageId);
        if (hostLang && langDist > 0.3 && r.chance(flow * 0.3)) {
          hostLang.loanwords += 1;
        }
      }
    }
  }

  // ---- per-tribe religious life: cohesion, schism, reform, fusion ----
  for (const tribe of tribes) {
    normalizeShares(tribe);
    const shares = tribe.religionShares ?? {};
    const domId = dominantReligionId(tribe);
    const dom = religionById(s, domId);
    const domShare = domId != null ? (shares[domId] ?? 0) : 0;
    const diversity = Object.values(shares).filter((v) => v > 0.12).length;
    if (tribe.culture) {
      const templeBoost = (tribe.urban?.buildings.temple ?? 0) * 0.22;
      tribe.culture.cohesion = clamp(tribe.culture.cohesion +
        (domShare - 0.45) * 1.5 + templeBoost -
        (diversity >= 3 ? 0.35 : 0), 5, 100);
    }
    if (dom) {
      tribe.morale = clamp(tribe.morale + (domShare - 0.4) * 1.1, 0, 100);
      if (tribe.culture && domShare > 0.5) tribe.culture.faith = dom.name;
    }
    const members = membersOf.get(tribe.id) ?? [];
    // schism: a confident, drifting tribe re-reads the doctrine its own way
    if (dom && domShare > 0.42 && (tribe.cultureDrift ?? 0) > 62 &&
        (popOf.get(tribe.id) ?? 0) > 260 && r.chance(0.02)) {
      const founder = prophetCandidate(members, 60) ??
        members.find((p) => p.job === "priest" && p.age >= 28);
      if (founder) {
        const branch = foundReligion(s, ctx, tribe, founder, dom.kind,
          dom.name.length > 7 ? `${tribe.cityName}支派` : `${tribe.cityName}${dom.name}支派`,
          `${tribe.name}与${dom.name}的母会渐行渐远，${founder.name}宣称教义应在${tribe.cityName}按本地习俗重新诠释`,
          dom.id);
        branch.doctrine = `${dom.doctrine}（${tribe.cityName}支派强调${tribe.culture?.values?.[0] ?? "本地传统"}，与母会产生分歧。）`;
        branch.tolerance = clamp(dom.tolerance + r.range(-14, 14), 5, 95);
        shares[branch.id] = domShare * 0.46;
        shares[dom.id] = domShare * 0.54;
        normalizeShares(tribe);
        histPush(dom.history, `${s.year}年，${branch.name}自${dom.name}分裂而出`);
      }
    }
    // reform: literate clergy rewrite doctrine
    if (dom && (tribe.edu?.literacy ?? 0) > 24 && ctx.hasAdv(tribe, "writing", 20) &&
        r.chance(0.05)) {
      const reformer = members.find((p) =>
        (p.job === "priest" || p.job === "philosopher" || p.job === "scholar") &&
        p.age >= 30 && (p.pers?.wise ?? 50) > 62);
      if (reformer) {
        dom.reformLevel++;
        dom.tolerance = clamp(dom.tolerance + r.range(-6, 12), 5, 96);
        dom.missionary = clamp(dom.missionary + r.range(-8, 10), 3, 96);
        histPush(dom.history,
          `${s.year}年，${reformer.name}推动教义改革（第${dom.reformLevel}次），宽容度${Math.round(dom.tolerance)}`);
        ctx.addEvent(s, "宗教", `${dom.name}发生教义改革`,
          `${reformer.name}在${tribe.cityName}重释经典：${dom.tolerance > 55 ? "异教徒亦可同席而坐" : "教义须更严整地守护"}。改革在信徒中激起争论，也让${dom.name}焕发新生。`,
          tribe.civId, { tribeId: tribe.id, residentId: reformer.id, entityKind: "religion", entityId: dom.id });
        reformer.fame = clamp((reformer.fame ?? 0) + 7, 0, 100);
        reformer.notable = true;
      }
    }
    // fusion: two faiths sharing one camp for generations merge
    const strong = Object.entries(shares).filter(([, v]) => v > 0.24)
      .sort((x, y) => y[1] - x[1]);
    if (strong.length >= 2 && r.chance(0.012)) {
      const [idA, shareA] = strong[0] as [string, number];
      const [idB, shareB] = strong[1] as [string, number];
      const relA = religionById(s, Number(idA)), relB = religionById(s, Number(idB));
      const founder = prophetCandidate(members, 58);
      if (relA?.alive && relB?.alive && founder &&
          relA.kind !== "atheist" && relB.kind !== "atheist") {
        const merged = foundReligion(s, ctx, tribe, founder,
          relA.kind === "mono" || relB.kind === "mono" ? "mono" : "poly",
          `${tribe.cityName}合流教`,
          `${tribe.name}的祭坛上两种象征并置多年，${founder.name}将两套仪式编成一部`,
          relA.id);
        merged.mergedFrom = [relA.id, relB.id];
        merged.deities = [...new Set([...relA.deities, ...relB.deities])].slice(0, 7);
        shares[merged.id] = (shareA + shareB) * 0.82;
        shares[relA.id] = shareA * 0.18;
        shares[relB.id] = shareB * 0.18;
        normalizeShares(tribe);
        histPush(relA.history, `${s.year}年在${tribe.name}与${relB.name}融合`);
        histPush(relB.history, `${s.year}年在${tribe.name}与${relA.name}融合`);
      }
    }
    // residents' personal faith follows the camp, slowly
    for (const p of members) {
      if (p.religionId == null || !religionById(s, p.religionId)?.alive) {
        p.religionId = domId;
      } else if (domId != null && p.religionId !== domId && r.chance(domShare * 0.05)) {
        p.religionId = domId;
      }
    }
  }

  // ---- followers, decline, death ----
  for (const rel of s.religions) {
    if (!rel.alive) continue;
    let followers = 0;
    for (const tribe of tribes) {
      followers += (popOf.get(tribe.id) ?? 0) *
        (tribe.religionShares?.[rel.id] ?? 0);
    }
    rel.followers = Math.round(followers);
    rel.peakFollowers = Math.max(rel.peakFollowers, rel.followers);
    if (rel.followers < 14) rel.lowYears++; else rel.lowYears = 0;
    if (rel.lowYears >= 6 && s.year - rel.foundedYear > 12) {
      rel.alive = false;
      rel.diedYear = s.year;
      histPush(rel.history, `${s.year}年，最后的信徒离世或改宗，${rel.name}消亡`);
      ctx.addEvent(s, "宗教", `${rel.name}消亡了`,
        `曾有${rel.peakFollowers}名信徒的${rel.name}（${rel.foundedYear}年由${rel.founderName}创立）走到了尽头。圣地${rel.holySite.name}的祭坛蒙尘，只剩歌谣里还留着它的名字。`,
        rel.civId, { entityKind: "religion", entityId: rel.id });
      pushArchive(s, "宗教", `${rel.name}消亡`,
        `${rel.name}（${rel.foundedYear}–${s.year}年，创始人${rel.founderName}，鼎盛时${rel.peakFollowers}名信徒）消亡。教义：${rel.doctrine}`,
        { civId: rel.civId, entityKind: "religion", entityId: rel.id,
          payload: JSON.stringify(rel) });
      for (const tribe of tribes) {
        if (tribe.religionShares) delete tribe.religionShares[rel.id];
        normalizeShares(tribe);
      }
    }
  }
  // bounded living record: dead religions beyond the recent 60 live on in
  // the permanent archive (full payload was archived at death).
  const deadReligions = s.religions.filter((x) => !x.alive);
  if (deadReligions.length > 60) {
    const keep = new Set(deadReligions.slice(-60).map((x) => x.id));
    s.religions = s.religions.filter((x) => x.alive || keep.has(x.id));
  }

  // ---- nations: official faith & policy ----
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    const memberTribes = n.tribeIds.map((id) => ctx.tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive);
    if (!memberTribes.length) continue;
    const totals = new Map<number, number>();
    let totalPop = 0;
    for (const t of memberTribes) {
      const pop = popOf.get(t.id) ?? 0;
      totalPop += pop;
      for (const [k, v] of Object.entries(t.religionShares ?? {})) {
        totals.set(Number(k), (totals.get(Number(k)) ?? 0) + pop * v);
      }
    }
    const [topId, topFollowers] = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const topShare = totalPop > 0 ? topFollowers / totalPop : 0;
    const ruler = s.residents.find((p) => p.id === n.rulerId);
    if (topId != null && topShare > 0.42 && n.officialReligionId !== topId &&
        r.chance(0.24)) {
      const rel = religionById(s, topId);
      n.officialReligionId = topId;
      n.religiousPolicy = (ruler?.pers?.loyal ?? 50) > 66 && topShare > 0.6
        ? "国教" : (ruler?.pers?.ambitious ?? 50) > 72 && topShare > 0.55
        ? "压制异教" : "共存";
      if (rel) {
        ctx.addEvent(s, "宗教", `${n.name}确立${rel.name}为官方信仰`,
          `${rel.name}的信徒已占${n.name}人口的${Math.round(topShare * 100)}%。${n.rulerName}宣布${n.religiousPolicy === "共存" ? "官方尊崇此教，同时允许多种信仰共存" : n.religiousPolicy === "国教" ? "立为国教，祭祀与历法皆从其制" : "独尊此教，异教祭坛被勒令关闭"}。`,
          n.civId, { nationId: n.id, entityKind: "religion", entityId: rel.id });
        histPush(rel.history, `${s.year}年被${n.name}确立为官方信仰（${n.religiousPolicy}）`);
      }
    }
    // policy effects on stability / satisfaction / minority unrest
    if (n.officialReligionId != null) {
      const officialShare = totalPop > 0
        ? (totals.get(n.officialReligionId) ?? 0) / totalPop : 0;
      if (n.religiousPolicy === "国教") {
        n.legitimacy = clamp(n.legitimacy + officialShare * 0.9 - 0.3, 0, 100);
        n.satisfaction = clamp(n.satisfaction + (officialShare - 0.5) * 0.8, 0, 100);
      } else if (n.religiousPolicy === "压制异教") {
        n.legitimacy = clamp(n.legitimacy + 0.4, 0, 100);
        n.satisfaction = clamp(n.satisfaction - (1 - officialShare) * 2.2, 0, 100);
        for (const t of memberTribes) {
          const minority = 1 - (t.religionShares?.[n.officialReligionId] ?? 0);
          t.unrest = clamp((t.unrest ?? 30) + minority * 2.4, 0, 100);
        }
      } else {
        n.satisfaction = clamp(n.satisfaction + 0.35, 0, 100);
        n.stability = clamp(n.stability + 0.25, 0, 100);
      }
    }
    // official language follows the capital, lingua franca follows trade
    const cap = ctx.tribeById(s, n.capitalTribeId);
    if (cap?.languageId && n.officialLanguageId !== cap.languageId && r.chance(0.2)) {
      n.officialLanguageId = cap.languageId;
      const lang = languageById(s, cap.languageId);
      if (lang && lang.status === "living") lang.status = "official";
    }
  }

  tickLanguages(s, r, ctx, tribes, popOf);
  tickIdeas(s, r, ctx, tribes, membersOf, popOf);
}

function tickLanguages(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
  popOf: Map<number, number>,
) {
  // speakers & status
  for (const lang of s.languages) {
    lang.speakers = Math.round(tribes
      .filter((t) => t.languageId === lang.id)
      .reduce((a, t) => a + (popOf.get(t.id) ?? 0), 0));
  }
  const tradeSpeakers = new Map<number, number>();
  for (const rt of s.routes ?? []) {
    for (const tid of [rt.a, rt.b]) {
      const t = ctx.tribeById(s, tid);
      if (t?.languageId) {
        tradeSpeakers.set(t.languageId,
          (tradeSpeakers.get(t.languageId) ?? 0) + rt.vol);
      }
    }
  }
  const lingua = [...tradeSpeakers.entries()].sort((a, b) => b[1] - a[1])[0];
  for (const lang of s.languages) {
    if (lang.speakers > 0) {
      if (lingua && lingua[0] === lang.id && lingua[1] > 900 &&
          lang.status !== "official") {
        if (lang.status !== "lingua") {
          lang.status = "lingua";
          ctx.addEvent(s, "语言", `${lang.name}成为商路通用语言`,
            `从集市到港口，商人们用${lang.name}讨价还价。掌握它的人在贸易与外交中占尽先机。`,
            lang.civId, { entityKind: "language", entityId: lang.id });
        }
      } else if (lang.status === "lingua" || lang.status === "ancient" ||
          lang.status === "lost") {
        lang.status = "living";
      }
    } else if (lang.status === "living" || lang.status === "official" ||
        lang.status === "lingua") {
      lang.status = lang.scriptStage >= 2 ? "ancient" : "lost";
      ctx.addEvent(s, "语言", `${lang.name}不再有人言说`,
        `最后的使用者离去，${lang.name}成为${lang.status === "ancient" ? "只存于铭文与典籍的古代语言，等待后世破译" : "失传的语言，只剩地名里的一点回声"}。`,
        lang.civId, { entityKind: "language", entityId: lang.id });
      pushArchive(s, "语言", `${lang.name}成为${LANGUAGE_STATUS_LABELS[lang.status]}`,
        `${lang.name}（${lang.foundedYear}年形成，文字阶段${SCRIPT_LABELS[lang.scriptStage]}）失去全部使用者。${lang.note}`,
        { civId: lang.civId, entityKind: "language", entityId: lang.id,
          payload: JSON.stringify(lang) });
    }
  }
  // script evolution: pictograph -> ideograph -> syllabary -> mature
  for (const tribe of tribes) {
    const lang = languageById(s, tribe.languageId);
    if (!lang || lang.scriptStage >= 4) continue;
    const writing = tribe.advTechs?.writing?.m ?? 0;
    const literacy = tribe.edu?.literacy ?? 0;
    const works = (s.works ?? []).filter((w) => w.languageId === lang.id &&
      w.status !== "lost").length;
    const target = writing >= 72 && literacy > 34 ? 4
      : writing >= 48 && literacy > 16 ? 3
      : writing >= 22 ? 2
      : ctx.hasTech(tribe, "language") && literacy > 5 ? 1 : 0;
    if (target > lang.scriptStage && r.chance(0.3)) {
      lang.scriptStage++;
      ctx.addEvent(s, "语言", `${lang.name}的文字演进为${SCRIPT_LABELS[lang.scriptStage]}`,
        `${tribe.name}的书吏与学者不断简化和规范符号，${lang.name}从${SCRIPT_LABELS[lang.scriptStage - 1]}演进为${SCRIPT_LABELS[lang.scriptStage]}。法律、账目、史诗与教义自此能被更准确地记录。`,
        tribe.civId, { tribeId: tribe.id, entityKind: "language", entityId: lang.id });
      void works;
    }
    // dialect split: isolation + drift breeds a new tongue
    if ((tribe.cultureDrift ?? 0) > 42 && (popOf.get(tribe.id) ?? 0) > 200 &&
        r.chance(0.06)) {
      const parent = lang;
      const name = `${tribe.cityName}${parent.name.replace(/语.*$/, "")}方言语`;
      if (!s.languages.some((l) => l.name === name && l.speakers > 0)) {
        const child = foundLanguage(s, ctx, tribe, name, parent.id,
          `与${parent.name}分离多年，${tribe.name}的口音、用词与歌谣在${tribe.cityName}一带自成一派。`);
        child.scriptStage = parent.scriptStage;
        tribe.languageId = child.id;
        if (tribe.culture) tribe.culture.language = name;
        ctx.addEvent(s, "语言", `${name}自${parent.name}分化而出`,
          `几代人过去，${tribe.name}的孩子已经听不太懂母族的话。${name}成为他们自己的语言，贸易与外交中开始需要通译。`,
          tribe.civId, { tribeId: tribe.id, entityKind: "language", entityId: child.id });
      }
    }
    // shared lingua franca eases the market
    if (lingua && tribe.languageId !== lingua[0] &&
        languageDistance(s, tribe.languageId, lingua[0]) < 0.65) {
      tribe.market = clamp((tribe.market ?? 0) + 0.12, 0, 100);
    }
  }
  // bounded record: long-lost languages beyond the recent 80 are archived
  const lost = s.languages.filter((l) => l.speakers === 0 &&
    (l.status === "lost" || l.status === "ancient"));
  if (lost.length > 80) {
    const keep = new Set(lost.slice(-80).map((l) => l.id));
    s.languages = s.languages.filter((l) => l.speakers > 0 || keep.has(l.id) ||
      l.status === "deciphered");
  }
}

function tickIdeas(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
  membersOf: Map<number, Resident[]>, popOf: Map<number, number>,
) {
  // emergence from real social contradictions
  for (const tribe of tribes) {
    const pop = popOf.get(tribe.id) ?? 0;
    if (pop < 150) continue;
    const literacy = tribe.edu?.literacy ?? 0;
    const inequality = tribe.inequality ?? 0;
    const nation = ctx.nationOf(s, tribe);
    const candidates: [IdeaKind, number, string][] = [
      ["equality", inequality > 0.33 && literacy > 8 ? 0.055 : 0,
        `财富差距拉大，${tribe.name}的穷人开始追问：为何篝火旁的位置生来不同`],
      ["freedom", literacy > 22 && (nation?.religiousPolicy === "压制异教" ||
        (tribe.unrest ?? 0) > 52) ? 0.045 : 0,
        `压制与动荡之中，${tribe.name}有人写下：思想不应被锁链束缚`],
      ["reform", (tribe.edu?.academia ?? 0) > 26 && literacy > 16 ? 0.04 : 0,
        `学者与书吏在${tribe.cityName}讨论：旧制度跟不上新城市`],
      ["monarchy", nation && (nation.polity === "monarchy" ||
        tribe.gov === "hereditary") && pop > 320 ? 0.035 : 0,
        `王权日盛，宫廷文人论证君主乃秩序的源头`],
      ["traditional", tribe.envFx?.hazard || (tribe.unrest ?? 0) > 58 ? 0.04 : 0,
        `灾难与动荡让${tribe.name}回望祖先：旧规矩才是护身符`],
    ];
    for (const [kind, p, cause] of candidates) {
      if (p <= 0 || !r.chance(p)) continue;
      if (s.ideas.some((x) => x.alive && x.kind === kind && x.civId === tribe.civId)) continue;
      const founder = [...(membersOf.get(tribe.id) ?? [])]
        .filter((x) => x.age >= 24 && x.age <= 70 &&
          ["philosopher", "scholar", "teacher", "priest", "elder", "official", "scribe"]
            .includes(x.job) && (x.pers?.wise ?? 50) > 58)
        .sort((a, b) => (b.pers?.wise ?? 0) + (b.fame ?? 0) -
          ((a.pers?.wise ?? 0) + (a.fame ?? 0)))[0];
      if (!founder) continue;
      const idea: Idea = {
        id: s.nextId++, kind,
        name: `${founder.name}${IDEA_LABELS[kind]}`,
        founderId: founder.id, founderName: founder.name,
        civId: tribe.civId, tribeId: tribe.id, foundedYear: s.year,
        cause, influence: 6 + (founder.fame ?? 0) * 0.2, alive: true,
        history: [`${s.year}年，${founder.name}在${tribe.cityName}提出：${cause}`],
      };
      s.ideas.push(idea);
      founder.notable = true;
      if (!founder.title) founder.title = "思想家";
      ctx.addDeed(founder, `${s.year}年提出${IDEA_LABELS[kind]}`);
      const shares = tribe.ideaShares ?? (tribe.ideaShares = {});
      shares[kind] = clamp((shares[kind] ?? 0) + 0.06, 0, 0.9);
      ctx.addEvent(s, "思想", `${IDEA_LABELS[kind]}在${tribe.name}兴起`,
        `${cause}。${founder.name}的言论经学派、著作与市集流传，${IDEA_LABELS[kind]}开始改变人们对秩序的想象。`,
        tribe.civId, { tribeId: tribe.id, residentId: founder.id, entityKind: "idea", entityId: idea.id });
      break;
    }
  }
  // spread & drift of idea shares inside tribes
  for (const tribe of tribes) {
    const shares = tribe.ideaShares ?? (tribe.ideaShares = {});
    const literacy = tribe.edu?.literacy ?? 0;
    const worksInfluence = (s.works ?? [])
      .filter((w) => w.locationTribeIds.includes(tribe.id) && w.status !== "lost")
      .reduce((a, w) => a + w.influence, 0);
    const drivers: Record<IdeaKind, number> = {
      equality: ((tribe.inequality ?? 0) - 0.3) / 26 + literacy / 6000,
      freedom: literacy / 4200 + ((tribe.unrest ?? 30) - 40) / 1400,
      reform: (tribe.edu?.academia ?? 0) / 3800 + worksInfluence / 26000,
      monarchy: (tribe.gov === "hereditary" ? 0.006 : -0.001) +
        (ctx.nationOf(s, tribe)?.polity === "monarchy" ? 0.005 : 0),
      traditional: (tribe.culture?.cohesion ?? 50) / 9000 +
        (tribe.envFx?.hazard ? 0.008 : -0.0012),
    };
    for (const kind of Object.keys(drivers) as IdeaKind[]) {
      if (shares[kind] === undefined && drivers[kind] <= 0.002) continue;
      shares[kind] = clamp((shares[kind] ?? 0) + drivers[kind] +
        r.range(-0.002, 0.002), 0, 0.92);
      if ((shares[kind] ?? 0) < 0.01) delete shares[kind];
    }
    // neighbour/trade diffusion
    for (const other of tribes) {
      if (other.id === tribe.id) continue;
      if (distW(tribe.x, tribe.y, other.x, other.y) > 14) continue;
      for (const [kind, v] of Object.entries(other.ideaShares ?? {})) {
        const cur = shares[kind] ?? 0;
        if (v > cur + 0.18 && r.chance(0.24)) {
          shares[kind] = clamp(cur + (v - cur) * 0.05 *
            (1 - languageDistance(s, tribe.languageId, other.languageId) * 0.4), 0, 0.92);
        }
      }
    }
  }
  for (const idea of s.ideas) {
    if (!idea.alive) continue;
    const reach = tribes.filter((t) => t.civId === idea.civId)
      .reduce((a, t) => a + (t.ideaShares?.[idea.kind] ?? 0) * (popOf.get(t.id) ?? 0), 0);
    idea.influence = clamp(idea.influence * 0.94 + reach / 42, 0, 100);
    if (idea.influence < 1.2 && s.year - idea.foundedYear > 30) {
      idea.alive = false;
      histPush(idea.history, `${s.year}年，${idea.name}的影响消退，沉入故纸堆`);
      pushArchive(s, "思想", `${idea.name}消退`,
        `${idea.name}（${idea.foundedYear}年由${idea.founderName}提出）的影响消退。${idea.cause}。`,
        { civId: idea.civId, entityKind: "idea", entityId: idea.id,
          payload: JSON.stringify(idea) });
    }
  }
  const deadIdeas = s.ideas.filter((x) => !x.alive);
  if (deadIdeas.length > 40) {
    const keep = new Set(deadIdeas.slice(-40).map((x) => x.id));
    s.ideas = s.ideas.filter((x) => x.alive || keep.has(x.id));
  }

  // ---- ideas move nations: law, tax, education, legitimacy ----
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    const memberTribes = n.tribeIds.map((id) => ctx.tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive);
    const totalPop = memberTribes.reduce((a, t) => a + (popOf.get(t.id) ?? 0), 0);
    if (!totalPop) continue;
    const share = (kind: IdeaKind) => memberTribes.reduce((a, t) =>
      a + (t.ideaShares?.[kind] ?? 0) * (popOf.get(t.id) ?? 0), 0) / totalPop;
    n.ideaShares = {
      freedom: share("freedom"), monarchy: share("monarchy"),
      equality: share("equality"), traditional: share("traditional"),
      reform: share("reform"),
    };
    const ruler = s.residents.find((p) => p.id === n.rulerId);
    const stance = (ruler?.pers?.curious ?? 50) + (ruler?.pers?.wise ?? 50) > 118
      ? "接受" : (ruler?.pers?.loyal ?? 50) > 70 ? "抵制" : "改革吸收";
    n.ideaStance = stance;
    const reform = share("reform"), equality = share("equality");
    const freedom = share("freedom"), monarchy = share("monarchy");
    const traditional = share("traditional");
    if (reform > 0.3 && stance !== "抵制" && r.chance(0.3)) {
      // legal reform: soften the harshest law, fund education
      const harshest = [...n.laws].sort((a, b) => b.strictness - a.strictness)[0];
      if (harshest && harshest.strictness > 34) {
        harshest.strictness = clamp(harshest.strictness - 9, 8, 96);
        harshest.revisedYear = s.year;
        n.satisfaction = clamp(n.satisfaction + 3.4, 0, 100);
        ctx.addEvent(s, "思想", `${n.name}在改革思想推动下修订法律`,
          `改革主义已影响${Math.round(reform * 100)}%的人口。${n.rulerName}选择${stance}新思想，修订了「${harshest.name}」，并拨款兴办学校。`,
          n.civId, { nationId: n.id });
      }
      n.educationFund = (n.educationFund ?? 0) + 6;
    }
    if (equality > 0.34) {
      if (stance === "抵制") {
        n.satisfaction = clamp(n.satisfaction - 1.8, 0, 100);
        for (const t of memberTribes) t.unrest = clamp((t.unrest ?? 30) + 1.6, 0, 100);
      } else if (r.chance(0.26)) {
        n.taxRate = clamp(n.taxRate - 0.012, 0.03, 0.42);
        n.satisfaction = clamp(n.satisfaction + 2.6, 0, 100);
        ctx.addEvent(s, "思想", `${n.name}回应平等诉求减轻税负`,
          `平等思想深入人心，${n.rulerName}下调税率并赈济贫户，市集上的怨气平息了许多。`,
          n.civId, { nationId: n.id });
      }
    }
    if (freedom > 0.32) {
      if (stance === "抵制") {
        n.stability = clamp(n.stability - 1.4, 0, 100);
        for (const t of memberTribes) t.unrest = clamp((t.unrest ?? 30) + 1.3, 0, 100);
      } else {
        n.satisfaction = clamp(n.satisfaction + 1.5, 0, 100);
        n.legitimacy = clamp(n.legitimacy + 0.5, 0, 100);
      }
    }
    if (monarchy > 0.34 && n.polity === "monarchy") {
      n.legitimacy = clamp(n.legitimacy + 1.1, 0, 100);
    }
    if (traditional > 0.36) {
      for (const t of memberTribes) {
        if (t.culture) t.culture.cohesion = clamp(t.culture.cohesion + 0.5, 5, 100);
      }
      n.stability = clamp(n.stability + 0.5, 0, 100);
    }
    // route note: same idea, different national path
    const top = (Object.entries(n.ideaShares) as [IdeaKind, number][])
      .sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] > 0.22) {
      n.ideaRoute = `${IDEA_LABELS[top[0]]}在${n.name}与${n.religiousPolicy ?? "共存"}的宗教政策、${n.polity}政体结合，走出自己的路线（统治者${stance}）`;
    }
  }
}
