import { useEffect, useRef, useState } from "react";
import {
  ERAS, FORM_LABELS, LIFECYCLE_LABELS, RESOURCE_LABELS, W, H,
  type WorldState,
} from "../../server/src/sim";

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");

function Bar({ label, value, max = 100, color = "var(--teal)" }: {
  label: string; value: number; max?: number; color?: string;
}) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-16 shrink-0 text-[var(--dim)]">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-black/40">
        <div className="h-full rounded-full"
          style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, background: color }} />
      </div>
      <span className="w-10 shrink-0 text-right">{Math.round(value)}</span>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-xl bg-[var(--surface2)] p-4 text-sm leading-relaxed text-[var(--dim)]">
      {text}
    </div>
  );
}

const PROVINCE_KIND: Record<string, string> = {
  core: "京畿", province: "行省", fief: "封地", autonomous: "自治领",
  frontier: "边疆", overseas: "海外领地",
};
const ARMY_KIND: Record<string, string> = {
  militia: "民兵", standing: "常备军", garrison: "地方守备", navy: "海军",
};
const SHIP_KIND: Record<string, string> = {
  fishing: "渔船", merchant: "商船", ocean: "远洋船", explorer: "探险船",
  warship: "战船",
};
const MISSION: Record<string, string> = {
  idle: "停泊", trade: "贸易", fish: "捕鱼", explore: "探险",
  patrol: "巡逻", supply: "补给海外", migrate: "移民",
};
const OVERSEAS_KIND: Record<string, string> = {
  tradingPost: "贸易站", portCity: "港口城市", colony: "移民聚落",
  autonomous: "自治地区",
};
const COMPANY_KIND: Record<string, string> = {
  guild: "商会", company: "贸易公司", bank: "银行",
};

type Sub = "order" | "empire" | "military" | "ships" | "discovery"
  | "overseas" | "trade" | "replay";
const SUBS: [Sub, string][] = [
  ["order", "🌐 格局"], ["empire", "👑 帝国行省"], ["military", "⚔️ 军事"],
  ["ships", "⛵ 船舶航线"], ["discovery", "🧭 探险发现"],
  ["overseas", "🌱 海外聚落"], ["trade", "🏦 贸易网络"],
  ["replay", "🗺 疆域回放"],
];

export function EmpirePanel({ state, onLocate, onTribe, onResident }: {
  state: WorldState;
  onLocate: (x: number, y: number) => void;
  onTribe: (id: number) => void;
  onResident: (id: number) => void;
}) {
  const [sub, setSub] = useState<Sub>("order");
  const [nationId, setNationId] = useState<number | null>(null);
  const nations = (state.states ?? []).filter((n) => n.alive)
    .sort((a, b) => (b.powerScore ?? 0) - (a.powerScore ?? 0));
  const nation = nations.find((n) => n.id === nationId) ?? nations[0] ?? null;
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const tribeOf = (id: number) => tribes.find((t) => t.id === id);
  const civOf = (id: number) => (state.civs ?? []).find((c) => c.id === id);
  const provinces = (state.provinces ?? [])
    .filter((p) => p.dissolvedYear == null);
  const armies = (state.armies ?? []).filter((a) => a.size > 0);
  const ships = (state.ships ?? []).filter((s) => s.phase !== "wrecked");
  const companies = (state.companies ?? []).filter((c) => c.alive);
  const overseas = (state.overseas ?? []).filter((o) => o.alive);
  const empires = nations.filter((n) => n.isEmpire);
  const knownBest = [...(state.civs ?? [])].filter((c) => c.alive)
    .sort((a, b) => (b.knownCells ?? 0) - (a.knownCells ?? 0))[0];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-2 text-center">
        {[
          [`${empires.length}`, "帝国"],
          [`${provinces.length}`, "行省地区"],
          [`${ships.length}`, "在役船只"],
          [`${overseas.length}`, "海外聚落"],
          [`${fmt(armies.reduce((a, u) => a + u.size, 0))}`, "军人总数"],
          [`${companies.length}`, "商会公司银行"],
          [`${fmt((state.roads ?? []).length)}`, "道路格"],
          [knownBest
            ? `${Math.round((knownBest.knownCells ?? 0) / (W * H) * 100)}%`
            : "—", "已知世界最高"],
        ].map(([v, l]) => (
          <div key={l} className="rounded-xl bg-[var(--surface2)] px-1 py-2">
            <div className="text-base font-bold text-[var(--accent)]">{v}</div>
            <div className="text-[11px] text-[var(--dim)]">{l}</div>
          </div>
        ))}
      </div>

      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1"
        role="tablist" aria-label="帝国纪元栏目">
        {SUBS.map(([key, label]) => (
          <button key={key} type="button" role="tab"
            aria-selected={sub === key} aria-label={label}
            onClick={() => setSub(key)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs ${
              sub === key
                ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]"
                : "bg-[var(--surface2)] text-[var(--dim)]"}`}>
            {label}
          </button>
        ))}
      </div>

      {sub === "order" && (
        <div className="space-y-2">
          {nations.length === 0 && (
            <Empty text="尚无国家。部落的人口、经济、领土、治理与科技五维共同达标并持续数年后，才会自然建国；国家再凭领土、人口、行政、经济与文化影响成长为帝国。" />
          )}
          {nations.map((n, i) => {
            const civ = civOf(n.civId);
            const cap = tribeOf(n.capitalTribeId);
            return (
              <button key={n.id} type="button"
                aria-label={`查看${n.name}`}
                onClick={() => { setNationId(n.id); setSub("empire"); }}
                className="block w-full rounded-xl bg-[var(--surface2)] p-3 text-left">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-[var(--dim)]">
                    #{i + 1}
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-full text-sm"
                    style={{ background: n.flag.color }}>
                    {n.flag.symbol}
                  </span>
                  <span className="font-bold">
                    {n.isEmpire ? "👑 " : ""}{n.name}
                  </span>
                  <span className="text-xs text-[var(--dim)]">
                    {FORM_LABELS[n.form ?? "central"]} ·{" "}
                    {LIFECYCLE_LABELS[n.lifecycle ?? "founding"]}
                    {civ ? ` · ${ERAS[civ.eraIdx ?? 0]}` : ""}
                  </span>
                </div>
                <div className="mt-2 space-y-1">
                  <Bar label="综合国力" value={n.powerScore ?? 0}
                    color="#f2c14e" />
                  <Bar label="影响力" value={n.influence ?? 0}
                    color="#3fe0c5" />
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                  人口{fmt(n.pop)} · 领土{fmt(n.landCells)}格 · 国库
                  {fmt(n.treasury)} · 军费{fmt(n.militarySpend ?? 0)}/年
                  {cap ? ` · 首都${cap.cityName}` : ""}
                  {n.powerTags?.length
                    ? ` · ${n.powerTags.join(" / ")}` : ""}
                  {n.successorOf ? " · 继承国" : ""}
                </div>
              </button>
            );
          })}
          {(state.worldOrder?.entries ?? []).length > 0 && (
            <div className="rounded-xl bg-[var(--surface2)] p-3 text-xs leading-relaxed text-[var(--dim)]">
              世界格局由经济、科技、治理、文化、地理与稳定共同决定；
              小国也能凭商业、科技、外交与文化赢得影响力。霸权与中心
              称号随真实实力动态易主。
            </div>
          )}
        </div>
      )}

      {sub === "empire" && (
        <div className="space-y-2">
          {nations.length > 0 && (
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1">
              {nations.map((n) => (
                <button key={n.id} type="button" aria-label={`选择${n.name}`}
                  aria-pressed={nation?.id === n.id}
                  onClick={() => setNationId(n.id)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs ${
                    nation?.id === n.id
                      ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]"
                      : "bg-[var(--surface2)] text-[var(--dim)]"}`}>
                  {n.isEmpire ? "👑 " : ""}{n.name}
                </button>
              ))}
            </div>
          )}
          {!nation && (
            <Empty text="尚无国家与行省。国家形成后会按聚落群划分京畿、行省、封地、自治领、边疆与海外领地，任命真实的地方长官并承担行政成本。" />
          )}
          {nation && (
            <>
              <div className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="font-bold">
                  {nation.isEmpire ? "👑 " : ""}{nation.name}
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                    {FORM_LABELS[nation.form ?? "central"]} ·{" "}
                    {LIFECYCLE_LABELS[nation.lifecycle ?? "founding"]}
                    {nation.isEmpire && nation.empireSince
                      ? ` · ${nation.empireSince}年称帝` : ""}
                  </span>
                </div>
                <div className="mt-2 space-y-1">
                  <Bar label="帝国综合" value={nation.empireScore ?? 0}
                    color="#f2c14e" />
                  <div className="text-[11px] text-[var(--dim)]">
                    由领土、人口、行政、经济与文化五维共同判定
                    {(nation.empireStreak ?? 0) > 0 && !nation.isEmpire
                      ? ` · 已连续达标${nation.empireStreak}年` : ""}
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
                  <span>国库 {fmt(nation.treasury)}</span>
                  <span>储备粮 {fmt(nation.reserves?.food ?? 0)}</span>
                  <span>行政成本 {fmt(nation.adminCost ?? 0)}/年</span>
                  <span>军费 {fmt(nation.militarySpend ?? 0)}/年</span>
                  <span>国债 {fmt(nation.debt ?? 0)}</span>
                  <span>汇率 {nation.exchangeRate
                    ? nation.exchangeRate.toFixed(2) : "无货币"}</span>
                  <span>信用评级 {Math.round(nation.creditRating ?? 0)}</span>
                  <span>贸易差额 {fmt(nation.tradeBalance ?? 0)}</span>
                  <span>稳定 {Math.round(nation.stability)} · 满意{" "}
                    {Math.round(nation.satisfaction)}</span>
                  <span>货币 {nation.currencyName ?? "物物交换"}</span>
                </div>
              </div>
              {provinces.filter((p) => p.nationId === nation.id)
                .map((p) => {
                  const cap = tribeOf(p.capitalTribeId);
                  return (
                    <div key={p.id}
                      className="rounded-xl bg-[var(--surface2)] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold">
                          {p.name}
                          <span className="ml-2 text-xs font-normal text-[var(--accent)]">
                            {PROVINCE_KIND[p.kind]}
                          </span>
                        </span>
                        {cap && (
                          <button type="button"
                            aria-label={`在地图上定位${p.name}`}
                            onClick={() => onLocate(cap.x, cap.y)}
                            className="shrink-0 rounded-full bg-black/30 px-2.5 py-1 text-xs">
                            📍 定位
                          </button>
                        )}
                      </div>
                      <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                        首府{p.capitalName} · 人口{fmt(p.pop)} · 领土
                        {fmt(p.landCells)}格 · 预算{fmt(p.budget)} ·
                        上缴{fmt(p.taxRemitted)} · 行政成本
                        {fmt(p.adminCost)}
                        <br />
                        {p.cultureNote}；{p.resourcesNote}
                      </div>
                      <div className="mt-2 space-y-1">
                        <Bar label="治理难度" value={p.governDifficulty}
                          color="#e4572e" />
                        <Bar label="自治度" value={p.autonomy}
                          color="#f2c14e" />
                        <Bar label="忠诚" value={p.loyalty} />
                        <Bar label="动荡" value={p.unrest} color="#e4572e" />
                      </div>
                      {p.governorName && (
                        <button type="button"
                          aria-label={`查看长官${p.governorName}`}
                          onClick={() => p.governorId != null &&
                            onResident(p.governorId)}
                          className="mt-2 block text-left text-xs text-[var(--dim)]">
                          长官 <span className="font-bold text-[var(--text)]">
                            {p.governorName}</span>
                          （能力{Math.round(p.govCompetence ?? 0)} ·
                          忠诚{Math.round(p.govLoyalty ?? 0)} ·
                          野心{Math.round(p.govAmbition ?? 0)}）
                          {p.govGoal ? ` — ${p.govGoal}` : ""}
                        </button>
                      )}
                      {p.history.length > 0 && (
                        <div className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                          {p.history.slice(-2).join("；")}
                        </div>
                      )}
                    </div>
                  );
                })}
            </>
          )}
        </div>
      )}

      {sub === "military" && (
        <div className="space-y-2">
          {(state.stateWars ?? []).filter((w) => w.phase === "war")
            .map((w) => (
              <button key={w.id} type="button"
                aria-label={`定位战争${w.cause}`}
                onClick={() => onLocate(w.x, w.y)}
                className="block w-full rounded-xl bg-[#3a1d2e] p-3 text-left">
                <div className="font-bold text-[#ffb09a]">
                  ⚔️ {nations.find((n) => n.id === w.a)?.name ?? "?"} ×{" "}
                  {nations.find((n) => n.id === w.b)?.name ?? "?"}
                </div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  {w.startYear}年开战 · 起因：{w.cause} · 疲惫
                  {Math.round(w.exhaustionA)}/{Math.round(w.exhaustionB)} ·
                  伤亡约{fmt(w.casualtiesA + w.casualtiesB)}人。
                  长期战争将拖垮财政与民心。
                </div>
              </button>
            ))}
          {armies.length === 0 && (
            <Empty text="尚无组织的军事力量。国家建立后会从真实居民中征募民兵、常备军、守备与海军，军费由国库与储备真实支付，士兵脱离生产、战后返乡。" />
          )}
          {[...armies].sort((a, b) => b.size - a.size).map((a) => {
            const home = tribeOf(a.homeTribeId);
            const nationOfArmy = nations.find((n) => n.id === a.nationId);
            return (
              <div key={a.id} className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">
                    {a.kind === "navy" ? "⚓" : a.kind === "garrison"
                      ? "🏰" : a.kind === "militia" ? "🛡️" : "⚔️"} {a.name}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                      {ARMY_KIND[a.kind]} · {nationOfArmy?.name ?? ""}
                    </span>
                  </span>
                  {home && (
                    <button type="button" aria-label={`定位${a.name}`}
                      onClick={() => onLocate(home.x, home.y)}
                      className="shrink-0 rounded-full bg-black/30 px-2.5 py-1 text-xs">
                      📍
                    </button>
                  )}
                </div>
                <div className="mt-1 text-xs text-[var(--dim)]">
                  {a.size}人 · 驻地{home?.cityName ?? ""} · 年维护{fmt(a.upkeep)} ·
                  参战{a.battles}次 · {a.foundedYear}年组建
                  {a.commanderName ? (
                    <>
                      {" "}· 将领{" "}
                      <button type="button"
                        aria-label={`查看将领${a.commanderName}`}
                        onClick={() => a.commanderId != null &&
                          onResident(a.commanderId)}
                        className="font-bold text-[var(--text)] underline">
                        {a.commanderName}
                      </button>
                    </>
                  ) : ""}
                </div>
                <div className="mt-2 space-y-1">
                  <Bar label="训练" value={a.training} />
                  <Bar label="士气" value={a.morale} color="#f2c14e" />
                  <Bar label="装备" value={a.equipment} color="#9aa7b8" />
                </div>
                {a.history.length > 0 && (
                  <div className="mt-1.5 text-xs text-[var(--dim)]">
                    {a.history.slice(-2).join("；")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sub === "ships" && (
        <div className="space-y-2">
          {ships.length === 0 && (
            <Empty text="尚无船只。沿海部落掌握航海与造船后，会用真实木材、兽皮与矿石、由船匠在船坞中建造渔船、商船、远洋船与探险船；船员从居民中抽调。" />
          )}
          {[...ships].sort((a, b) =>
            b.distanceSailed - a.distanceSailed).map((sh) => {
            const cargo = Object.entries(sh.cargo)
              .filter(([, v]) => (v ?? 0) > 0.5)
              .map(([k, v]) =>
                `${RESOURCE_LABELS[k as keyof typeof RESOURCE_LABELS]}${Math.round(v ?? 0)}`)
              .join("、");
            return (
              <div key={sh.id} className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">
                    {sh.kind === "ocean" ? "🚢" : sh.kind === "explorer"
                      ? "🧭" : sh.kind === "warship" ? "⚔️"
                      : sh.kind === "fishing" ? "🎣" : "⛵"} {sh.name}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                      {SHIP_KIND[sh.kind]} · {sh.ownerName}
                    </span>
                  </span>
                  <button type="button" aria-label={`定位${sh.name}`}
                    onClick={() => onLocate(sh.x, sh.y)}
                    className="shrink-0 rounded-full bg-black/30 px-2.5 py-1 text-xs">
                    📍
                  </button>
                </div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  母港{sh.homePort} ·{" "}
                  {sh.phase === "building"
                    ? `建造中 ${Math.round(sh.buildProgress / Math.max(sh.buildNeeded, 1) * 100)}%`
                    : sh.phase === "repair" ? "维修中"
                    : `${MISSION[sh.mission]}${sh.toTribeId != null ? ` → ${tribeOf(sh.toTribeId)?.cityName ?? ""}` : ""}`}
                  {" "}· 船员{sh.crewIds.length}人
                  {sh.passengerIds.length
                    ? ` · 乘客${sh.passengerIds.length}人` : ""}
                  {sh.captainName ? (
                    <>
                      {" "}· 船长{" "}
                      <button type="button"
                        aria-label={`查看船长${sh.captainName}`}
                        onClick={() => sh.captainId != null &&
                          onResident(sh.captainId)}
                        className="font-bold text-[var(--text)] underline">
                        {sh.captainName}
                      </button>
                    </>
                  ) : ""}
                  <br />
                  航程{fmt(sh.distanceSailed)}格 · 远航{sh.voyages}次 ·
                  {sh.foundedYear}年建造
                  {cargo ? ` · 载货：${cargo}` : " · 空载"}
                </div>
                <Bar label="耐久" value={sh.durability}
                  color={sh.durability < 35 ? "#e4572e" : "#3fe0c5"} />
                {sh.history.length > 0 && (
                  <div className="mt-1.5 text-xs text-[var(--dim)]">
                    {sh.history.slice(-2).join("；")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sub === "discovery" && (
        <div className="space-y-2">
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="mb-2 font-bold">各文明的已知世界</div>
            <div className="space-y-1.5">
              {[...(state.civs ?? [])].filter((c) => c.alive)
                .sort((a, b) => (b.knownCells ?? 0) - (a.knownCells ?? 0))
                .slice(0, 12).map((c) => (
                  <div key={c.id}>
                    <Bar label={c.name}
                      value={(c.knownCells ?? 0) / (W * H) * 100}
                      color={c.color} />
                    <div className="mt-0.5 pl-20 text-[11px] text-[var(--dim)]">
                      已知陆地{c.knownLand ?? 0}格 · 已接触
                      {(c.contactCivs ?? []).length}个文明
                      {c.firstOceanYear
                        ? ` · ${c.firstOceanYear}年首次远洋` : ""}
                    </div>
                  </div>
                ))}
            </div>
            <div className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
              地理知识只能靠探险、航行归来、商贸与地图交易获得；
              探险队失踪，知识也随之沉没。在地图「已知世界」图层
              可看到每个文明眼中的世界。
            </div>
          </div>
          {(state.expeditions ?? [])
            .filter((e) => e.phase === "out" || e.phase === "return")
            .map((e) => (
              <button key={e.id} type="button" aria-label={`定位探险队${e.leaderName}`}
                onClick={() => onLocate(e.x, e.y)}
                className="block w-full rounded-xl bg-[var(--surface2)] p-3 text-left">
                <div className="font-bold">
                  🧭 {e.leaderName}探险队
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                    {e.kind === "sea" ? "海上探险" : "陆地探险"} ·{" "}
                    {e.phase === "out" ? "向外探索" : "返程中"}
                  </span>
                </div>
                <div className="mt-1 text-xs text-[var(--dim)]">
                  领袖{e.leaderName} · 队员{e.memberIds.length}人 · 补给
                  {Math.round(e.supplies)} · 经费{fmt(e.funding)} ·{" "}
                  {e.startedYear}年出发
                  {e.discoveries.length
                    ? ` · 已发现：${e.discoveries.slice(-2).join("、")}` : ""}
                </div>
              </button>
            ))}
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="mb-2 font-bold">🌍 地理大发现时间轴</div>
            {(state.geoTimeline ?? []).length === 0 && (
              <div className="text-sm text-[var(--dim)]">
                尚未有记录。首次远洋、新大陆、文明首次接触与海外聚落
                都会记入这里与永久历史档案。
              </div>
            )}
            <div className="space-y-2">
              {[...(state.geoTimeline ?? [])].reverse().slice(0, 40)
                .map((g) => (
                  <div key={g.id} className="text-sm leading-relaxed">
                    <span className="font-bold text-[var(--accent)]">
                      {g.year}年
                    </span>{" "}
                    <span className="rounded bg-black/30 px-1.5 py-0.5 text-[11px]">
                      {g.kind}
                    </span>{" "}
                    <span className="font-bold">{g.title}</span>
                    <div className="text-xs text-[var(--dim)]">{g.body}</div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {sub === "overseas" && (
        <div className="space-y-2">
          {overseas.length === 0 && (
            <Empty text="尚无海外聚落。当远洋船队、人口与财政足够，且目标海岸已被探索获知时，移民会乘船真实迁出，建立贸易站、港口城市或移民聚落；长期发展后可能自治乃至独立建国。" />
          )}
          {overseas.map((o) => {
            const tribe = tribeOf(o.tribeId);
            const mother = civOf(o.motherCivId);
            return (
              <div key={o.id} className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">
                    {o.kind === "portCity" ? "🏙️" : o.kind === "tradingPost"
                      ? "🏪" : o.kind === "autonomous" ? "🕊️" : "🌱"} {o.name}
                    <span className="ml-2 text-xs font-normal text-[var(--accent)]">
                      {OVERSEAS_KIND[o.kind]}
                    </span>
                  </span>
                  {tribe && (
                    <button type="button" aria-label={`定位${o.name}`}
                      onClick={() => onLocate(tribe.x, tribe.y)}
                      className="shrink-0 rounded-full bg-black/30 px-2.5 py-1 text-xs">
                      📍
                    </button>
                  )}
                </div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  {o.foundedYear}年由{mother?.name ?? "母文明"}移民建立
                  {tribe ? (
                    <>
                      {" "}· 现属部落{" "}
                      <button type="button" aria-label={`查看部落${tribe.name}`}
                        onClick={() => onTribe(tribe.id)}
                        className="font-bold text-[var(--text)] underline">
                        {tribe.name}
                      </button>
                    </>
                  ) : ""}
                </div>
                <div className="mt-2 space-y-1">
                  <Bar label="本地认同" value={o.identity} color="#a3e635" />
                  <Bar label="自治度" value={o.autonomy} color="#f2c14e" />
                  <Bar label="对母国忠诚" value={o.loyalty} />
                  <Bar label="补给依赖" value={o.supplyNeed * 100}
                    color="#e4572e" />
                </div>
                {o.history.length > 0 && (
                  <div className="mt-1.5 text-xs text-[var(--dim)]">
                    {o.history.slice(-2).join("；")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sub === "trade" && (
        <div className="space-y-2">
          {(state.crises ?? []).filter((c) => c.endedYear == null)
            .map((c) => (
              <div key={c.id} className="rounded-xl bg-[#3a1d2e] p-3">
                <div className="font-bold text-[#ffb09a]">📉 {c.name}</div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  {c.startedYear}年爆发 · 严重程度{Math.round(c.severity)}。
                  {c.cause}贸易中断与短缺将持续到经济复苏。
                </div>
              </div>
            ))}
          {companies.length === 0 && (
            <Empty text="尚无商会、贸易公司或银行。贸易规模、货币与金融科技成熟后，商人会以真实财产出资组建商业组织，开展借贷、投资与跨地区经营，也可能破产。" />
          )}
          {[...companies].sort((a, b) => b.assets - a.assets).map((c) => {
            const home = tribeOf(c.homeTribeId);
            return (
              <div key={c.id} className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">
                    {c.kind === "bank" ? "🏦" : c.kind === "company"
                      ? "🏢" : "🤝"} {c.name}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                      {COMPANY_KIND[c.kind]} · {c.homeName}
                    </span>
                  </span>
                  {home && (
                    <button type="button" aria-label={`定位${c.name}`}
                      onClick={() => onLocate(home.x, home.y)}
                      className="shrink-0 rounded-full bg-black/30 px-2.5 py-1 text-xs">
                      📍
                    </button>
                  )}
                </div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  资产{fmt(c.assets)} · 负债{fmt(c.debt)} · 成员
                  {c.memberIds.length}人 · 经营范围{Math.round(c.reach)} ·
                  年成本{fmt(c.operatingCost)} · 信用
                  {Math.round(c.creditRating)} · {c.foundedYear}年创立
                  {c.founderName ? ` · 创始人${c.founderName}` : ""}
                </div>
                {c.history.length > 0 && (
                  <div className="mt-1.5 text-xs text-[var(--dim)]">
                    {c.history.slice(-2).join("；")}
                  </div>
                )}
              </div>
            );
          })}
          {(state.loans ?? []).filter((l) => l.status === "open")
            .length > 0 && (
            <div className="rounded-xl bg-[var(--surface2)] p-3">
              <div className="mb-2 font-bold">💳 在贷信用</div>
              <div className="space-y-1.5 text-xs leading-relaxed text-[var(--dim)]">
                {(state.loans ?? []).filter((l) => l.status === "open")
                  .slice(0, 12).map((l) => (
                    <div key={l.id}>
                      {l.lenderName} → {l.borrowerName}：本金
                      {fmt(l.principal)}，年息
                      {Math.round(l.rate * 100)}%，已还{fmt(l.repaid)}，
                      {l.dueYear}年到期
                    </div>
                  ))}
              </div>
            </div>
          )}
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="mb-2 font-bold">🧾 统一交易账本（近期）</div>
            {(state.ledger ?? []).length === 0 && (
              <div className="text-sm text-[var(--dim)]">
                尚无交易记录。贸易、关税、军费、造船、贷款与赔款
                都会记入统一账本，防止物资重复计入或凭空消失。
              </div>
            )}
            <div className="space-y-1.5 text-xs leading-relaxed text-[var(--dim)]">
              {[...(state.ledger ?? [])].reverse().slice(0, 24).map((e) => (
                <div key={e.id}>
                  <span className="font-bold text-[var(--accent)]">
                    {e.year}年
                  </span>{" "}
                  <span className="rounded bg-black/30 px-1.5 py-0.5 text-[11px]">
                    {e.kind}
                  </span>{" "}
                  {e.from} → {e.to}：{e.detail}
                  {e.value ? `（价值${fmt(e.value)}）` : ""}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {sub === "replay" && <NationReplay state={state} />}
    </div>
  );
}

function NationReplay({ state }: { state: WorldState }) {
  const snaps = state.nationHistory ?? [];
  const [idx, setIdx] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cur = idx == null ? snaps.length - 1
    : Math.min(idx, snaps.length - 1);
  const snap = snaps[cur];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !snap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const owners: number[] = [];
    for (const part of snap.rle.split(",")) {
      const [id, count] = part.split(":").map(Number);
      for (let i = 0; i < (count ?? 0); i++) owners.push(id ?? 0);
    }
    const nationColor = new Map((state.states ?? [])
      .map((n) => [n.id, n.flag.color]));
    const cw = canvas.width / W, ch = canvas.height / H;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const biome = state.biomes[y * W + x];
      const owner = owners[y * W + x] ?? 0;
      ctx.fillStyle = biome === "D" ? "#101736"
        : biome === "S" ? "#1b2a5e"
        : owner ? nationColor.get(owner) ?? "#5a5f8a"
        : "#2c3358";
      ctx.fillRect(x * cw, y * ch, Math.ceil(cw), Math.ceil(ch));
    }
  }, [snap, state.biomes, state.states]);

  if (!snaps.length) {
    return (
      <Empty text="尚无疆域快照。国家疆域每十年记录一次，之后可在此回放各国版图的扩张、收缩与更替。" />
    );
  }
  return (
    <div className="space-y-2">
      <div className="rounded-xl bg-[var(--surface2)] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-bold">🗺 {snap?.year}年国家疆域</span>
          <span className="text-xs text-[var(--dim)]">
            灰蓝为无国家地区 · 颜色为各国旗帜色
          </span>
        </div>
        <canvas ref={canvasRef} width={W * 6} height={H * 6}
          className="w-full rounded-lg" aria-label="国家疆域回放地图" />
        <input type="range" min={0} max={snaps.length - 1} value={cur}
          aria-label="选择疆域回放年份"
          onChange={(e) => setIdx(Number(e.target.value))}
          className="mt-3 w-full" />
        <div className="flex justify-between text-xs text-[var(--dim)]">
          <span>{snaps[0]?.year}年</span>
          <span>{snaps[snaps.length - 1]?.year}年</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(state.states ?? []).map((n) => (
          <span key={n.id}
            className="rounded-full px-2.5 py-1 text-xs"
            style={{ background: n.flag.color, color: "#fff" }}>
            {n.flag.symbol} {n.name}{n.alive ? "" : "（已灭亡）"}
          </span>
        ))}
      </div>
    </div>
  );
}
