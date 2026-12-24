import { useState } from "react";
import {
  DIP_LABELS, HAZARD_LABELS, RESOURCE_LABELS, dipStatusOf,
  type ResourceKind, type Tribe, type WorldState,
} from "../../server/src/sim";
import { cultureColor } from "./PlanetMap";

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");
type Sub = "diplo" | "trade" | "culture" | "timeline" | "reports" | "crisis";

const DIP_COLOR: Record<string, string> = {
  alliance: "#3fe0c5", friendly: "#7bc96f", neutral: "#a3aad0",
  rival: "#f2a03c", hostile: "#e4572e",
};

export function ObservePanel({ state, tribeId, onSelectTribe, onLocate, onResident }: {
  state: WorldState;
  tribeId: number | null;
  onSelectTribe: (id: number) => void;
  onLocate: (x: number, y: number) => void;
  onResident: (id: number) => void;
}) {
  const [sub, setSub] = useState<Sub>("diplo");
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const tribePop = (t: Tribe) => (state.residents ?? [])
    .filter((p) => p.tribeId === t.id).reduce((a, p) => a + p.n, 0);
  const civOf = (t: Tribe) => state.civs.find((c) => c.id === t.civId);
  const nameOf = (id: number) =>
    (state.tribes ?? []).find((t) => t.id === id)?.name ?? "已消亡的部落";
  const tabs: [Sub, string][] = [
    ["diplo", "外交关系图"], ["trade", "贸易与物价"], ["culture", "文化谱系"],
    ["timeline", "部落时间轴"], ["reports", "观察报告"], ["crisis", "冲突与灾害"],
  ];
  return (
    <div>
      <h2 className="font-display text-xl font-black">世界观察</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        部落自己结盟、通婚、行商、开战与议和；这里记录它们真实留下的关系、商路、文化与灾变。
        地图右侧可切换势力 / 外交 / 贸易 / 文化图层。
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" aria-label={`查看${label}`} aria-pressed={sub === t}
            onClick={() => setSub(t)}
            className={`rounded-full px-3 text-xs ${sub === t
              ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]"
              : "border border-[var(--border)]"}`}>
            {label}
          </button>
        ))}
      </div>

      {sub === "diplo" && (
        <DiploView state={state} tribes={tribes} tribePop={tribePop}
          civColor={(t) => civOf(t)?.color ?? "#888"} onSelectTribe={onSelectTribe} />
      )}
      {sub === "trade" && (
        <div className="mt-4 space-y-4">
          <section>
            <h3 className="font-display font-black">在途商队（{(state.caravans ?? []).length}）</h3>
            {(state.caravans ?? []).map((c) => (
              <div key={c.id} className="mt-2 rounded-2xl border border-[var(--border)] p-3 text-sm">
                <p><b>{nameOf(c.fromTribe)} → {nameOf(c.toTribe)}</b>
                  <span className="ml-2 text-xs text-[var(--dim)]">
                    {c.phase === "out" ? "去程" : "返程"} · 进度{Math.round(c.progress * 100)}%
                  </span></p>
                <p className="mt-0.5 text-[var(--dim)]">
                  商人{c.merchantName}载{Object.entries(c.cargo)
                    .map(([k, v]) => `${Math.round(v ?? 0)}份${RESOURCE_LABELS[k as ResourceKind]}`).join("、") || "空车"}
                  ，盼换回{RESOURCE_LABELS[c.getKind]}
                </p>
                {c.merchantId != null && (
                  <button type="button" aria-label={`查看商人${c.merchantName}档案`}
                    onClick={() => onResident(c.merchantId as number)}
                    className="mt-1.5 rounded-full border border-[var(--border)] px-2.5 text-xs">
                    商人档案
                  </button>
                )}
              </div>
            ))}
            {(state.caravans ?? []).length === 0 && (
              <p className="mt-1 text-sm text-[var(--dim)]">
                暂无商队在途。当某部落有盈余、邻人有短缺且关系不敌对时，商人会自己上路。
              </p>
            )}
          </section>
          <section>
            <h3 className="font-display font-black">商路</h3>
            <div className="mt-2 space-y-1.5 text-sm">
              {[...(state.routes ?? [])].sort((a, b) => b.vol - a.vol).map((rt, i) => (
                <p key={i} className="rounded-xl bg-black/25 px-3 py-2">
                  {nameOf(rt.a)} — {nameOf(rt.b)}
                  <span className="ml-2 text-xs text-[var(--dim)]">
                    往来{rt.trips}趟 · 累计货物{fmt(rt.vol)}份
                  </span>
                </p>
              ))}
              {(state.routes ?? []).length === 0 &&
                <p className="text-sm text-[var(--dim)]">商路尚未形成。</p>}
            </div>
          </section>
          <section>
            <h3 className="font-display font-black">各部落特产与物价</h3>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              价格由各部落自身的盈缺决定：越缺越贵，商队正是追着价差走的。
            </p>
            <div className="mt-2 space-y-2">
              {tribes.map((t) => (
                <div key={t.id} className="rounded-2xl border border-[var(--border)] p-3">
                  <button type="button" aria-label={`查看${t.name}详情`}
                    onClick={() => onSelectTribe(t.id)} className="text-left">
                    <b>{t.name}</b>
                    <span className="ml-2 text-xs text-[var(--dim)]">
                      特产{t.specialty}{t.fair ? " · 设有集市⚖" : ""} · 市场繁荣{(t.market ?? 0).toFixed(0)}
                    </span>
                  </button>
                  <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
                    {(Object.keys(RESOURCE_LABELS) as ResourceKind[]).map((k) => (
                      <span key={k} className="rounded-full bg-[var(--surface2)] px-2 py-0.5">
                        {RESOURCE_LABELS[k]} {(t.prices?.[k] ?? 0).toFixed(2)}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {sub === "culture" && (
        <CultureView state={state} tribes={tribes} onSelectTribe={onSelectTribe} />
      )}

      {sub === "timeline" && (
        <TimelineView state={state} tribes={tribes} tribeId={tribeId}
          onSelectTribe={onSelectTribe} onLocate={onLocate} nameOf={nameOf} />
      )}

      {sub === "reports" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-[var(--dim)]">
            每十年自动生成一份文明观察报告，汇总各部落发展、外交格局与世界大事。
          </p>
          {[...(state.reports ?? [])].reverse().map((rep) => (
            <details key={rep.id} className="rounded-2xl border border-[var(--border)] p-3"
              open={rep.id === state.reports[state.reports.length - 1]?.id}>
              <summary className="cursor-pointer font-display font-black" aria-label={rep.title}>
                {rep.title}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  人口{fmt(rep.pop)} · 部落{rep.tribes}
                </span>
              </summary>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[var(--dim)]">
                {rep.body}
              </p>
            </details>
          ))}
          {(state.reports ?? []).length === 0 &&
            <p className="text-sm text-[var(--dim)]">尚无报告，推进时间后自动生成。</p>}
        </div>
      )}

      {sub === "crisis" && (
        <div className="mt-4 space-y-4">
          <section>
            <h3 className="font-display font-black">当前灾害（{(state.hazards ?? []).length}）</h3>
            {(state.hazards ?? []).map((h) => (
              <div key={h.id} className="mt-2 rounded-2xl border border-red-400/40 p-3 text-sm">
                <p><b>{HAZARD_LABELS[h.kind]}</b>
                  <span className="ml-2 text-xs text-[var(--dim)]">
                    强度{Math.round(h.severity * 100)}% · 坐标({Math.round(h.x)}, {Math.round(h.y)})
                  </span></p>
                <p className="mt-0.5 leading-relaxed text-[var(--dim)]">{h.note}</p>
                <button type="button" aria-label={`在星球上定位${HAZARD_LABELS[h.kind]}`}
                  onClick={() => onLocate(Math.round(h.x), Math.round(h.y))}
                  className="mt-1.5 rounded-full border border-[var(--border)] px-2.5 text-xs">
                  📍 定位
                </button>
              </div>
            ))}
            {(state.hazards ?? []).length === 0 &&
              <p className="mt-1 text-sm text-[var(--dim)]">
                眼下风平浪静。干旱、洪水、寒潮、火灾与疾病都由气候与环境状态真实触发。
              </p>}
            <p className="mt-2 text-xs text-[var(--dim)]">
              气候{state.climate > 0.25 ? "偏暖" : state.climate < -0.25 ? "偏冷" : "温和"} ·
              降雨{(state.rainfall ?? 0) > 0.35 ? "丰沛" : (state.rainfall ?? 0) < -0.35 ? "稀少" : "适中"}
            </p>
          </section>
          <section>
            <h3 className="font-display font-black">冲突记录</h3>
            <div className="mt-2 space-y-2">
              {[...(state.conflicts ?? [])].reverse().map((c) => (
                <div key={c.id} className="rounded-2xl border border-[var(--border)] p-3 text-sm">
                  <p><b>{nameOf(c.a)} vs {nameOf(c.b)}</b>
                    <span className="ml-2 text-xs text-[var(--dim)]">
                      {c.phase === "war" ? "⚔ 交战中" : c.phase === "raid" ? "袭击" : "已结束"} ·
                      因{c.cause} · {c.startYear}年{c.endYear ? `–${c.endYear}年` : "至今"}
                    </span></p>
                  <p className="mt-0.5 text-[var(--dim)]">
                    死伤约{fmt(c.casualtiesA + c.casualtiesB)}人
                    {c.outcome ? ` · ${c.outcome}` : ""}
                  </p>
                </div>
              ))}
              {(state.conflicts ?? []).length === 0 &&
                <p className="text-sm text-[var(--dim)]">尚无冲突记录——领地争议、资源短缺与积怨都可能点燃它。</p>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function DiploView({ state, tribes, tribePop, civColor, onSelectTribe }: {
  state: WorldState; tribes: Tribe[];
  tribePop: (t: Tribe) => number;
  civColor: (t: Tribe) => string;
  onSelectTribe: (id: number) => void;
}) {
  const pos = (i: number) => {
    if (tribes.length === 1) return { x: 160, y: 110 };
    const angle = (i / tribes.length) * Math.PI * 2 - Math.PI / 2;
    return { x: 160 + Math.cos(angle) * 108, y: 112 + Math.sin(angle) * 84 };
  };
  const rels = (state.diplomacy ?? []).filter((d) =>
    tribes.some((t) => t.id === d.a) && tribes.some((t) => t.id === d.b));
  return (
    <div className="mt-4">
      <svg viewBox="0 0 320 240" className="w-full rounded-2xl bg-black/25"
        role="img" aria-label="部落外交关系图">
        {rels.map((rel) => {
          const ia = tribes.findIndex((t) => t.id === rel.a);
          const ib = tribes.findIndex((t) => t.id === rel.b);
          const pa = pos(ia), pb = pos(ib);
          const status = dipStatusOf(rel);
          return (
            <line key={`${rel.a}-${rel.b}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y}
              stroke={DIP_COLOR[status]}
              strokeWidth={1 + Math.abs(rel.score) / 30}
              strokeDasharray={status === "hostile" ? "5 4" : undefined}
              opacity={0.85} />
          );
        })}
        {tribes.map((t, i) => {
          const p = pos(i);
          const r = 13 + Math.min(9, tribePop(t) / 90);
          return (
            <g key={t.id}>
              <circle cx={p.x} cy={p.y} r={r} fill={civColor(t)}
                stroke="#fff" strokeWidth="1.4" />
              <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize="11"
                fill="#fff" fontWeight="bold">{t.name.slice(0, 2)}</text>
              <text x={p.x} y={p.y + r + 13} textAnchor="middle" fontSize="10.5"
                fill="#e8f1f8">{t.name}</text>
            </g>
          );
        })}
      </svg>
      <p className="mt-2 text-xs text-[var(--dim)]">
        青绿联盟 · 绿友好 · 灰中立 · 橙竞争 · 红敌对。关系由贸易、联姻、援助、领地摩擦与战争的真实记忆累积。
      </p>
      <div className="mt-3 space-y-2">
        {[...rels].sort((a, b) => b.score - a.score).map((rel) => {
          const ta = tribes.find((t) => t.id === rel.a) as Tribe;
          const tb = tribes.find((t) => t.id === rel.b) as Tribe;
          const status = dipStatusOf(rel);
          return (
            <div key={`${rel.a}-${rel.b}`} className="rounded-2xl border border-[var(--border)] p-3 text-sm">
              <p>
                <button type="button" aria-label={`查看${ta.name}`} onClick={() => onSelectTribe(ta.id)}
                  className="font-bold underline-offset-2 hover:underline">{ta.name}</button>
                <span className="mx-1.5 rounded-full px-2 py-0.5 text-xs font-bold text-[#10122e]"
                  style={{ background: DIP_COLOR[status] }}>{DIP_LABELS[status]}</span>
                <button type="button" aria-label={`查看${tb.name}`} onClick={() => onSelectTribe(tb.id)}
                  className="font-bold underline-offset-2 hover:underline">{tb.name}</button>
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                关系{rel.score.toFixed(0)} · 信任{rel.trust.toFixed(0)} · 积怨{rel.grievance.toFixed(0)}
                {rel.kinship > 0 ? ` · 联姻${rel.kinship}次` : ""}
                {rel.tradeVol > 20 ? ` · 近期贸易量${fmt(rel.tradeVol)}` : ""}
                {rel.borderPact > state.seasonCount ? " · 边界协定生效中" : ""}
              </p>
              {rel.mem.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-xs leading-relaxed text-[var(--dim)]">
                  {[...rel.mem].reverse().slice(0, 3).map((m, i) => <li key={i}>· {m}</li>)}
                </ul>
              )}
            </div>
          );
        })}
        {rels.length === 0 &&
          <p className="text-sm text-[var(--dim)]">部落之间尚未建立外交联系，推进时间后它们会相遇。</p>}
      </div>
    </div>
  );
}

function CultureView({ state, tribes, onSelectTribe }: {
  state: WorldState; tribes: Tribe[]; onSelectTribe: (id: number) => void;
}) {
  const cultures = state.cultures ?? [];
  const liveByCulture = new Map<number, Tribe[]>();
  for (const t of tribes) {
    const arr = liveByCulture.get(t.cultureId ?? 0) ?? [];
    arr.push(t);
    liveByCulture.set(t.cultureId ?? 0, arr);
  }
  const depthOf = (id: number, seen = new Set<number>()): number => {
    const c = cultures.find((x) => x.id === id);
    if (!c || c.parentId == null || seen.has(id)) return 0;
    seen.add(id);
    return 1 + depthOf(c.parentId, seen);
  };
  const sorted = [...cultures].sort((a, b) =>
    a.originYear - b.originYear || depthOf(a.id) - depthOf(b.id));
  return (
    <div className="mt-4 space-y-2">
      <p className="text-sm text-[var(--dim)]">
        语言、信仰、节日与习俗随贸易、联姻和迁徙传播；长期交融诞生新分支，长期分离则分化出独立认同。
      </p>
      {sorted.map((c) => {
        const live = liveByCulture.get(c.id) ?? [];
        const parent = cultures.find((x) => x.id === c.parentId);
        return (
          <article key={c.id} className="rounded-2xl border border-[var(--border)] p-3"
            style={{ marginLeft: Math.min(depthOf(c.id), 4) * 14 }}>
            <p className="font-bold">
              <span className="mr-2 inline-block h-3 w-3 rounded-full"
                style={{ background: cultureColor(c.id) }} />
              {c.name}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                {c.originYear}年源于{c.originTribe}
                {parent ? ` · 母文化「${parent.name}」` : " · 起源文化"}
                {c.mergedFrom.length > 1 ? " · 融合分支" : ""}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              图腾{c.totem} · {c.faith} · {c.language}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{c.note}</p>
            {live.length > 0 ? (
              <p className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
                {live.map((t) => (
                  <button key={t.id} type="button" aria-label={`查看${t.name}`}
                    onClick={() => onSelectTribe(t.id)}
                    className="rounded-full border border-[var(--border)] px-2.5 py-0.5">
                    {t.name}
                    {(t.adopted?.length ?? 0) > 0 ? ` · 已吸收${t.adopted.length}项外来习俗` : ""}
                  </button>
                ))}
              </p>
            ) : (
              <p className="mt-1 text-xs text-[var(--dim)]">已无部落传承这一文化，只留在歌谣与遗迹里。</p>
            )}
          </article>
        );
      })}
      {cultures.length === 0 &&
        <p className="text-sm text-[var(--dim)]">文化谱系尚未建立。</p>}
    </div>
  );
}

function TimelineView({ state, tribes, tribeId, onSelectTribe, onLocate, nameOf }: {
  state: WorldState; tribes: Tribe[]; tribeId: number | null;
  onSelectTribe: (id: number) => void;
  onLocate: (x: number, y: number) => void;
  nameOf: (id: number) => string;
}) {
  const tribe = tribes.find((t) => t.id === tribeId) ?? tribes[0];
  if (!tribe) return <p className="mt-4 text-sm text-[var(--dim)]">暂无部落。</p>;
  const events = [...state.events].reverse()
    .filter((e) => e.title.includes(tribe.name) || e.body.includes(tribe.name));
  const rels = (state.diplomacy ?? [])
    .filter((d) => d.a === tribe.id || d.b === tribe.id);
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-1.5">
        {tribes.map((t) => (
          <button key={t.id} type="button" aria-label={`查看${t.name}时间轴`}
            aria-pressed={t.id === tribe.id} onClick={() => onSelectTribe(t.id)}
            className={`rounded-full px-3 text-xs ${t.id === tribe.id
              ? "bg-[var(--teal)] font-bold text-[#04211c]"
              : "border border-[var(--border)]"}`}>
            {t.name}
          </button>
        ))}
      </div>
      <div className="mt-3 rounded-2xl bg-black/25 p-3 text-sm">
        <p><b>{tribe.name}</b>
          <span className="ml-2 text-xs text-[var(--dim)]">
            {tribe.foundedYear}年建立 · 主营地{tribe.cityName} · 领地{tribe.landCells ?? 0}格
            （争议{tribe.contestedCells ?? 0}格）· 特产{tribe.specialty}
          </span></p>
        {(tribe.settlements ?? []).length > 0 && (
          <p className="mt-1 text-xs text-[var(--dim)]">
            聚落：{(tribe.settlements ?? []).map((st) =>
              `${st.name}（约${fmt(st.pop)}人，${st.foundedYear}年建）`).join("、")}
          </p>
        )}
        <button type="button" aria-label={`在星球上定位${tribe.name}`}
          onClick={() => onLocate(tribe.x, tribe.y)}
          className="mt-2 rounded-full border border-[var(--border)] px-2.5 text-xs">
          📍 定位主营地
        </button>
      </div>
      {rels.some((r) => r.mem.length > 0) && (
        <section className="mt-4">
          <h3 className="font-display font-black">外交集体记忆</h3>
          <div className="mt-2 space-y-2 text-sm">
            {rels.filter((r) => r.mem.length > 0).map((rel) => {
              const otherId = rel.a === tribe.id ? rel.b : rel.a;
              return (
                <div key={`${rel.a}-${rel.b}`} className="rounded-xl bg-black/25 px-3 py-2">
                  <p className="font-bold">与{nameOf(otherId)} · {DIP_LABELS[dipStatusOf(rel)]}</p>
                  <ul className="mt-0.5 space-y-0.5 text-xs text-[var(--dim)]">
                    {[...rel.mem].reverse().map((m, i) => <li key={i}>· {m}</li>)}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <section className="mt-4">
        <h3 className="font-display font-black">部落历史时间轴</h3>
        <ol className="mt-2 space-y-3">
          {events.slice(0, 50).map((e) => (
            <li key={e.id} className="border-l-2 border-[var(--border)] pl-3">
              <p className="text-xs text-[var(--dim)]">{e.year} 年 · {e.kind}</p>
              <p className="font-bold">{e.title}</p>
              <p className="text-sm leading-relaxed text-[var(--dim)]">{e.body}</p>
            </li>
          ))}
        </ol>
        {events.length === 0 &&
          <p className="mt-2 text-sm text-[var(--dim)]">这个部落的历史还在书写，推进时间后事件会出现在这里。</p>}
      </section>
    </div>
  );
}
