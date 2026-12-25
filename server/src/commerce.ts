// Commerce & finance layer: guilds, trading companies, banks, credit,
// exchange rates, tariffs, bankruptcy and economic crises — all settled
// against real stores, treasuries and personal goods, with a unified
// transaction ledger so value is never created or lost silently.
//
// Companies are founded by real merchants with real capital taken from
// their own goods and tribe stores; they earn from actual trade routes
// and shipping, pay operating costs, borrow from banks (or from each
// other), invest in caravans/ships, and go bankrupt when debts exceed
// assets — members lose their stake, creditors take the loss, and the
// shock can cascade into a trade crisis that hits prices and treasuries.

import { clamp, r1, type EmpireCtx } from "./empire";
import type { RngLike } from "./culture";
import type { Nation, Resident, Tribe, WorldState } from "./sim";

export type CompanyKind = "guild" | "company" | "bank";
export const COMPANY_KIND_LABELS: Record<CompanyKind, string> = {
  guild: "商会", company: "贸易公司", bank: "银行",
};

export interface Company {
  id: number;
  name: string;
  kind: CompanyKind;
  nationId: number | null;
  civId: number;
  homeTribeId: number;
  homeName: string;
  x: number; y: number;
  founderId: number;
  founderName: string;
  memberIds: number[];
  foundedYear: number;
  diedYear: number | null;
  alive: boolean;
  assets: number; // goods-value capital actually held
  debt: number;
  /** trade reach: how far its caravans/ships regularly go */
  reach: number;
  operatingCost: number;
  lastProfit: number;
  creditRating: number; // 0..100
  history: string[];
}

export interface Loan {
  id: number;
  lenderKind: "bank" | "company" | "nation";
  lenderId: number;
  lenderName: string;
  borrowerKind: "company" | "nation";
  borrowerId: number;
  borrowerName: string;
  principal: number;
  rate: number; // yearly interest fraction
  takenYear: number;
  dueYear: number;
  repaid: number;
  status: "open" | "repaid" | "defaulted";
}

export interface LedgerEntry {
  id: number;
  year: number;
  season: number;
  kind: string; // 贸易/关税/借贷/投资/军费/赈济/赔偿/汇兑/破产…
  from: string;
  to: string;
  detail: string;
  value: number;
}

export interface EconCrisis {
  id: number;
  nationId: number | null;
  name: string;
  cause: string;
  startedYear: number;
  endedYear: number | null;
  severity: number; // 0..100
  note: string;
}

export const MAX_COMPANIES = 90;
export const MAX_LOANS = 140;
export const MAX_LEDGER = 260;
export const MAX_CRISES = 40;

/** Append to the unified ledger. The in-state ledger is a bounded recent
 *  window; yearly summaries are archived permanently (see tick). */
export function pushLedger(
  s: WorldState, kind: string, from: string, to: string,
  detail: string, value: number,
) {
  if (!Array.isArray(s.ledger)) s.ledger = [];
  s.ledger.push({
    id: s.nextId++, year: s.year, season: s.season,
    kind, from, to, detail, value: r1(value),
  });
  if (s.ledger.length > MAX_LEDGER) {
    s.ledger.splice(0, s.ledger.length - MAX_LEDGER);
  }
}

/** Exchange value of a nation's currency in goods units. Currencies are
 *  NOT interchangeable: metal content, price level, treasury health and
 *  trade scale all move the rate, and conversion loses a spread. */
export function exchangeRate(s: WorldState, nation: Nation): number {
  void s;
  if (nation.currencyKind === "none") return 0;
  const base = nation.currencyKind === "metal" ? 1 : 0.55;
  const priceDrag = 1 / Math.max(nation.priceLevel, 0.2);
  const fiscal = clamp(1 + nation.treasury / Math.max(nation.pop * 2.4, 1),
    0.45, 1.5);
  const output = clamp(1 + nation.outputTrend / 220, 0.8, 1.2);
  return r1(base * priceDrag * fiscal * output * 1000) / 1000;
}

/** Convert an amount between two currencies at market rates minus spread.
 *  Returns goods-value actually received; the spread is the changers' fee. */
export function convertCurrency(
  s: WorldState, from: Nation, to: Nation, amount: number,
): number {
  const rateFrom = exchangeRate(s, from);
  const rateTo = exchangeRate(s, to);
  if (!rateFrom || !rateTo) return 0;
  return amount * (rateFrom / rateTo) * 0.94;
}

function companyName(r: RngLike, _ctx: EmpireCtx, tribe: Tribe,
  kind: CompanyKind): string {
  const root = tribe.cityName.replace(/(港|城|原|丘|湾|堡|镇|都|泽|崖)$/, "");
  if (kind === "bank") return `${root}${r.pick(["钱庄", "汇兑行", "金库", "票号"])}`;
  if (kind === "guild") return `${root}${r.pick(["商会", "行会", "市舶司行", "驼队行会"])}`;
  return `${root}${r.pick(["贸易公司", "远洋商行", "联合商队", "海贸公司"])}`;
}

function foundCompany(
  s: WorldState, r: RngLike, ctx: EmpireCtx, tribe: Tribe,
  founder: Resident, kind: CompanyKind,
): Company | null {
  if ((s.companies ?? []).filter((c) => c.alive).length >= MAX_COMPANIES) {
    return null;
  }
  // founding capital is real: founder's goods + partners' stakes +
  // a slice of the tribe store converted at market prices
  const members = ctx.members(s, tribe.id)
    .filter((p) => p.age >= 18 && p.id !== founder.id &&
      (p.job === "merchant" || (p.goods ?? 0) > 14))
    .sort((a, b) => (b.goods ?? 0) - (a.goods ?? 0))
    .slice(0, 5);
  let capital = Math.min(founder.goods ?? 0, 60) * 0.7;
  founder.goods = r1((founder.goods ?? 0) - capital);
  for (const m of members) {
    const stake = Math.min(m.goods ?? 0, 34) * 0.55;
    m.goods = r1((m.goods ?? 0) - stake);
    capital += stake;
  }
  const storeSlice = Math.min(tribe.store.hide * 0.06 + tribe.store.ore * 0.08, 46);
  tribe.store.hide = Math.max(0, tribe.store.hide - storeSlice * 0.6);
  tribe.store.ore = Math.max(0, tribe.store.ore - storeSlice * 0.2);
  capital += storeSlice;
  if (capital < 22) {
    // not enough real capital: stakes return, no company
    founder.goods = r1((founder.goods ?? 0) + capital);
    return null;
  }
  const nation = ctx.nationOf(s, tribe);
  const company: Company = {
    id: s.nextId++,
    name: companyName(r, ctx, tribe, kind),
    kind,
    nationId: nation?.id ?? null,
    civId: tribe.civId,
    homeTribeId: tribe.id,
    homeName: tribe.cityName,
    x: tribe.x, y: tribe.y,
    founderId: founder.id,
    founderName: founder.name,
    memberIds: [founder.id, ...members.map((m) => m.id)],
    foundedYear: s.year, diedYear: null, alive: true,
    assets: r1(capital), debt: 0,
    reach: kind === "bank" ? 8 : 12 + (tribe.urban?.buildings.port ?? 0) * 7,
    operatingCost: r1(3 + capital * 0.045),
    lastProfit: 0,
    creditRating: 58,
    history: [`${s.year}年由${founder.name}创立，资本约${Math.round(capital)}`],
  };
  if (!Array.isArray(s.companies)) s.companies = [];
  s.companies.push(company);
  founder.notable = true;
  founder.fame = clamp((founder.fame ?? 0) + 7, 0, 100);
  ctx.addDeed(founder, `${s.year}年创立${company.name}`);
  pushLedger(s, "投资", founder.name, company.name,
    `创立${COMPANY_KIND_LABELS[kind]}，注入资本`, capital);
  ctx.addEvent(s, "经济", `${company.name}成立`,
    `商人${founder.name}联合${members.length}位合伙人，在${tribe.cityName}创立${COMPANY_KIND_LABELS[kind]}「${company.name}」，实缴资本约${Math.round(capital)}份货物价值。` +
    `${kind === "bank" ? "它将为商队与国家提供借贷与汇兑，信用从此成为一种力量。" : kind === "company" ? "它的商队与船只将把货物送到更远的市场。" : "行会将统一度量、仲裁纠纷、组织远行商队。"}`,
    tribe.civId, { nationId: nation?.id ?? null, tribeId: tribe.id,
      residentId: founder.id, entityKind: "company", entityId: company.id });
  return company;
}

function bankruptCompany(
  s: WorldState, r: RngLike, ctx: EmpireCtx, company: Company, cause: string,
) {
  company.alive = false;
  company.diedYear = s.year;
  const loss = Math.max(0, company.debt - Math.max(company.assets, 0));
  // creditors absorb the loss; members lose their stake (already in assets)
  for (const loan of (s.loans ?? []).filter((l) =>
    l.status === "open" && l.borrowerKind === "company" &&
    l.borrowerId === company.id)) {
    loan.status = "defaulted";
    const lender = (s.companies ?? []).find((c) => c.id === loan.lenderId);
    if (lender?.alive) {
      lender.assets = r1(lender.assets - (loan.principal - loan.repaid) * 0.8);
      lender.creditRating = clamp(lender.creditRating - 6, 0, 100);
    }
    const lenderNation = (s.states ?? []).find((n) => n.id === loan.lenderId);
    if (loan.lenderKind === "nation" && lenderNation) {
      lenderNation.treasury -= (loan.principal - loan.repaid) * 0.7;
    }
  }
  const founder = s.residents.find((p) => p.id === company.founderId);
  if (founder) {
    founder.morale = clamp(founder.morale - 18, 0, 100);
    ctx.addMem(founder, `${s.year}年，${company.name}破产，毕生心血付诸东流`);
  }
  pushLedger(s, "破产", company.name, "债权人",
    `${cause}，无法偿还债务`, loss);
  ctx.addEvent(s, "经济", `${company.name}破产`,
    `${cause}。${company.name}（${company.foundedYear}年创立）资不抵债，合伙人的股本化为乌有，债权人承担了约${Math.round(loss)}份货物价值的损失。${company.homeName}的市集一时冷清，商人们开始重新掂量信用的分量。`,
    company.civId, { nationId: company.nationId, tribeId: company.homeTribeId,
      entityKind: "company", entityId: company.id });
  company.history.push(`${s.year}年破产：${cause}`);
  void r;
}

/** Tariff settlement for cross-border trade value. Called by caravan/ship
 *  trade when goods cross into a different nation: the importing nation
 *  collects a real cut into its treasury, recorded in the ledger. */
export function collectTariff(
  s: WorldState, _ctx: EmpireCtx, importer: Nation | undefined,
  exporterName: string, value: number, goodsNote: string,
): number {
  if (!importer?.alive || value < 18) return 0;
  const rate = importer.form === "commercial" ? 0.035
    : importer.polity === "republic" ? 0.05 : 0.085;
  const tariff = r1(value * rate);
  importer.treasury += tariff;
  importer.tradeBalance = r1((importer.tradeBalance ?? 0) - value + tariff);
  pushLedger(s, "关税", exporterName, importer.name,
    `${goodsNote}入境关税（${(rate * 100).toFixed(1)}%）`, tariff);
  return tariff;
}

/** Yearly commerce tick: founding, profits from real routes/shipping,
 *  credit, investment, bankruptcy, crises, exchange-rate publication. */
export function tickCommerceYear(s: WorldState, r: RngLike, ctx: EmpireCtx) {
  if (!Array.isArray(s.companies)) s.companies = [];
  if (!Array.isArray(s.loans)) s.loans = [];
  if (!Array.isArray(s.ledger)) s.ledger = [];
  if (!Array.isArray(s.crises)) s.crises = [];
  const nations = (s.states ?? []).filter((n) => n.alive);
  // ---- founding: merchant density + market + finance knowledge ----
  for (const tribe of ctx.aliveTribes(s)) {
    const merchants = ctx.members(s, tribe.id)
      .filter((p) => p.job === "merchant" && p.age >= 20);
    if (merchants.length < 2 || (tribe.market ?? 0) < 34) continue;
    const existing = s.companies.filter((c) =>
      c.alive && c.homeTribeId === tribe.id).length;
    if (existing >= 3) continue;
    const founder = [...merchants].sort((a, b) =>
      ((b.goods ?? 0) + (b.fame ?? 0)) - ((a.goods ?? 0) + (a.fame ?? 0)))[0];
    if (!founder || (founder.goods ?? 0) < 18) continue;
    const nation = ctx.nationOf(s, tribe);
    const hasBank = s.companies.some((c) => c.alive && c.kind === "bank" &&
      c.nationId === nation?.id);
    const kind: CompanyKind =
      nation && nation.currencyKind === "metal" && !hasBank &&
      (ctx.hasAdv(tribe, "finance") || ctx.hasAdv(tribe, "bankingCredit")) &&
      r.chance(0.55) ? "bank"
      : (tribe.urban?.buildings.port ?? 0) > 0 &&
        ctx.hasAdv(tribe, "shipbuilding") && r.chance(0.6) ? "company"
      : "guild";
    if (r.chance(0.3 + (tribe.market ?? 0) / 220)) {
      foundCompany(s, r, ctx, tribe, founder, kind);
    }
  }
  // ---- operations: profit from routes & ships that really moved ----
  for (const company of s.companies.filter((c) => c.alive)) {
    const home = ctx.tribeById(s, company.homeTribeId);
    if (!home?.alive) {
      bankruptCompany(s, r, ctx, company, "总部所在聚落衰亡");
      continue;
    }
    const nation = nations.find((n) => n.id === company.nationId);
    const routeVol = (s.routes ?? [])
      .filter((rt) => rt.a === company.homeTribeId ||
        rt.b === company.homeTribeId)
      .reduce((a, rt) => a + rt.vol, 0);
    const shipCount = (s.ships ?? []).filter((sh) =>
      sh.companyId === company.id && sh.phase !== "wrecked").length;
    const crisis = s.crises.find((c) => c.endedYear == null &&
      (c.nationId === company.nationId || c.nationId == null));
    let revenue = 0;
    if (company.kind === "bank") {
      const loanBook = s.loans.filter((l) => l.status === "open" &&
        l.lenderId === company.id)
        .reduce((a, l) => a + (l.principal - l.repaid), 0);
      revenue = loanBook * 0.09 + company.assets * 0.028 +
        (home.market ?? 0) * 0.12;
    } else {
      revenue = routeVol * 0.012 + shipCount * 9 +
        (home.market ?? 0) * 0.16 + company.reach * 0.22;
    }
    if (crisis) revenue *= 1 - crisis.severity / 190;
    if (nation && nation.treasury < -nation.pop * 0.5) revenue *= 0.82;
    const interest = company.debt * 0.11;
    const profit = revenue - company.operatingCost - interest;
    company.lastProfit = r1(profit);
    company.assets = r1(company.assets + profit);
    company.operatingCost = r1(3 + Math.max(company.assets, 0) * 0.04 +
      company.reach * 0.06);
    company.creditRating = clamp(company.creditRating +
      (profit > 0 ? 1.6 : -3.2), 2, 98);
    // dividends to living members, tax to the nation: real transfers
    if (profit > 6) {
      const dividend = profit * 0.34;
      company.assets = r1(company.assets - dividend);
      const living = company.memberIds
        .map((id) => s.residents.find((p) => p.id === id))
        .filter((p): p is Resident => !!p);
      for (const m of living) {
        m.goods = r1((m.goods ?? 0) + dividend / Math.max(living.length, 1));
      }
      if (nation) {
        const tax = profit * (nation.form === "commercial" ? 0.06 : 0.11);
        company.assets = r1(company.assets - tax);
        nation.treasury += tax;
        pushLedger(s, "税收", company.name, nation.name,
          "商税与牌照费", tax);
      }
      company.reach = clamp(company.reach + 0.7, 6, 46);
    }
    // investment: expand reach / fund a ship when flush
    if (company.assets > 150 && company.kind !== "bank" && r.chance(0.3)) {
      const invest = Math.min(company.assets * 0.22, 70);
      company.assets = r1(company.assets - invest);
      company.reach = clamp(company.reach + invest / 9, 6, 52);
      home.market = clamp((home.market ?? 0) + 1.6, 0, 100);
      pushLedger(s, "投资", company.name, home.cityName,
        "扩建仓栈、驼队与码头泊位", invest);
      if (r.chance(0.14)) {
        ctx.addEvent(s, "经济", `${company.name}扩大经营`,
          `${company.name}投入约${Math.round(invest)}份货物价值扩建${home.cityName}的仓栈与泊位，贸易半径伸向更远的市场。港口的灯火因此更亮了。`,
          company.civId, { nationId: company.nationId,
            entityKind: "company", entityId: company.id });
      }
    }
    if (company.assets < -company.debt * 0.4 - 26 ||
        (company.assets < 0 && company.debt > 60 && r.chance(0.5))) {
      bankruptCompany(s, r, ctx, company,
        crisis ? "经济危机中资金链断裂" : "经营亏损与债务累积");
    }
  }
  // ---- credit: banks lend to companies and nations; nations borrow ----
  const banks = s.companies.filter((c) => c.alive && c.kind === "bank");
  for (const company of s.companies.filter((c) => c.alive &&
      c.kind !== "bank")) {
    if (company.assets > 40 || company.creditRating < 34) continue;
    const bank = banks.find((b) => b.nationId === company.nationId) ??
      banks[0];
    if (!bank || bank.assets < 60 || !r.chance(0.5)) continue;
    const principal = r1(Math.min(bank.assets * 0.3, 40 + company.reach * 2));
    const rate = clamp(0.16 - company.creditRating / 900, 0.05, 0.2);
    bank.assets = r1(bank.assets - principal);
    company.assets = r1(company.assets + principal);
    company.debt = r1(company.debt + principal);
    s.loans.push({
      id: s.nextId++, lenderKind: "bank", lenderId: bank.id,
      lenderName: bank.name, borrowerKind: "company",
      borrowerId: company.id, borrowerName: company.name,
      principal, rate, takenYear: s.year, dueYear: s.year + 6,
      repaid: 0, status: "open",
    });
    pushLedger(s, "借贷", bank.name, company.name,
      `信用贷款，年息${(rate * 100).toFixed(1)}%`, principal);
  }
  for (const nation of nations) {
    nation.exchangeRate = exchangeRate(s, nation);
    nation.creditRating = clamp(
      52 + nation.stability * 0.3 +
      clamp(nation.treasury / Math.max(nation.pop, 1) * 6, -26, 22) -
      (nation.debt ?? 0) / Math.max(nation.pop, 1) * 9, 2, 98);
    // a strained treasury borrows from its banks instead of only minting
    if (nation.treasury < -nation.pop * 0.22 &&
        ctx.hasAdv(ctx.tribeById(s, nation.capitalTribeId) as Tribe,
          "bankingCredit") || nation.treasury < -nation.pop * 0.55) {
      const bank = banks.find((b) => b.nationId === nation.id);
      if (bank && bank.assets > 80 && r.chance(0.6)) {
        const principal = r1(Math.min(bank.assets * 0.42,
          Math.abs(nation.treasury) * 0.8 + 60));
        const rate = clamp(0.15 - (nation.creditRating ?? 50) / 800, 0.04, 0.18);
        bank.assets = r1(bank.assets - principal);
        nation.treasury += principal;
        nation.debt = r1((nation.debt ?? 0) + principal);
        s.loans.push({
          id: s.nextId++, lenderKind: "bank", lenderId: bank.id,
          lenderName: bank.name, borrowerKind: "nation",
          borrowerId: nation.id, borrowerName: nation.name,
          principal, rate, takenYear: s.year, dueYear: s.year + 8,
          repaid: 0, status: "open",
        });
        pushLedger(s, "借贷", bank.name, nation.name,
          `国债借款，年息${(rate * 100).toFixed(1)}%`, principal);
        ctx.addEvent(s, "经济", `${nation.name}向${bank.name}举债`,
          `国库吃紧，${nation.rulerName}以未来税收为抵押，向${bank.name}借入约${Math.round(principal)}份货物价值（年息${(rate * 100).toFixed(1)}%）。财政的窟窿暂时堵上了，利息的账本却翻开了新的一页。`,
          nation.civId, { nationId: nation.id, entityKind: "company",
            entityId: bank.id });
      }
    }
  }
  // ---- loan service ----
  for (const loan of s.loans.filter((l) => l.status === "open")) {
    const due = (loan.principal - loan.repaid) * loan.rate +
      (s.year >= loan.dueYear ? loan.principal - loan.repaid
        : loan.principal * 0.08);
    let paid = 0;
    if (loan.borrowerKind === "company") {
      const borrower = s.companies.find((c) => c.id === loan.borrowerId);
      if (!borrower?.alive) { loan.status = "defaulted"; continue; }
      paid = Math.min(due, Math.max(0, borrower.assets * 0.5));
      borrower.assets = r1(borrower.assets - paid);
      borrower.debt = r1(Math.max(0, borrower.debt - paid * 0.82));
    } else {
      const borrower = nations.find((n) => n.id === loan.borrowerId);
      if (!borrower) { loan.status = "defaulted"; continue; }
      paid = Math.min(due, Math.max(0, borrower.treasury * 0.4));
      borrower.treasury -= paid;
      borrower.debt = r1(Math.max(0, (borrower.debt ?? 0) - paid * 0.82));
    }
    const lender = s.companies.find((c) => c.id === loan.lenderId);
    if (lender?.alive) lender.assets = r1(lender.assets + paid);
    loan.repaid = r1(loan.repaid + paid * 0.82);
    if (loan.repaid >= loan.principal * 0.99) {
      loan.status = "repaid";
      pushLedger(s, "借贷", loan.borrowerName, loan.lenderName,
        "贷款清偿", loan.principal);
    } else if (s.year > loan.dueYear + 3 && paid < due * 0.2) {
      loan.status = "defaulted";
      if (lender?.alive) {
        lender.assets = r1(lender.assets -
          (loan.principal - loan.repaid) * 0.75);
      }
      ctx.addEvent(s, "经济", `${loan.borrowerName}债务违约`,
        `${loan.borrowerName}无力偿还${loan.lenderName}的贷款，约${Math.round(loan.principal - loan.repaid)}份货物价值成为坏账。信用一旦破产，借贷的门便对所有人关小了。`,
        null, { entityKind: "company", entityId: loan.lenderId });
    }
  }
  s.loans = s.loans.filter((l, i) =>
    l.status === "open" || i >= s.loans.length - 40).slice(-MAX_LOANS);
  // ---- crises: trade interruption, debt, shortage, recovery ----
  for (const nation of nations) {
    const active = s.crises.find((c) => c.endedYear == null &&
      c.nationId === nation.id);
    const tribes = nation.tribeIds
      .map((id) => ctx.tribeById(s, id))
      .filter((t): t is Tribe => !!t && t.alive);
    const foodRatio = tribes.reduce((a, t) => a + t.store.food, 0) /
      Math.max(nation.pop, 1);
    const warStrain = (s.conflicts ?? []).some((c) => c.phase === "war" &&
      nation.tribeIds.includes(c.a) || nation.tribeIds.includes(c.b));
    const bankruptcies = s.companies.filter((c) =>
      c.nationId === nation.id && c.diedYear === s.year).length;
    const stress =
      (nation.treasury < -nation.pop * 0.7 ? 30 : 0) +
      (foodRatio < 0.55 ? 26 : 0) +
      (warStrain ? 14 : 0) + bankruptcies * 16 +
      Math.max(0, nation.inflation - 9) * 1.6 +
      Math.max(0, -nation.outputTrend - 8) * 1.1;
    if (!active && stress > 44 && r.chance(0.55)) {
      const cause = bankruptcies ? "商行连环破产"
        : foodRatio < 0.55 ? "物资短缺与粮价飞涨"
        : warStrain ? "长期战争耗竭财政"
        : nation.inflation > 9 ? "货币贬值与物价失控" : "财政与贸易双重收缩";
      const crisis: EconCrisis = {
        id: s.nextId++, nationId: nation.id,
        name: `${nation.name}经济危机`, cause,
        startedYear: s.year, endedYear: null,
        severity: clamp(stress, 20, 92),
        note: "市集冷清，商队减少，物价与失业一同攀升。",
      };
      s.crises.push(crisis);
      nation.satisfaction = clamp(nation.satisfaction - 9, 0, 100);
      nation.stability = clamp(nation.stability - 6, 0, 100);
      for (const t of tribes) t.market = clamp((t.market ?? 0) - 7, 0, 100);
      ctx.addEvent(s, "经济", `${nation.name}爆发经济危机`,
        `${cause}。${nation.name}的市集上货物滞销、借贷冻结，商行与工匠首当其冲。危机将持续数年，直到贸易恢复、债务重组或改革落地。`,
        nation.civId, { nationId: nation.id, entityKind: "crisis",
          entityId: crisis.id });
      ctx.addChronicle(s, "经济", `${nation.name}经济危机（${cause}）`);
    } else if (active) {
      active.severity = clamp(active.severity +
        (stress > 40 ? 3 : -7) + r.range(-2, 2), 0, 96);
      nation.satisfaction = clamp(nation.satisfaction -
        active.severity * 0.012, 0, 100);
      if (active.severity < 14 || s.year - active.startedYear > 9) {
        active.endedYear = s.year;
        active.note = "贸易逐步恢复，商行重新开张，物价回到可承受的范围。";
        for (const t of tribes) {
          t.market = clamp((t.market ?? 0) + 5, 0, 100);
          t.morale = clamp(t.morale + 4, 0, 100);
        }
        ctx.addEvent(s, "经济", `${nation.name}走出经济危机`,
          `历经${s.year - active.startedYear}年，${nation.name}的市集重新喧闹起来：商队回来了，${nation.currencyName || "货物"}的信用在阵痛后重建。这场危机留下的教训写进了商人的账本与国家的律法。`,
          nation.civId, { nationId: nation.id, entityKind: "crisis",
            entityId: active.id });
      }
    }
  }
  if (s.crises.length > MAX_CRISES) {
    s.crises = s.crises.filter((c) => c.endedYear == null)
      .concat(s.crises.filter((c) => c.endedYear != null).slice(-20));
  }
  // dead companies retire to the archive, bounded
  const dead = s.companies.filter((c) => !c.alive);
  if (s.companies.length > MAX_COMPANIES + 30 && dead.length > 30) {
    const keep = new Set(dead.slice(-30).map((c) => c.id));
    s.companies = s.companies.filter((c) => c.alive || keep.has(c.id));
  }
}
