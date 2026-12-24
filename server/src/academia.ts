// Education, academic research and literature/art.
//
// Schools, academies, libraries, institutes and observatories are real
// buildings (built through the urban pipeline); literacy, schooling and
// academia are measured from teachers, scholars, writing/paper/printing
// and standing institutions. Research projects are led by real scholars,
// consume treasury coins and store supplies, can fail or entrench a
// wrong theory that later work must correct, and only then grant
// technology. Works are authored by real residents from their lived
// context, cost materials to create and copy, survive their authors,
// can be lost and rediscovered, and feed knowledge, ideas and identity.

import { pushArchive } from "./archive";
import {
  clamp, dominantReligionId, histPush, languageById, languageDistance,
  religionById, type RngLike, type SimCtx, type ThoughtSchool,
  type Work, type WorkKind, WORK_KIND_LABELS,
} from "./culture";
import type { Resident, Tribe, WorldState } from "./sim";

const SCHOLAR_JOBS = ["scholar", "teacher", "philosopher", "astronomer",
  "mathematician", "physician", "scribe", "priest", "healer", "elder"];

function bestScholar(members: Resident[], jobs = SCHOLAR_JOBS): Resident | undefined {
  return [...members]
    .filter((p) => p.age >= 20 && p.age <= 74 && jobs.includes(p.job))
    .sort((a, b) => ((b.pers?.wise ?? 50) + (b.pers?.curious ?? 50) * 0.7 +
      (b.literacy ?? 0) * 0.5 + (b.fame ?? 0) * 0.4) -
      ((a.pers?.wise ?? 50) + (a.pers?.curious ?? 50) * 0.7 +
        (a.literacy ?? 0) * 0.5 + (a.fame ?? 0) * 0.4))[0];
}

export function tickAcademiaYear(s: WorldState, r: RngLike, ctx: SimCtx) {
  const tribes = ctx.aliveTribes(s);

  // ---------- education indicators from real institutions & people ----------
  for (const tribe of tribes) {
    const members = ctx.members(s, tribe.id);
    const pop = ctx.popOf(members);
    const b = tribe.urban?.buildings ?? {};
    const schools = b.school ?? 0, academy = b.academy ?? 0;
    const library = b.library ?? 0, institute = b.institute ?? 0;
    const observatory = b.observatory ?? 0;
    const teachers = members.filter((p) => p.job === "teacher").length;
    const scholars = members.filter((p) =>
      ["scholar", "philosopher", "astronomer", "mathematician", "physician"]
        .includes(p.job)).length;
    const children = members.filter((p) => p.age < 13)
      .reduce((a, p) => a + p.n, 0);
    const seats = schools * 90 + academy * 170 + (b.temple ?? 0) * 22;
    const schoolingTarget = children > 0
      ? clamp(seats / children * 100, 0, 96) : 0;
    const writing = tribe.advTechs?.writing?.m ?? 0;
    const paper = ctx.hasAdv(tribe, "paper") ? 9 : 0;
    const printing = ctx.hasAdv(tribe, "printing") ? 15 : 0;
    const literacyTarget = clamp(
      writing * 0.34 + schools * 6.5 + academy * 10 + library * 7 +
      teachers * 1.6 + paper + printing +
      (ctx.hasTech(tribe, "language") ? 3 : 0), 0, 96);
    const worksHere = (s.works ?? []).filter((w) =>
      w.locationTribeIds.includes(tribe.id) && w.status !== "lost").length;
    const academiaTarget = clamp(
      scholars * 3.4 + teachers * 1.8 + institute * 16 + observatory * 12 +
      academy * 11 + library * 8 + worksHere * 0.9 + writing * 0.16 +
      (ctx.hasAdv(tribe, "philosophy") ? 7 : 0), 0, 97);
    const edu = tribe.edu ?? (tribe.edu = {
      literacy: 0, schooling: 0, academia: 0, researchFund: 0,
      teachers: 0, scholars: 0,
    });
    edu.schooling = clamp(edu.schooling + (schoolingTarget - edu.schooling) * 0.4, 0, 100);
    edu.literacy = clamp(edu.literacy + (literacyTarget - edu.literacy) * 0.22, 0, 100);
    edu.academia = clamp(edu.academia + (academiaTarget - edu.academia) * 0.3, 0, 100);
    edu.teachers = teachers;
    edu.scholars = scholars;
    // nation education fund flows to member tribes as research money
    const nation = ctx.nationOf(s, tribe);
    edu.researchFund = nation
      ? clamp((nation.educationFund ?? 0) / Math.max(nation.tribeIds.length, 1) +
          nation.treasury * 0.012, 0, 400)
      : clamp(pop * 0.02, 0, 60);
    // individual literacy: schooled children and bookish adults gain
    for (const p of members) {
      if (p.literacy === undefined) p.literacy = edu.literacy * 0.6;
      if (p.age >= 6 && p.age < 16 && edu.schooling > 12) {
        p.schooling = clamp((p.schooling ?? 0) + edu.schooling * 0.08, 0, 100);
        p.literacy = clamp(p.literacy + edu.schooling * 0.045 *
          (0.6 + (p.pers?.wise ?? 50) / 90), 0, 100);
        if (r.chance(0.02)) {
          p.skills.social = clamp(p.skills.social + 1.2, 1, 98);
        }
      } else if (SCHOLAR_JOBS.includes(p.job) || p.job === "official") {
        p.literacy = clamp(p.literacy + 1.6, 0, 100);
      } else if (edu.literacy > 18 && r.chance(0.2)) {
        p.literacy = clamp(p.literacy + 0.5, 0, 100);
      }
    }
    // knowledge accumulation: academia quietly feeds practice experience
    if (edu.academia > 14) {
      for (const def of ctx.advDefs) {
        const slot = tribe.advTechs?.[def.id];
        if (!slot || slot.m >= 22) continue;
        const prereqMet = def.prereq.every((pre) =>
          ctx.advDefs.some((d) => d.id === pre)
            ? ctx.hasAdv(tribe, pre, 18) : ctx.hasTech(tribe, pre, 18));
        if (prereqMet) slot.xp += edu.academia * 0.55 + scholars * 1.1;
      }
    }
    // library wonder / great library effect is applied in heritage.ts
    void pop;
  }
  // nation education fund is spent down by schooling & research
  for (const n of (s.states ?? []).filter((x) => x.alive)) {
    const reformShare = n.ideaShares?.reform ?? 0;
    const income = n.budget.income > 0
      ? n.budget.income * (0.03 + reformShare * 0.08) : 0;
    const spend = Math.min(n.treasury, income);
    n.treasury -= spend;
    n.educationFund = clamp((n.educationFund ?? 0) * 0.55 + spend, 0, 900);
  }

  tickResearch(s, r, ctx, tribes);
  tickSchools(s, r, ctx, tribes);
  tickWorks(s, r, ctx, tribes);
}

function tickResearch(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
) {
  // start projects where talent, facilities and surplus meet
  for (const tribe of tribes) {
    const edu = tribe.edu;
    if (!edu || edu.academia < 17) continue;
    if (s.researchProjects.some((p) => p.tribeId === tribe.id &&
        p.status === "active")) continue;
    const members = ctx.members(s, tribe.id);
    const leader = bestScholar(members);
    if (!leader) continue;
    const surplus = tribe.store.food > ctx.popOf(members) * 1.15 &&
      (tribe.store.hide > 14 || tribe.store.wood > 30);
    if (!surplus && edu.researchFund < 12) continue;
    const targets = ctx.advDefs.filter((def) => {
      const slot = tribe.advTechs?.[def.id];
      if (!slot || slot.m >= 22) return false;
      return def.prereq.every((pre) =>
        ctx.advDefs.some((d) => d.id === pre)
          ? ctx.hasAdv(tribe, pre, 18) : ctx.hasTech(tribe, pre, 18));
    }).sort((a, b) =>
      ((tribe.advTechs?.[b.id]?.xp ?? 0) / b.threshold) -
      ((tribe.advTechs?.[a.id]?.xp ?? 0) / a.threshold));
    const target = targets[0];
    if (!target || !r.chance(0.34)) continue;
    const project = {
      id: s.nextId++, tribeId: tribe.id, civId: tribe.civId,
      leaderId: leader.id, leaderName: leader.name,
      techId: target.id, techName: target.name,
      progress: 0, needed: Math.round(target.threshold * 0.011 + 26),
      fundingSpent: 0, startedYear: s.year,
      status: "active" as const, wrongTheory: false,
      note: `${leader.name}在${tribe.cityName}主持对${target.name}的系统研究`,
    };
    s.researchProjects.push(project);
    leader.notable = true;
    ctx.addEvent(s, "教育", `${tribe.name}启动${target.name}研究`,
      `${leader.name}带着${edu.scholars}名学者与学徒，在${tribe.cityName}的${(tribe.urban?.buildings.institute ?? 0) > 0 ? "研究院" : (tribe.urban?.buildings.academy ?? 0) > 0 ? "学院" : "学校"}中系统钻研${target.name}。经费与材料来自${ctx.nationOf(s, tribe) ? "国库教育拨款" : "部落仓库"}，成败未卜。`,
      tribe.civId, { tribeId: tribe.id, residentId: leader.id, entityKind: "research", entityId: project.id });
  }

  for (const project of s.researchProjects) {
    if (project.status !== "active") continue;
    const tribe = ctx.tribeById(s, project.tribeId);
    if (!tribe?.alive) { project.status = "failed"; continue; }
    const members = ctx.members(s, tribe.id);
    let leader = members.find((p) => p.id === project.leaderId);
    if (!leader) {
      const heir = bestScholar(members);
      if (!heir) {
        project.status = "stalled";
        project.note = `${s.year}年，主持者离世且无人能接续，研究中断`;
        ctx.addEvent(s, "教育", `${project.techName}研究中断`,
          `${project.leaderName}离世后，${tribe.name}的${project.techName}研究无人接续，笔记与仪器蒙尘。知识的传承从来不是理所当然。`,
          tribe.civId, { tribeId: tribe.id, entityKind: "research", entityId: project.id });
        continue;
      }
      project.leaderId = heir.id;
      project.leaderName = heir.name;
      leader = heir;
      project.note = `${s.year}年，${heir.name}接续${project.techName}研究`;
    }
    // funding: treasury coins first, then real supplies from the store
    const nation = ctx.nationOf(s, tribe);
    const want = 7 + (tribe.edu?.academia ?? 0) * 0.09;
    let funded = 0;
    if (nation && nation.treasury > 4) {
      funded = Math.min(nation.treasury * 0.05, want);
      nation.treasury -= funded;
      // wages to scholars and assistants
      const assistants = members.filter((p) => SCHOLAR_JOBS.includes(p.job)).slice(0, 6);
      for (const a of assistants) a.goods = Math.round(((a.goods ?? 0) +
        funded / Math.max(assistants.length, 1) * 0.6) * 10) / 10;
    }
    const supplyKind = ctx.hasAdv(tribe, "paper") ? "wood" : "hide";
    const supplies = Math.min(tribe.store[supplyKind], Math.max(0, want - funded) * 0.8);
    tribe.store[supplyKind] -= supplies;
    const food = Math.min(tribe.store.food, 5);
    tribe.store.food -= food;
    funded += supplies + food * 0.5;
    project.fundingSpent += Math.round(funded * 10) / 10;
    if (funded < want * 0.32) {
      project.note = `${s.year}年，经费与材料不足，研究近乎停滞`;
      continue;
    }
    const b = tribe.urban?.buildings ?? {};
    const facility = 1 + (b.institute ?? 0) * 0.5 + (b.academy ?? 0) * 0.32 +
      (b.library ?? 0) * 0.24 + (b.observatory ?? 0) * 0.3 +
      (b.school ?? 0) * 0.14;
    const schoolBonus = (s.thoughtSchools ?? [])
      .filter((x) => x.tribeId === tribe.id && x.status === "active")
      .reduce((a, x) => a + x.influence * 0.004, 0);
    const lang = languageById(s, tribe.languageId);
    const scriptBonus = 0.72 + (lang?.scriptStage ?? 0) * 0.11;
    const gain = (2.1 + (tribe.edu?.academia ?? 0) * 0.075 +
      (leader.pers?.wise ?? 50) * 0.035 + (leader.literacy ?? 0) * 0.02) *
      facility * scriptBonus * (1 + schoolBonus) *
      (funded / want) * r.range(0.72, 1.28);
    project.progress += gain;
    const slot = tribe.advTechs?.[project.techId];
    if (slot) slot.xp += gain * 26;
    // failure and wrong theories are part of science
    if (r.chance(0.055) && project.progress > project.needed * 0.3) {
      if (!project.wrongTheory && r.chance(0.55)) {
        project.wrongTheory = true;
        project.progress *= 0.62;
        project.note = `${s.year}年，实验推翻了先前的错误理论，研究方向被迫修正`;
        ctx.addEvent(s, "教育", `${project.techName}研究遭遇错误理论`,
          `${project.leaderName}团队一度确信的解释被新证据推翻。数年心血付诸东流，但错误被记录下来，后人将少走弯路。`,
          tribe.civId, { tribeId: tribe.id, residentId: leader.id, entityKind: "research", entityId: project.id });
        const school = (s.thoughtSchools ?? []).find((x) =>
          x.tribeId === tribe.id && x.status === "active");
        if (school) {
          school.status = "refuted";
          histPush(school.history, `${s.year}年，其理论在${project.techName}研究中被证伪`);
        }
      } else {
        project.progress *= 0.78;
        project.note = `${s.year}年，关键材料损毁，研究受挫`;
      }
    }
    if (project.progress >= project.needed) {
      project.status = "done";
      const def = ctx.advDefs.find((d) => d.id === project.techId);
      if (slot && slot.m < 26) slot.m = 26;
      if (slot && def) slot.xp = Math.max(slot.xp, def.threshold);
      if (!leader.techs.includes(project.techId)) leader.techs.push(project.techId);
      leader.fame = clamp((leader.fame ?? 0) + 17, 0, 100);
      leader.notable = true;
      if (!leader.title) leader.title = "学者";
      ctx.addDeed(leader, `${s.year}年主持研究攻克${project.techName}`);
      ctx.log(leader, `${s.year}年，多年研究终于攻克${project.techName}，学生们欢呼起来。`);
      const civ = s.civs.find((c) => c.id === tribe.civId);
      if (civ && !civ.inventions.includes(project.techName)) {
        civ.inventions.push(project.techName);
      }
      ctx.addEvent(s, "科技", `${tribe.name}通过系统研究掌握${project.techName}`,
        `${project.leaderName}主持的研究历经${s.year - project.startedYear}年、耗资约${Math.round(project.fundingSpent)}，终于攻克${project.techName}。${def?.desc ?? ""}成果经著作与学生向外传播。`,
        tribe.civId, { tribeId: tribe.id, residentId: leader.id, entityKind: "research", entityId: project.id });
      pushArchive(s, "科技", `${project.techName}研究成功`,
        `${s.year}年，${project.leaderName}在${tribe.cityName}主持的${project.techName}研究成功（${project.startedYear}年启动，耗资约${Math.round(project.fundingSpent)}${project.wrongTheory ? "，途中曾推翻错误理论" : ""}）。`,
        { civId: tribe.civId, tribeId: tribe.id, residentId: leader.id, entityKind: "research", entityId: project.id });
      // a corrected wrong theory becomes a revised school
      const refuted = (s.thoughtSchools ?? []).find((x) =>
        x.tribeId === tribe.id && x.status === "refuted");
      if (refuted && project.wrongTheory) {
        refuted.status = "revised";
        refuted.influence = clamp(refuted.influence + 9, 0, 100);
        histPush(refuted.history, `${s.year}年，理论被修正后重获学界承认`);
      }
    }
  }
  const finished = s.researchProjects.filter((p) => p.status !== "active");
  if (finished.length > 36) {
    const keep = new Set(finished.slice(-36).map((p) => p.id));
    s.researchProjects = s.researchProjects.filter((p) =>
      p.status === "active" || keep.has(p.id));
  }
}

const SCHOOL_FIELDS: [string, string][] = [
  ["天文历法", "天体运行自有秩序，历法当由观测而非传说决定"],
  ["医学", "疾病源于失衡，调理与隔离胜过祈祷"],
  ["数学", "万物皆可度量，数与形是世界隐藏的骨架"],
  ["自然哲学", "世界由少数本原构成，变化遵循可言说的规律"],
  ["伦理政治", "城邦的善在于公民的德性与公正的制度"],
  ["农学", "土壤、水与季节的配合决定一年的收成"],
  ["机械", "杠杆、轮轴与水流能放大人的力量"],
];

function tickSchools(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
) {
  for (const tribe of tribes) {
    if ((tribe.edu?.academia ?? 0) < 22) continue;
    if ((s.thoughtSchools ?? []).some((x) => x.tribeId === tribe.id &&
        x.status !== "refuted")) continue;
    if (!r.chance(0.09)) continue;
    const founder = bestScholar(ctx.members(s, tribe.id),
      ["philosopher", "scholar", "astronomer", "mathematician", "physician", "teacher"]);
    if (!founder || (founder.pers?.wise ?? 50) < 64) continue;
    const [field, theory] = r.pick(SCHOOL_FIELDS);
    const school: ThoughtSchool = {
      id: s.nextId++, name: `${founder.name}${field}学派`, field,
      founderId: founder.id, founderName: founder.name,
      civId: tribe.civId, tribeId: tribe.id, foundedYear: s.year,
      theory, status: "active",
      adherents: 3 + Math.round((founder.fame ?? 0) / 9),
      influence: 8 + (founder.fame ?? 0) * 0.25,
      history: [`${s.year}年，${founder.name}在${tribe.cityName}创立，宣讲：${theory}`],
    };
    s.thoughtSchools.push(school);
    founder.notable = true;
    if (!founder.title) founder.title = "学派创始人";
    ctx.addDeed(founder, `${s.year}年创立${field}学派`);
    ctx.addEvent(s, "教育", `${school.name}在${tribe.cityName}创立`,
      `${founder.name}聚徒讲学，提出${field}理论：「${theory}」。学生、著作与辩论将把这一学派带向远方。`,
      tribe.civId, { tribeId: tribe.id, residentId: founder.id, entityKind: "school", entityId: school.id });
    pushArchive(s, "教育", `${school.name}创立`,
      `${s.year}年，${founder.name}在${tribe.cityName}创立${field}学派。理论：${theory}。`,
      { civId: tribe.civId, tribeId: tribe.id, residentId: founder.id, entityKind: "school", entityId: school.id });
  }
  for (const school of s.thoughtSchools ?? []) {
    const tribe = ctx.tribeById(s, school.tribeId);
    if (!tribe?.alive) {
      school.influence = clamp(school.influence - 2.4, 0, 100);
      continue;
    }
    const edu = tribe.edu;
    const growth = (edu?.academia ?? 0) / 90 + (edu?.literacy ?? 0) / 160 -
      (school.status === "refuted" ? 1.6 : 0.24);
    school.influence = clamp(school.influence + growth, 0, 100);
    school.adherents = Math.max(0, Math.round(
      school.adherents + growth * 2.2 + r.range(-1, 2)));
    // exchange with other schools through trade and travel
    for (const other of s.thoughtSchools ?? []) {
      if (other.id === school.id || other.status === "refuted") continue;
      const otherTribe = ctx.tribeById(s, other.tribeId);
      if (!otherTribe?.alive) continue;
      const dist = Math.hypot(Math.min(Math.abs(tribe.x - otherTribe.x),
        76 - Math.abs(tribe.x - otherTribe.x)), tribe.y - otherTribe.y);
      if (dist < 16 && r.chance(0.12)) {
        const flow = (1 - languageDistance(s, tribe.languageId, otherTribe.languageId) * 0.5);
        school.influence = clamp(school.influence + flow * 0.5, 0, 100);
        other.influence = clamp(other.influence + flow * 0.5, 0, 100);
      }
    }
  }
  const faded = (s.thoughtSchools ?? []).filter((x) => x.influence < 1);
  if (faded.length > 24) {
    const keep = new Set(faded.slice(-24).map((x) => x.id));
    s.thoughtSchools = s.thoughtSchools.filter((x) =>
      x.influence >= 1 || keep.has(x.id));
  }
}

// ---------------- literature & art ----------------
function workKindFor(p: Resident, tribe: Tribe, s: WorldState): WorkKind {
  switch (p.job) {
    case "priest": return "myth";
    case "philosopher": return "philosophy";
    case "physician": case "healer": return "medicine";
    case "astronomer": case "mathematician": case "scholar": return "science";
    case "artist": return (p.id + s.year) % 2 === 0 ? "painting" : "sculpture";
    case "builder": return "architecture";
    case "scribe": case "teacher": return "history";
    case "elder": case "leader": return "epic";
    default: return tribe.envFx?.hazard ? "epic" : "literature";
  }
}
const WORK_SUFFIX: Record<WorkKind, string[]> = {
  myth: ["创世记", "神话集", "圣典注疏"],
  literature: ["故事集", "游记", "书简集"],
  epic: ["史诗", "战歌", "长歌行"],
  philosophy: ["论道篇", "沉思录", "治国论"],
  history: ["编年史", "实录", "王朝史"],
  medicine: ["医典", "本草注", "疗疾方"],
  science: ["观测录", "算经", "格物篇"],
  painting: ["壁画", "长卷", "祭坛画"],
  sculpture: ["石像", "铜像", "浮雕"],
  architecture: ["营造法式", "拱券图谱", "城垣志"],
};

function tickWorks(
  s: WorldState, r: RngLike, ctx: SimCtx, tribes: Tribe[],
) {
  // creation: real authors, real materials, lived background
  for (const tribe of tribes) {
    const members = ctx.members(s, tribe.id);
    const pop = ctx.popOf(members);
    if (pop < 110) continue;
    const literacy = tribe.edu?.literacy ?? 0;
    const candidates = members.filter((p) =>
      p.age >= 19 && p.age <= 78 && p.n <= 2.2 &&
      ["scholar", "teacher", "philosopher", "artist", "priest", "physician",
        "astronomer", "mathematician", "scribe", "elder", "healer", "builder"]
        .includes(p.job) &&
      ((p.pers?.curious ?? 50) > 56 || (p.fame ?? 0) > 26));
    if (!candidates.length) continue;
    const pCreate = clamp(0.028 + literacy / 620 +
      (tribe.edu?.academia ?? 0) / 900 +
      ((tribe.urban?.buildings.library ?? 0) + (tribe.urban?.buildings.academy ?? 0)) * 0.02,
      0, 0.3);
    if (!r.chance(pCreate)) continue;
    const author = [...candidates].sort((a, b) =>
      ((b.fame ?? 0) + (b.pers?.wise ?? 0) + (b.literacy ?? 0) * 0.6) -
      ((a.fame ?? 0) + (a.pers?.wise ?? 0) + (a.literacy ?? 0) * 0.6))[0] as Resident;
    const kind = workKindFor(author, tribe, s);
    const written = !["painting", "sculpture", "architecture"].includes(kind);
    const lang = languageById(s, tribe.languageId);
    if (written && (lang?.scriptStage ?? 0) < 1 && kind !== "myth" &&
        kind !== "epic") continue; // oral cultures sing; they do not write treatises
    // material cost: parchment/paper, stone, pigment-wood
    const costKind = kind === "sculpture" || kind === "architecture" ? "stone"
      : written && ctx.hasAdv(tribe, "paper") ? "wood" : "hide";
    const cost = kind === "sculpture" || kind === "architecture" ? 26 : 7;
    if (tribe.store[costKind] < cost + 6) continue;
    tribe.store[costKind] -= cost;
    const recent = [...s.events].reverse()
      .find((e) => e.civId === tribe.civId && s.year - e.year <= 14);
    const religion = religionById(s, dominantReligionId(tribe));
    const background = recent
      ? `作于${recent.year}年「${recent.title}」之后，${author.name}亲历其事`
      : author.deeds?.length
        ? `源于${author.name}的人生经历：${author.deeds[author.deeds.length - 1]}`
        : `源于${author.name}在${tribe.cityName}多年的观察与讲述`;
    const titleBase = kind === "myth" && religion
      ? religion.name
      : kind === "history" ? (ctx.nationOf(s, tribe)?.name ?? tribe.name)
      : kind === "epic" ? tribe.name
      : tribe.cityName;
    const work: Work = {
      id: s.nextId++,
      title: `《${titleBase}${r.pick(WORK_SUFFIX[kind])}》`,
      kind, authorId: author.id, authorName: author.name,
      civId: tribe.civId, tribeId: tribe.id, year: s.year,
      background, languageId: tribe.languageId ?? null,
      condition: 96, status: "kept", copies: 1,
      influence: clamp(4 + (author.fame ?? 0) * 0.32 +
        (author.literacy ?? 0) * 0.08, 1, 92),
      locationTribeIds: [tribe.id],
      history: [`${s.year}年，${author.name}在${tribe.cityName}完成`],
    };
    s.works.push(work);
    author.fame = clamp((author.fame ?? 0) + 6, 0, 100);
    author.notable = true;
    ctx.addDeed(author, `${s.year}年创作${work.title}`);
    const civ = s.civs.find((c) => c.id === tribe.civId);
    if (civ) civ.culture += 1.6;
    ctx.addEvent(s, "文化", `${author.name}完成${WORK_KIND_LABELS[kind]}${work.title}`,
      `${background}。这部${WORK_KIND_LABELS[kind]}以${lang?.name ?? "本地语言"}${written ? "写就" : "呈现"}，在${tribe.cityName}被珍藏传阅。`,
      tribe.civId, { tribeId: tribe.id, residentId: author.id, entityKind: "work", entityId: work.id });
    pushArchive(s, "文化", `${work.title}诞生`,
      `${s.year}年，${author.name}（${tribe.name}）完成${WORK_KIND_LABELS[kind]}${work.title}。${background}。`,
      { civId: tribe.civId, tribeId: tribe.id, residentId: author.id, entityKind: "work", entityId: work.id });
  }

  // copying, spread, decay, loss — works outlive their authors
  for (const work of s.works) {
    if (work.status === "lost") continue;
    const home = ctx.tribeById(s, work.locationTribeIds[0] ?? work.tribeId);
    const printing = home ? ctx.hasAdv(home, "printing") : false;
    const paper = home ? ctx.hasAdv(home, "paper") : false;
    work.condition = clamp(work.condition -
      (printing || paper ? 0.24 : 0.55) -
      (home?.envFx?.hazard ? 2.6 : 0), 0, 100);
    if (home?.alive && (home.edu?.literacy ?? 0) > 9) {
      const scribes = ctx.members(s, home.id)
        .filter((p) => ["scribe", "teacher", "scholar", "priest"].includes(p.job)).length;
      const copyCost = printing ? 1 : paper ? 3 : 6;
      const copyKind = paper || printing ? "wood" : "hide";
      if (scribes > 0 && home.store[copyKind] > copyCost + 8 &&
          r.chance(clamp(0.05 + scribes * 0.03 + (printing ? 0.24 : 0), 0, 0.55))) {
        home.store[copyKind] -= copyCost;
        work.copies += printing ? r.int(4, 14) : 1;
        work.status = "copied";
        work.condition = clamp(work.condition + 7, 0, 100);
        work.influence = clamp(work.influence + (printing ? 2.4 : 0.9), 0, 100);
        // a copy travels with merchants to a partner tribe
        const partners = (s.routes ?? [])
          .filter((rt) => rt.a === home.id || rt.b === home.id)
          .map((rt) => (rt.a === home.id ? rt.b : rt.a));
        const dest = partners.length ? r.pick(partners) : null;
        if (dest != null && !work.locationTribeIds.includes(dest) &&
            work.locationTribeIds.length < 12) {
          const destTribe = ctx.tribeById(s, dest);
          if (destTribe?.alive &&
              languageDistance(s, work.languageId, destTribe.languageId) < 0.85) {
            work.locationTribeIds.push(dest);
            histPush(work.history,
              `${s.year}年，抄本随商队抵达${destTribe.cityName}`);
            if (work.influence > 34) {
              ctx.addEvent(s, "文化", `${work.title}传到${destTribe.name}`,
                `${work.authorName}的${WORK_KIND_LABELS[work.kind]}${work.title}（${work.year}年作）被抄写并带到${destTribe.cityName}，作者${s.residents.some((p) => p.id === work.authorId) ? "尚在人世" : "虽已离世，文字仍在旅行"}。`,
                destTribe.civId, { tribeId: dest, entityKind: "work", entityId: work.id });
            }
          }
        }
      }
    }
    // influence on knowledge & identity where copies rest
    for (const tid of work.locationTribeIds) {
      const t = ctx.tribeById(s, tid);
      if (!t?.alive) continue;
      if (work.kind === "science" || work.kind === "medicine") {
        const techId = work.kind === "medicine" ? "medicine" : "astronomy";
        const slot = t.advTechs?.[techId];
        if (slot && slot.m < 22) slot.xp += work.influence * 0.32;
      }
      if (t.culture && work.influence > 26) {
        t.culture.cohesion = clamp(t.culture.cohesion + 0.06, 5, 100);
      }
    }
    if (work.condition <= 4 && work.copies <= 1) {
      work.status = "lost";
      histPush(work.history, `${s.year}年，最后的抄本损毁或下落不明`);
      ctx.addEvent(s, "文化", `${work.title}失传了`,
        `${work.authorName}的${WORK_KIND_LABELS[work.kind]}${work.title}（${work.year}年作）最后一部抄本损毁。它或许还埋在某处废墟之下，等待考古者。`,
        work.civId, { entityKind: "work", entityId: work.id });
      pushArchive(s, "文化", `${work.title}失传`,
        `${work.title}（${work.authorName}，${work.year}年）失传。${work.background}。`,
        { civId: work.civId, residentId: work.authorId, entityKind: "work", entityId: work.id,
          payload: JSON.stringify(work) });
    }
  }
  // bounded living catalogue: least influential lost works retire to the
  // permanent archive (full record archived at loss / retirement).
  if (s.works.length > 360) {
    const sorted = [...s.works].sort((a, b) =>
      (a.status === "lost" ? 0 : 1) - (b.status === "lost" ? 0 : 1) ||
      a.influence - b.influence);
    const retire = sorted.slice(0, s.works.length - 360);
    for (const work of retire) {
      pushArchive(s, "文化", `${work.title}归档`,
        `${work.title}（${work.authorName}，${work.year}年，${WORK_KIND_LABELS[work.kind]}）转入永久档案。${work.background}。`,
        { civId: work.civId, residentId: work.authorId, entityKind: "work", entityId: work.id,
          payload: JSON.stringify(work) });
    }
    const retireIds = new Set(retire.map((w) => w.id));
    s.works = s.works.filter((w) => !retireIds.has(w.id));
  }
}
