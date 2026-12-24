import { useState } from "react";
import {
  ADV_TECH_DEFS, BUILDING_LABELS, CITY_TIER_LABELS, ERAS, ERA_SCORE,
  POLITY_LABELS, RESOURCE_LABELS, readinessOf,
  type BuildingKind, type Nation, type Tribe, type WorldState,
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

type Sub = "states" | "econ" | "diplo" | "dynasty" | "era" | "figures" | "chronicle";

export function StatePanel({ state, selectedId, onSelect, onLocate, onTribe, onResident }: {
  state: WorldState;
  selectedId: number | null;
  onSelect: (id: number) => void;
  onLocate: (x: number, y: number) => void;
  onTribe: (id: number) => void;
  onResident: (id: number) => void;
}) {
  const [sub, setSub] = useState<Sub>("states");
  const nations = (state.states ?? []).filter((n) => n.alive);
  const deadNations = (state.states ?? []).filter((n) => !n.alive);
  const nation = nations.find((n) => n.id === selectedId) ?? nations[0] ?? null;
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const tribePop = (t: Tribe) => (state.residents ?? [])
    .filter((p) => p.tribeId === t.id).reduce((a, p) => a + p.n, 0);
  const tabs: [Sub, string][] = [
    ["states", "国家"], ["econ", "经济排行"], ["diplo", "外交网络"],
    ["dynasty", "王朝世系"], ["era", "时代分布"], ["figures", "人物档案馆"],
    ["chronicle", "编年史"],
  ];
  return (
    <div>
      <h2 className="font-display text-xl font-black">国家与早期帝国</h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        国家只能在人口、经济、领土、治理与科技共同达标并持续数年后自然诞生；
        政体、货币、法律与外交都由居民自己的行为推动。
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" aria-label={`查看${label}`} aria-pressed={sub === t}
            onClick={() => setSub(t)}
            className={`rounded-full px-3 text-xs ${sub === t ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
            {label}
          </button>
        ))}
      </div>

      {sub === "states" && (
        <div className="mt-4">
          {nations.length === 0 && (
            <p className="rounded-2xl border border-[var(--border)] p-3 text-sm leading-relaxed">
              尚无国家诞生。部落正在积累建国条件——下方是各部落的五维建国进程，
              全部达标并持续数年后，国家将自行出现，无需造物主推动。
            </p>
          )}
          <div className="space-y-2">
            {[...nations].sort((a, b) => b.pop - a.pop).map((n) => (
              <button key={n.id} type="button" aria-label={`查看国家${n.name}`}
                onClick={() => onSelect(n.id)}
                className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${n.id === nation?.id ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"}`}>
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-xl text-white shadow"
                  style={{ background: `linear-gradient(135deg, ${n.flag.color}, ${n.flag.color}88)` }}>
                  {n.flag.symbol}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{n.name}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                      {POLITY_LABELS[n.polity]} · 都{n.capitalName}
                      {n.vassalOf ? " · 附属国" : ""}{n.federationId ? " · 联邦成员" : ""}
                    </span>
                  </span>
                  <span className="block text-xs text-[var(--dim)]">
                    {n.rulerName}（{n.dynasty}）· {n.currencyKind !== "none" ? n.currencyName : "以物易物"} ·
                    满意度{n.satisfaction.toFixed(0)} · {n.tribeIds.length}个部落
                  </span>
                </span>
                <span className="text-right text-sm"><b>{fmt(n.pop)}</b>
                  <span className="block text-xs text-[var(--dim)]">人口</span></span>
              </button>
            ))}
          </div>

          {nation && (
            <NationDetail state={state} nation={nation} tribePop={tribePop}
              onLocate={onLocate} onTribe={onTribe} onResident={onResident}
              onSelect={onSelect} />
          )}

          <ReadinessList state={state} tribes={tribes} />

          {deadNations.length > 0 && (
            <div className="mt-5">
              <h3 className="font-display font-black">已灭亡的国家</h3>
              {deadNations.map((n) => (
                <p key={n.id} className="mt-1.5 text-sm text-[var(--dim)]">
                  <span style={{ color: n.flag.color }}>{n.flag.symbol}</span> {n.name}
                  （{n.foundedYear}–{n.diedYear}年 · {POLITY_LABELS[n.polity]} · 都{n.capitalName}）
                  ——{n.history[n.history.length - 1] ?? ""}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {sub === "econ" && <EconView nations={nations} onSelect={(id) => { onSelect(id); setSub("states"); }} />}
      {sub === "diplo" && <DiploView state={state} nations={nations} />}
      {sub === "dynasty" && <DynastyView state={state} nations={nations} onResident={onResident} />}
      {sub === "era" && <EraView state={state} />}
      {sub === "figures" && <FiguresView state={state} onResident={onResident} />}
      {sub === "chronicle" && <ChronicleView state={state} />}
    </div>
  );
}

function NationDetail({ state, nation: n, tribePop, onLocate, onTribe, onResident, onSelect }: {
  state: WorldState; nation: Nation;
  tribePop: (t: Tribe) => number;
  onLocate: (x: number, y: number) => void;
  onTribe: (id: number) => void;
  onResident: (id: number) => void;
  onSelect: (id: number) => void;
}) {
  const members = n.tribeIds
    .map((id) => (state.tribes ?? []).find((t) => t.id === id))
    .filter((t): t is Tribe => !!t && t.alive);
  const capital = members.find((t) => t.id === n.capitalTribeId);
  const ruler = (state.residents ?? []).find((p) => p.id === n.rulerId);
  const heir = (state.residents ?? []).find((p) => p.id === n.heirId);
  const relations = (state.stateRelations ?? [])
    .filter((d) => d.a === n.id || d.b === n.id)
    .map((d) => {
      const other = (state.states ?? []).find((x) => x.id === (d.a === n.id ? d.b : d.a));
      return { d, other };
    }).filter(({ other }) => other?.alive);
  return (
    <div className="mt-5 rounded-2xl bg-black/25 p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl text-3xl text-white shadow-lg"
          style={{ background: `linear-gradient(135deg, ${n.flag.color}, ${n.flag.color}77)` }}>
          {n.flag.symbol}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-lg font-black">{n.name}</h3>
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            {n.foundedYear}年建国 · {POLITY_LABELS[n.polity]} · 旗帜{n.flag.pattern} ·
            定都{n.capitalName} · 领土{n.landCells}格 · 人口{fmt(n.pop)}
            {n.vassalOf ? ` · 附属于${(state.states ?? []).find((x) => x.id === n.vassalOf)?.name ?? ""}` : ""}
          </p>
          <p className="mt-1 text-sm leading-relaxed">{n.foundingNote}</p>
        </div>
        {capital && (
          <button type="button" aria-label={`在地图上定位${n.name}首都`}
            onClick={() => onLocate(capital.x, capital.y)}
            className="shrink-0 rounded-full border border-[var(--border)] px-2.5 text-xs">定位首都</button>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-xl bg-black/25 p-2.5">
          <p className="text-xs text-[var(--dim)]">统治者（{n.dynasty} · {s_years(state, n.rulerSince)}）</p>
          {ruler ? (
            <button type="button" aria-label={`查看统治者${ruler.name}档案`}
              onClick={() => onResident(ruler.id)} className="font-bold text-[var(--accent)]">
              {ruler.name} · {ruler.age.toFixed(0)}岁
            </button>
          ) : <p className="font-bold">{n.rulerName}</p>}
          <p className="text-xs text-[var(--dim)]">
            理念「{n.ideology}」· {n.goal}
            {heir ? ` · 继承人${heir.name}` : " · 继承人未定"}
          </p>
        </div>
        <div className="rounded-xl bg-black/25 p-2.5">
          <p className="text-xs text-[var(--dim)]">社会阶层</p>
          <div className="mt-1 flex h-3 overflow-hidden rounded-full" role="img"
            aria-label={`贵族${n.strata.noble}% 官员${n.strata.official}% 平民${n.strata.commoner}%`}>
            <span style={{ width: `${n.strata.noble}%`, background: "#f2c14e" }} />
            <span style={{ width: `${n.strata.official}%`, background: "#3fe0c5" }} />
            <span style={{ width: `${n.strata.commoner}%`, background: "#5b8def" }} />
          </div>
          <p className="mt-1 text-xs text-[var(--dim)]">
            贵族{n.strata.noble}% · 官员{n.strata.official}% · 平民{n.strata.commoner}%
          </p>
        </div>
      </div>

      <div className="mt-3 space-y-1.5">
        <Bar label="合法性" value={n.legitimacy} color="#f2c14e" />
        <Bar label="稳定性" value={n.stability} />
        <Bar label="满意度" value={n.satisfaction} color="#7bc96f" />
      </div>

      <h4 className="mt-4 font-display font-black">官员</h4>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        {n.officials.map((o) => (
          <button key={o.role} type="button" aria-label={`查看${o.role}${o.name}档案`}
            onClick={() => onResident(o.residentId)}
            className="rounded-xl border border-[var(--border)] px-2.5 py-1.5 text-left text-xs">
            <span className="text-[var(--dim)]">{o.role}</span> <b>{o.name}</b>
            <span className="block text-[var(--dim)]">能力{o.competence} · {o.since}年上任</span>
          </button>
        ))}
        {n.officials.length === 0 && <p className="text-sm text-[var(--dim)]">尚无官员任命。</p>}
      </div>

      <h4 className="mt-4 font-display font-black">财政与货币</h4>
      <div className="mt-1.5 space-y-1 text-sm leading-relaxed">
        <p>
          货币：<b>{n.currencyKind === "metal" ? `金属货币「${n.currencyName}」`
            : n.currencyKind === "commodity" ? `商品货币「${n.currencyName}」` : "以物易物"}</b>
          {n.currencyKind !== "none" && <>
            {" "}· 流通量{fmt(n.coinSupply)} · 物价水平{n.priceLevel.toFixed(2)}
            · 通胀{n.inflation > 0 ? "+" : ""}{n.inflation.toFixed(1)}% · 工资{n.wage.toFixed(1)}
          </>}
        </p>
        <p>
          国库 <b className={n.treasury < 0 ? "text-red-300" : ""}>{fmt(n.treasury)}</b>
          {" "}· 税率{(n.taxRate * 100).toFixed(1)}% · 年收入{fmt(n.budget.income)}
          · 产出{n.output}（{n.outputTrend >= 0 ? "繁荣 +" : "衰退 "}{n.outputTrend.toFixed(1)}%）
        </p>
        <p className="text-xs text-[var(--dim)]">
          预算：基建{fmt(n.budget.infra)} · 军事{fmt(n.budget.military)} ·
          赈济{fmt(n.budget.relief)} · 行政{fmt(n.budget.admin)} ·
          国家储备 {(Object.keys(n.reserves) as (keyof typeof n.reserves)[])
            .filter((k) => n.reserves[k] > 4)
            .map((k) => `${RESOURCE_LABELS[k]}${fmt(n.reserves[k])}`).join("、") || "空"}
        </p>
      </div>

      <h4 className="mt-4 font-display font-black">法律与司法</h4>
      <div className="mt-1.5 space-y-1.5">
        {n.laws.map((law) => (
          <div key={law.id} className="rounded-xl border border-[var(--border)] p-2.5 text-sm">
            <p><b>《{law.name}》</b>
              <span className="ml-2 text-xs text-[var(--dim)]">
                {law.domain}制度 · {law.enactedYear}年颁布
                {law.revisedYear > law.enactedYear ? ` · ${law.revisedYear}年修订` : ""}
                · 执行力度{law.strictness}
              </span></p>
            <p className="text-xs leading-relaxed text-[var(--dim)]">{law.origin}</p>
          </div>
        ))}
        <p className="text-xs text-[var(--dim)]">
          法庭累计受理{n.court.cases}起 · 已结{n.court.resolved}起 · 积压{n.court.backlog}起
        </p>
      </div>

      <h4 className="mt-4 font-display font-black">城市与部落</h4>
      <div className="mt-1.5 space-y-1.5">
        {members.map((t) => (
          <div key={t.id} className="rounded-xl border border-[var(--border)] p-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-label={`查看部落${t.name}`} onClick={() => onTribe(t.id)}
                className="font-bold text-[var(--accent)]">
                {t.id === n.capitalTribeId ? "★ " : ""}{t.cityName}
              </button>
              <span className="text-xs text-[var(--dim)]">
                {CITY_TIER_LABELS[t.urban?.tier ?? 0]} · {t.urban?.industry} · {t.name} ·
                {fmt(tribePop(t))}人 · 卫生{t.urban?.sanitation.toFixed(0)} ·
                基建{t.urban?.infra.toFixed(0)}
                {(t.indepPressure ?? 0) > 46 ? ` · 独立倾向${t.indepPressure.toFixed(0)}` : ""}
              </span>
              <button type="button" aria-label={`在地图上定位${t.cityName}`}
                onClick={() => onLocate(t.x, t.y)}
                className="ml-auto rounded-full border border-[var(--border)] px-2 text-xs">定位</button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              建筑：{Object.entries(t.urban?.buildings ?? {})
                .filter(([, v]) => v > 0)
                .map(([k, v]) => `${BUILDING_LABELS[k as BuildingKind] ?? k}×${v}`).join("、") || "无"}
              {(t.settlements ?? []).length > 0 &&
                ` · 外围聚落${t.settlements.map((st) => `${st.name}(${CITY_TIER_LABELS[st.tier]})`).join("、")}`}
            </p>
            {t.urban?.project && (
              <p className="mt-0.5 text-xs text-[var(--teal)]">
                在建{BUILDING_LABELS[t.urban.project.kind]}：
                {t.urban.project.phase === "plan" ? "规划中"
                  : t.urban.project.phase === "transport"
                    ? `运输材料中${t.urban.project.stalled ? "（停工待料）" : ""}`
                    : `施工中 ${Math.round(t.urban.project.progress / t.urban.project.needed * 100)}%`}
                （{t.urban.project.startedYear}年开工）
              </p>
            )}
          </div>
        ))}
      </div>

      {relations.length > 0 && (
        <>
          <h4 className="mt-4 font-display font-black">对外关系</h4>
          <div className="mt-1.5 space-y-1 text-sm">
            {relations.map(({ d, other }) => other && (
              <p key={d.a + "-" + d.b}>
                <button type="button" aria-label={`查看国家${other.name}`}
                  onClick={() => onSelect(other.id)} className="font-bold">
                  <span style={{ color: other.flag.color }}>{other.flag.symbol}</span> {other.name}
                </button>
                <span className="ml-2 text-xs text-[var(--dim)]">
                  关系{d.score > 0 ? "+" : ""}{Math.round(d.score)} · 信任{Math.round(d.trust)}
                  {d.alliance ? " · 军事联盟" : ""}{d.tradePact ? " · 贸易协定" : ""}
                  {d.borderPact ? " · 边境协议" : ""}{d.grievance > 18 ? ` · 积怨${Math.round(d.grievance)}` : ""}
                </span>
              </p>
            ))}
          </div>
        </>
      )}

      <h4 className="mt-4 font-display font-black">国家历史</h4>
      <ol className="mt-1.5 space-y-1 text-sm text-[var(--dim)]">
        {[...n.history].reverse().slice(0, 12).map((h, i) => <li key={i}>· {h}</li>)}
      </ol>
    </div>
  );
}
function s_years(state: WorldState, since: number) {
  return `在位${Math.max(0, state.year - since)}年`;
}

function ReadinessList({ state, tribes }: { state: WorldState; tribes: Tribe[] }) {
  const free = tribes.filter((t) => t.stateId == null);
  if (!free.length) return null;
  const rows = free.map((t) => ({ t, r: readinessOf(state, [t]) }))
    .sort((a, b) => b.r.total - a.r.total).slice(0, 6);
  return (
    <div className="mt-5">
      <h3 className="font-display font-black">建国进程（未入国的部落）</h3>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        五维全部达标（综合≥59）并持续4年即可建国；与盟友部落联合时按联盟整体计算。
      </p>
      <div className="mt-2 space-y-2">
        {rows.map(({ t, r }) => (
          <div key={t.id} className="rounded-2xl border border-[var(--border)] p-3">
            <p className="text-sm font-bold">{t.name}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                综合{r.total.toFixed(0)}分 · {fmt(r.popCount)}人
                {(t.stateStreak ?? 0) > 0 ? ` · 已持续达标${t.stateStreak}年` : ""}
                {r.qualifies ? " · 条件已满足" : ""}
              </span>
            </p>
            <div className="mt-1.5 space-y-1">
              <Bar label="人口" value={r.pop} color="#5b8def" />
              <Bar label="经济" value={r.econ} color="#f2c14e" />
              <Bar label="领土" value={r.land} color="#7bc96f" />
              <Bar label="治理" value={r.gov} color="#3fe0c5" />
              <Bar label="科技" value={r.tech} color="#d64f8a" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EconView({ nations, onSelect }: {
  nations: Nation[]; onSelect: (id: number) => void;
}) {
  const ranked = [...nations].sort((a, b) =>
    (b.output + b.treasury * 0.4) - (a.output + a.treasury * 0.4));
  if (!ranked.length) {
    return <p className="mt-4 text-sm text-[var(--dim)]">尚无国家，经济仍以部落物物交换为主。国家诞生后，这里会出现货币、税收与产出排行。</p>;
  }
  return (
    <div className="mt-4 space-y-2">
      {ranked.map((n, i) => (
        <button key={n.id} type="button" aria-label={`查看${n.name}经济详情`}
          onClick={() => onSelect(n.id)}
          className="w-full rounded-2xl border border-[var(--border)] p-3 text-left">
          <p className="font-bold">
            <span className="mr-2 font-display text-[var(--dim)]">{i + 1}</span>
            <span style={{ color: n.flag.color }}>{n.flag.symbol}</span> {n.name}
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">
              {n.outputTrend >= 6 ? "📈 繁荣" : n.outputTrend <= -6 ? "📉 衰退" : "➖ 平稳"}
              {n.inflation > 4 ? " · 通货膨胀" : n.inflation < -3 ? " · 通货紧缩" : ""}
            </span>
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            产出{n.output} · 国库{fmt(n.treasury)} · 年收入{fmt(n.budget.income)} ·
            税率{(n.taxRate * 100).toFixed(1)}% · 货币{n.currencyKind !== "none" ? n.currencyName : "以物易物"}
            {n.currencyKind !== "none" && ` · 物价${n.priceLevel.toFixed(2)} · 通胀${n.inflation > 0 ? "+" : ""}${n.inflation.toFixed(1)}% · 工资${n.wage.toFixed(1)}`}
            {" "}· 满意度{n.satisfaction.toFixed(0)} · 人口{fmt(n.pop)}
          </p>
          <div className="mt-1.5">
            <Bar label="经济规模" value={n.output}
              max={Math.max(1, ...ranked.map((x) => x.output))} color="#f2c14e" />
          </div>
        </button>
      ))}
      <p className="text-xs leading-relaxed text-[var(--dim)]">
        货币由贸易规模催生（商品货币→金属货币），税收来自成员部落的真实盈余，
        工资与赈济把国库的钱送回居民手中；增铸货币会推高物价。
      </p>
    </div>
  );
}

function DiploView({ state, nations }: { state: WorldState; nations: Nation[] }) {
  if (nations.length < 2) {
    return <p className="mt-4 text-sm text-[var(--dim)]">需要至少两个国家，国际格局才会形成。部落间外交见「观察」页。</p>;
  }
  const pos = (i: number) => {
    const angle = (i / nations.length) * Math.PI * 2 - Math.PI / 2;
    return { x: 160 + Math.cos(angle) * 104, y: 112 + Math.sin(angle) * 80 };
  };
  const rels = (state.stateRelations ?? []).filter((d) =>
    nations.some((n) => n.id === d.a) && nations.some((n) => n.id === d.b));
  return (
    <div className="mt-4">
      <svg viewBox="0 0 320 232" className="w-full rounded-2xl bg-black/25" role="img"
        aria-label="国际外交关系网络">
        {rels.map((d) => {
          const ia = nations.findIndex((n) => n.id === d.a);
          const ib = nations.findIndex((n) => n.id === d.b);
          const pa = pos(ia), pb = pos(ib);
          return (
            <line key={`${d.a}-${d.b}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y}
              stroke={d.alliance ? "#3fe0c5" : d.score > 15 ? "#2ea86b"
                : d.score < -15 ? "#e4572e" : "#5a7186"}
              strokeWidth={d.alliance ? 3 : 1 + Math.abs(d.score) / 40}
              strokeDasharray={d.tradePact && !d.alliance ? "6 4" : undefined} />
          );
        })}
        {nations.map((n, i) => {
          const p = pos(i);
          return (
            <g key={n.id}>
              <circle cx={p.x} cy={p.y} r={13 + Math.min(9, n.pop / 130)}
                fill={n.flag.color} stroke="#fff" strokeWidth="1.5" />
              <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fill="#fff">
                {n.flag.symbol}
              </text>
              <text x={p.x} y={p.y + 34} textAnchor="middle" fontSize="11" fill="#e8f1f8">
                {n.name}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="mt-2 text-xs text-[var(--dim)]">
        青绿粗线军事联盟 · 虚线贸易协定 · 绿友好 · 灰中立 · 红敌对。节点大小为人口。
      </p>
      <div className="mt-3 space-y-2">
        {rels.map((d) => {
          const a = nations.find((n) => n.id === d.a) as Nation;
          const b = nations.find((n) => n.id === d.b) as Nation;
          return (
            <div key={`${d.a}-${d.b}`} className="rounded-2xl border border-[var(--border)] p-3 text-sm">
              <p className="font-bold">{a.name} — {b.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  关系{d.score > 0 ? "+" : ""}{Math.round(d.score)} · 信任{Math.round(d.trust)}
                  {d.alliance ? " · 军事联盟" : ""}{d.tradePact ? " · 贸易协定" : ""}
                  {d.borderPact ? " · 边境协议" : ""}
                  {a.vassalOf === b.id ? ` · ${a.name}为附属国` : ""}
                  {b.vassalOf === a.id ? ` · ${b.name}为附属国` : ""}
                  {a.federationId != null && a.federationId === b.federationId ? " · 同属联邦" : ""}
                </span>
              </p>
              {d.mem.length > 0 && (
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  {d.mem.slice(-3).join("；")}
                </p>
              )}
            </div>
          );
        })}
        {(state.federations ?? []).filter((f) => f.alive).map((f) => (
          <p key={f.id} className="text-sm">
            🏛 {f.name}（{f.foundedYear}年成立）：{f.memberIds
              .map((id) => nations.find((n) => n.id === id)?.name ?? "")
              .filter(Boolean).join("、")}
          </p>
        ))}
      </div>
    </div>
  );
}

function DynastyView({ state, nations, onResident }: {
  state: WorldState; nations: Nation[]; onResident: (id: number) => void;
}) {
  if (!nations.length) {
    return <p className="mt-4 text-sm text-[var(--dim)]">尚无国家，王朝世系将在建国后开始记录。</p>;
  }
  return (
    <div className="mt-4 space-y-5">
      {nations.map((n) => (
        <div key={n.id}>
          <h3 className="font-display font-black">
            <span style={{ color: n.flag.color }}>{n.flag.symbol}</span> {n.name}
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">
              现{ n.dynasty}（{n.dynastySince}年起）· {POLITY_LABELS[n.polity]}
            </span>
          </h3>
          <ol className="mt-2 space-y-0">
            {[...n.rulers].reverse().map((ruler, i) => {
              const alive = (state.residents ?? []).some((p) => p.id === ruler.residentId);
              return (
                <li key={`${ruler.residentId}-${ruler.fromYear}`}
                  className="relative border-l-2 border-[var(--border)] pb-3 pl-4">
                  <span className="absolute -left-[7px] top-1 h-3 w-3 rounded-full border-2 border-[var(--surface)]"
                    style={{ background: i === 0 ? "var(--accent)" : n.flag.color }} />
                  {alive ? (
                    <button type="button" aria-label={`查看${ruler.name}档案`}
                      onClick={() => onResident(ruler.residentId)}
                      className="font-bold text-[var(--accent)]">{ruler.name}</button>
                  ) : <span className="font-bold">{ruler.name}</span>}
                  <span className="ml-2 text-xs text-[var(--dim)]">
                    {ruler.house} · {ruler.fromYear}–{ruler.toYear ?? "今"}年 ·
                    经{ruler.how}即位
                  </span>
                  <p className="text-xs leading-relaxed text-[var(--dim)]">{ruler.note}</p>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

function EraView({ state }: { state: WorldState }) {
  const alive = state.civs.filter((c) => c.alive);
  return (
    <div className="mt-4">
      <p className="text-xs leading-relaxed text-[var(--dim)]">
        时代由科技、生产力、人口、经济、文化、制度六项共同判定，不按年份推进；
        不同文明可处于不同时代，崩溃或失传也会倒退。
        新石器需农业、青铜需冶铜、铁器需冶铁、古典需文字+国家+城市。
      </p>
      <ol className="mt-3 space-y-2">
        {ERAS.map((era, i) => (
          <li key={era} className="rounded-2xl border border-[var(--border)] p-3">
            <p className="font-bold">{i + 1}. {era}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                综合评分 ≥ {ERA_SCORE[i]}
              </span></p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {alive.filter((c) => (c.eraIdx ?? 0) === i).map((c) => (
                <span key={c.id} className="rounded-full px-2.5 py-0.5 text-xs font-bold text-white"
                  style={{ background: c.color }}>
                  {c.symbol} {c.name} · {(c.eraScore ?? 0).toFixed(0)}分
                </span>
              ))}
              {alive.every((c) => (c.eraIdx ?? 0) !== i) &&
                <span className="text-xs text-[var(--dim)]">暂无文明处于此时代</span>}
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-4 space-y-3">
        {alive.map((c) => {
          const tribes = (state.tribes ?? []).filter((t) => t.civId === c.id && t.alive);
          const advKnown = ADV_TECH_DEFS.filter((d) =>
            tribes.some((t) => (t.advTechs?.[d.id]?.m ?? 0) >= 22));
          const parts = c.eraParts ?? { tech: 0, prod: 0, pop: 0, econ: 0, culture: 0, inst: 0 };
          return (
            <div key={c.id} className="rounded-2xl bg-black/25 p-3">
              <p className="font-bold">
                <span style={{ color: c.color }}>{c.symbol}</span> {c.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  {ERAS[c.eraIdx ?? 0]} · 综合{(c.eraScore ?? 0).toFixed(0)}分 ·
                  知识存量{Math.round(c.tech)}
                </span>
              </p>
              <div className="mt-2 space-y-1">
                <Bar label="科技" value={parts.tech} color="#2e9be4" />
                <Bar label="生产力" value={parts.prod} color="#7bc96f" />
                <Bar label="人口" value={parts.pop} color="#5b8def" />
                <Bar label="经济" value={parts.econ} color="#f2c14e" />
                <Bar label="文化" value={parts.culture} color="#d64f8a" />
                <Bar label="制度" value={parts.inst} color="#3fe0c5" />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                进阶科技（{advKnown.length}/{ADV_TECH_DEFS.length}）：
                {advKnown.map((d) => d.name).join("、") || "尚在原始科技阶段"}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FiguresView({ state, onResident }: {
  state: WorldState; onResident: (id: number) => void;
}) {
  const [role, setRole] = useState("全部");
  const figures = [...(state.figures ?? [])]
    .sort((a, b) => (b.evaluation ?? 0) - (a.evaluation ?? 0));
  const roles = ["全部", ...Array.from(new Set(figures.map((f) => f.roleType ?? "历史人物")))];
  const shown = role === "全部" ? figures
    : figures.filter((f) => (f.roleType ?? "历史人物") === role);
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-1.5">
        {roles.map((r) => (
          <button key={r} type="button" aria-label={`只看${r}`} aria-pressed={role === r}
            onClick={() => setRole(r)}
            className={`rounded-full px-2.5 text-xs ${role === r ? "bg-[var(--teal)] font-bold text-[#04211c]" : "border border-[var(--border)]"}`}>
            {r}
          </button>
        ))}
      </div>
      {shown.length === 0 && (
        <p className="mt-3 text-sm text-[var(--dim)]">
          档案馆尚空。君主、发明家、商人与思想家将在其事迹足够重要时被载入，
          评价还会随时代变迁而改变。
        </p>
      )}
      <div className="mt-3 space-y-2">
        {shown.slice(0, 40).map((f) => {
          const alive = (state.residents ?? []).some((p) => p.id === f.id);
          return (
            <article key={f.id} className="rounded-2xl border border-[var(--border)] p-3">
              <p className="font-bold">
                {alive ? (
                  <button type="button" aria-label={`查看${f.name}档案`}
                    onClick={() => onResident(f.id)} className="text-[var(--accent)]">
                    {f.name}
                  </button>
                ) : f.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  {f.roleType ?? "历史人物"} · {f.title} · {f.house} ·
                  {f.bornYear}–{f.diedYear ?? "今"}年
                  {f.stateName ? ` · ${f.stateName}` : ` · ${f.tribeName}`}
                </span>
              </p>
              <div className="mt-1.5">
                <Bar label="历史评价" value={f.evaluation ?? 40} color="#f2c14e" />
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">{f.evalNote ?? ""}</p>
              {(f.achievements?.length ? f.achievements : f.deeds).length > 0 && (
                <p className="mt-1 text-sm leading-relaxed">
                  {(f.achievements?.length ? f.achievements : f.deeds).slice(-4).join("；")}
                </p>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function ChronicleView({ state }: { state: WorldState }) {
  const [kind, setKind] = useState("全部");
  const entries = [...(state.chronicle ?? [])].reverse();
  const kinds = ["全部", ...Array.from(new Set(entries.map((e) => e.kind)))];
  const shown = kind === "全部" ? entries : entries.filter((e) => e.kind === kind);
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-1.5">
        {kinds.map((k) => (
          <button key={k} type="button" aria-label={`只看${k}编年`} aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={`rounded-full px-2.5 text-xs ${kind === k ? "bg-[var(--teal)] font-bold text-[#04211c]" : "border border-[var(--border)]"}`}>
            {k}
          </button>
        ))}
      </div>
      {shown.length === 0 && (
        <p className="mt-3 text-sm text-[var(--dim)]">编年史尚空，重大事件发生后会自动记入。</p>
      )}
      <ol className="mt-3 space-y-0">
        {shown.slice(0, 90).map((e) => (
          <li key={e.id} className="relative border-l-2 border-[var(--border)] pb-3 pl-4">
            <span className="absolute -left-[7px] top-1 h-3 w-3 rounded-full bg-[var(--accent)]" />
            <p className="text-xs text-[var(--dim)]">{e.year} 年 · {e.kind}</p>
            <p className="text-sm font-medium leading-relaxed">{e.text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
