import { useMemo, useState } from "react";
import {
  BOND_LABELS, GOV_LABELS, JOB_LABELS, PERS_LABELS,
  type BondKind, type JobKind, type Resident, type Tribe, type WorldState,
} from "../../server/src/sim";

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");
const SEASONS = ["春", "夏", "秋", "冬"];
const BOND_COLORS: Record<BondKind, string> = {
  kin: "#f2c14e", love: "#f472b6", friend: "#3fe0c5",
  trust: "#38bdf8", rival: "#fb923c", hate: "#ef4444",
};
const GOV_DESC: Record<string, string> = {
  election: "首领由族人按能力、声望与信任推选，不满时可被重新推选取代。",
  council: "长老们共同议事，首领产生时长老的信任权重最高，争执也由长老调解。",
  hereditary: "权力在首领家族内传递，继承人提前确立；威望崩塌时会被迫改革。",
  chiefdom: "强者凭声望与勇武拥戴为酋长，分配与决策更集中于首领。",
};

export function wealthOf(p: Resident): number {
  if (!p.stash) return (p.goods ?? 0) * 1.6;
  return p.stash.food * 0.6 + p.stash.water * 0.25 + p.stash.wood * 0.8 +
    p.stash.stone * 1.1 + p.stash.hide * 1.6 + p.stash.ore * 3.2 + (p.goods ?? 0) * 1.6;
}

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
      <span className="w-10 text-right">{fmt(value)}</span>
    </div>
  );
}

type Sub = "graph" | "family" | "org" | "jobs" | "culture" | "figures";
const SUBS: [Sub, string][] = [
  ["graph", "🕸 关系图谱"], ["family", "🌳 家族世系"], ["org", "🏛 组织架构"],
  ["jobs", "🛠 职业分布"], ["culture", "🪶 文化档案"], ["figures", "⭐ 历史人物"],
];

export function SocietyPanel({ state, tribeId, onSelectTribe, onResident, residentId }: {
  state: WorldState;
  tribeId: number | null;
  onSelectTribe: (id: number) => void;
  onResident: (id: number) => void;
  residentId: number | null;
}) {
  const [sub, setSub] = useState<Sub>("graph");
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const tribe = tribes.find((t) => t.id === tribeId) ?? tribes[0];
  const residents = state.residents ?? [];
  const membersOf = (id: number) => residents.filter((p) => p.tribeId === id);

  return (
    <div>
      <h2 className="font-display text-xl font-black">部落社会</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        性格、关系、职业、权力、财产、文化与知识传承彼此咬合：每个部落的社会结构都由居民自己的经历长出来。
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="社会视图">
        {SUBS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={sub === key}
            aria-label={label} onClick={() => setSub(key)}
            className={`rounded-full px-3 text-xs ${sub === key
              ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]"
              : "border border-[var(--border)]"}`}>
            {label}
          </button>
        ))}
      </div>

      {(sub === "graph" || sub === "org") && tribes.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-1.5" aria-label="选择部落">
          {tribes.map((t) => (
            <button key={t.id} type="button" aria-label={`查看${t.name}的社会`}
              aria-pressed={tribe?.id === t.id} onClick={() => onSelectTribe(t.id)}
              className={`rounded-full px-3 text-xs ${tribe?.id === t.id
                ? "bg-[var(--teal)] font-bold text-black" : "border border-[var(--border)]"}`}>
              {t.name}
            </button>
          ))}
        </div>
      )}

      {sub === "graph" && tribe && (
        <GraphView state={state} tribe={tribe} members={membersOf(tribe.id)} onResident={onResident} />
      )}
      {sub === "family" && (
        <FamilyView state={state} residentId={residentId} onResident={onResident} />
      )}
      {sub === "org" && tribe && (
        <OrgView state={state} tribe={tribe} members={membersOf(tribe.id)} onResident={onResident} />
      )}
      {sub === "jobs" && <JobsView state={state} onResident={onResident} />}
      {sub === "culture" && <CultureView state={state} tribes={tribes} onSelectTribe={onSelectTribe} />}
      {sub === "figures" && <FiguresView state={state} onResident={onResident} />}
      {tribes.length === 0 && (
        <p className="mt-4 text-sm text-[var(--dim)]">暂无部落，推进时间后居民会相遇组建社会。</p>
      )}
    </div>
  );
}

function GraphView({ state, tribe, members, onResident }: {
  state: WorldState; tribe: Tribe; members: Resident[]; onResident: (id: number) => void;
}) {
  const nodes = useMemo(() => {
    const scored = [...members].sort((a, b) =>
      ((b.fame ?? 0) + (b.bonds?.length ?? 0) * 4 + (b.id === tribe.leaderId ? 200 : 0) +
        ((tribe.elders ?? []).includes(b.id) ? 60 : 0)) -
      ((a.fame ?? 0) + (a.bonds?.length ?? 0) * 4 + (a.id === tribe.leaderId ? 200 : 0) +
        ((tribe.elders ?? []).includes(a.id) ? 60 : 0)));
    return scored.slice(0, 24);
  }, [members, tribe]);
  const nodeIds = new Set(nodes.map((p) => p.id));
  const edges: { a: Resident; b: Resident; kind: BondKind; v: number; mem: string }[] = [];
  const seen = new Set<string>();
  for (const p of nodes) {
    for (const bond of p.bonds ?? []) {
      if (!nodeIds.has(bond.id)) continue;
      const key = p.id < bond.id ? `${p.id}-${bond.id}` : `${bond.id}-${p.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const other = nodes.find((q) => q.id === bond.id);
      if (other) edges.push({ a: p, b: other, kind: bond.kind, v: bond.v, mem: bond.mem });
    }
  }
  const W = 360, H = 330, cx = W / 2, cy = H / 2;
  const pos = new Map<number, { x: number; y: number }>();
  nodes.forEach((p, i) => {
    if (i === 0) { pos.set(p.id, { x: cx, y: cy }); return; }
    const ring = i <= 7 ? 82 : 138;
    const idxInRing = i <= 7 ? i - 1 : i - 8;
    const countInRing = i <= 7 ? Math.min(7, nodes.length - 1) : Math.max(1, nodes.length - 8);
    const angle = (idxInRing / countInRing) * Math.PI * 2 - Math.PI / 2;
    pos.set(p.id, { x: cx + Math.cos(angle) * ring * 1.18, y: cy + Math.sin(angle) * ring * 0.94 });
  });
  const civ = state.civs.find((c) => c.id === tribe.civId);
  const strongest = [...edges].sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 8);

  return (
    <div className="mt-3">
      <p className="text-sm">
        <b>{tribe.name}</b>的社会关系网（声望最高与纽带最密的{nodes.length}人，首领居中）。
        点击头像查看居民档案。
      </p>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
        {(Object.keys(BOND_LABELS) as BondKind[]).map((k) => (
          <span key={k} className="flex items-center gap-1">
            <span className="inline-block h-1 w-4 rounded" style={{ background: BOND_COLORS[k] }} />
            {BOND_LABELS[k]}
          </span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 w-full rounded-2xl bg-black/25"
        role="img" aria-label={`${tribe.name}居民社会关系图谱`}>
        {edges.map((e, i) => {
          const a = pos.get(e.a.id), b = pos.get(e.b.id);
          if (!a || !b) return null;
          return (
            <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={BOND_COLORS[e.kind]}
              strokeWidth={0.7 + Math.abs(e.v) / 38}
              strokeOpacity={0.28 + Math.abs(e.v) / 150}
              strokeDasharray={e.kind === "rival" || e.kind === "hate" ? "4 3" : undefined} />
          );
        })}
        {nodes.map((p) => {
          const at = pos.get(p.id) ?? { x: cx, y: cy };
          const isLeader = p.id === tribe.leaderId;
          const r = isLeader ? 17 : 11 + Math.min(6, (p.fame ?? 0) / 9);
          return (
            <g key={p.id} onClick={() => onResident(p.id)} className="cursor-pointer"
              role="button" aria-label={`查看居民${p.name}`}>
              <circle cx={at.x} cy={at.y} r={r}
                fill={civ?.color ?? "#555"} fillOpacity={isLeader ? 1 : 0.82}
                stroke={isLeader ? "#f2c14e" : (tribe.elders ?? []).includes(p.id) ? "#eef0ff" : "none"}
                strokeWidth={isLeader ? 2.4 : 1.4} />
              <text x={at.x} y={at.y + 3.5} textAnchor="middle" fontSize="10"
                fontWeight="700" fill="#fff">{p.name.slice(0, 2)}</text>
              <text x={at.x} y={at.y + r + 10} textAnchor="middle" fontSize="8.5"
                fill="#a3aad0">{JOB_LABELS[p.job ?? "none"]}</text>
            </g>
          );
        })}
      </svg>
      <p className="mt-3 text-sm font-bold">最强的纽带</p>
      <ul className="mt-1.5 space-y-1.5 text-sm">
        {strongest.map((e, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-2">
            <span className="rounded-full px-2 py-0.5 text-xs font-bold text-black"
              style={{ background: BOND_COLORS[e.kind] }}>{BOND_LABELS[e.kind]} {e.v}</span>
            <button type="button" aria-label={`查看居民${e.a.name}`} onClick={() => onResident(e.a.id)}
              className="font-bold text-[var(--accent)] underline">{e.a.name}</button>
            <span className="text-[var(--dim)]">↔</span>
            <button type="button" aria-label={`查看居民${e.b.name}`} onClick={() => onResident(e.b.id)}
              className="font-bold text-[var(--accent)] underline">{e.b.name}</button>
            {e.mem && <span className="text-xs text-[var(--dim)]">{e.mem}</span>}
          </li>
        ))}
        {strongest.length === 0 && <li className="text-[var(--dim)]">纽带还在形成中，推进几个季节再来看。</li>}
      </ul>
    </div>
  );
}

function FamilyView({ state, residentId, onResident }: {
  state: WorldState; residentId: number | null; onResident: (id: number) => void;
}) {
  const all = [...(state.residents ?? []), ...(state.deadResidents ?? [])];
  const byId = new Map(all.map((p) => [p.id, p]));
  const houses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of state.residents ?? []) {
      if (p.house) counts.set(p.house, (counts.get(p.house) ?? 0) + p.n);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  }, [state.residents]);
  const [house, setHouse] = useState<string | null>(null);
  const activeHouse = house ?? houses[0]?.[0] ?? null;
  const focus = (residentId != null ? byId.get(residentId) : undefined)
    ?? [...(state.residents ?? [])].filter((p) => p.house === activeHouse)
      .sort((a, b) => b.children - a.children)[0];

  const personBtn = (p: Resident, extra = "") => (
    <button key={p.id} type="button" aria-label={`查看居民${p.name}档案`}
      onClick={() => onResident(p.id)}
      className="rounded-full border border-[var(--border)] px-2.5 text-xs">
      {p.name}（{p.age.toFixed(0)}岁 · {JOB_LABELS[p.job ?? "none"]}{extra}
      {p.diedYear ? ` · ${p.diedYear}年逝` : ""}）
    </button>
  );

  const descendants = (p: Resident, depth: number, budget: { n: number }): React.ReactNode => {
    if (depth > 3 || budget.n <= 0) return null;
    const kids = all.filter((q) => q.parentIds.includes(p.id));
    if (!kids.length) return null;
    return (
      <ul className="ml-4 space-y-1.5 border-l border-[var(--border)] pl-3">
        {kids.slice(0, 8).map((kid) => {
          budget.n--;
          const spouse = kid.spouseId != null ? byId.get(kid.spouseId) : undefined;
          return (
            <li key={kid.id}>
              <span className="flex flex-wrap gap-1.5">
                {personBtn(kid)}
                {spouse && <span className="text-xs text-[var(--dim)]">⚭ {personBtn(spouse)}</span>}
              </span>
              {descendants(kid, depth + 1, budget)}
            </li>
          );
        })}
      </ul>
    );
  };

  if (!focus) return <p className="mt-3 text-sm text-[var(--dim)]">暂无家族记录。</p>;
  const parents = focus.parentIds.map((id) => byId.get(id)).filter(Boolean) as Resident[];
  const grandparents = parents.flatMap((p) => p.parentIds.map((id) => byId.get(id)))
    .filter(Boolean) as Resident[];
  const spouse = focus.spouseId != null ? byId.get(focus.spouseId) : undefined;

  return (
    <div className="mt-3">
      <p className="text-sm text-[var(--dim)]">按家族（氏）查看世系。点选家族，或在居民页选中一人后回到这里以他为中心。</p>
      <div className="mt-2 flex flex-wrap gap-1.5" aria-label="选择家族">
        {houses.map(([name, count]) => (
          <button key={name} type="button" aria-label={`查看${name}家族世系`}
            aria-pressed={activeHouse === name} onClick={() => setHouse(name)}
            className={`rounded-full px-3 text-xs ${activeHouse === name
              ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
            {name} · {fmt(count)}人
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-3 text-sm">
        {grandparents.length > 0 && (
          <div>
            <p className="text-xs font-bold text-[var(--dim)]">祖辈</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{grandparents.map((p) => personBtn(p))}</div>
          </div>
        )}
        {parents.length > 0 && (
          <div>
            <p className="text-xs font-bold text-[var(--dim)]">父母</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{parents.map((p) => personBtn(p))}</div>
          </div>
        )}
        <div>
          <p className="text-xs font-bold text-[var(--dim)]">本人与伴侣</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {personBtn(focus, focus.title ? ` · ${focus.title}` : "")}
            {spouse && <><span className="text-[var(--dim)]">⚭</span>{personBtn(spouse)}</>}
          </div>
          <p className="mt-1 text-xs text-[var(--dim)]">
            {focus.house} · {focus.bornYear}年生 · 育有{focus.children}个孩子 · 声望{(focus.fame ?? 0).toFixed(0)}
          </p>
        </div>
        <div>
          <p className="text-xs font-bold text-[var(--dim)]">子孙（至多三代）</p>
          <div className="mt-1">{descendants(focus, 1, { n: 42 }) ??
            <p className="text-sm text-[var(--dim)]">暂无记录在案的子孙。</p>}</div>
        </div>
      </div>
    </div>
  );
}

function OrgView({ state, tribe, members, onResident }: {
  state: WorldState; tribe: Tribe; members: Resident[]; onResident: (id: number) => void;
}) {
  const byId = new Map(members.map((p) => [p.id, p]));
  const leader = tribe.leaderId != null ? byId.get(tribe.leaderId) : undefined;
  const heir = tribe.heirId != null ? byId.get(tribe.heirId) : undefined;
  const elders = (tribe.elders ?? []).map((id) => byId.get(id)).filter(Boolean) as Resident[];
  const pop = members.reduce((a, p) => a + p.n, 0);
  const civ = state.civs.find((c) => c.id === tribe.civId);
  const jobGroups = useMemo(() => {
    const groups = new Map<JobKind, Resident[]>();
    for (const p of members) {
      if (p.age < 13) continue;
      const list = groups.get(p.job ?? "none") ?? [];
      list.push(p);
      groups.set(p.job ?? "none", list);
    }
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [members]);

  const personRow = (p: Resident, role: string) => (
    <button key={p.id} type="button" aria-label={`查看${role}${p.name}档案`}
      onClick={() => onResident(p.id)}
      className="flex w-full items-center gap-2 rounded-xl border border-[var(--border)] p-2.5 text-left">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-display font-black text-white"
        style={{ background: civ?.color ?? "#555" }}>{p.name.slice(0, 1)}</span>
      <span className="min-w-0 text-sm">
        <b>{role} {p.name}</b>
        <span className="block truncate text-xs text-[var(--dim)]">
          {p.house} · {p.age.toFixed(0)}岁 · 声望{(p.fame ?? 0).toFixed(0)} ·
          智慧{(p.pers?.wise ?? 50).toFixed(0)} 野心{(p.pers?.ambitious ?? 50).toFixed(0)}
          忠诚{(p.pers?.loyal ?? 50).toFixed(0)} · 财产{fmt(wealthOf(p))}
        </span>
      </span>
    </button>
  );

  return (
    <div className="mt-3">
      <p className="text-sm">
        <b>{tribe.name}</b>（{fmt(pop)}人）实行<b className="text-[var(--accent)]">
        {GOV_LABELS[tribe.gov ?? "election"]}</b>，物资按「{tribe.distribution ?? "均分共享"}」分配。
      </p>
      <p className="mt-1 text-xs text-[var(--dim)]">{GOV_DESC[tribe.gov ?? "election"]}</p>
      <div className="mt-3 space-y-1.5">
        <Bar label="首领威望" value={tribe.legitimacy ?? 50} color="#f2c14e" />
        <Bar label="部落不满" value={tribe.unrest ?? 20} color="#ef4444" />
        <Bar label="文化凝聚" value={tribe.culture?.cohesion ?? 50} color="#3fe0c5" />
        <Bar label="财富分化" value={(tribe.inequality ?? 0) * 100} color="#fb923c" />
        <Bar label="交换活跃" value={tribe.market ?? 0} color="#38bdf8" />
      </div>
      <div className="mt-4 space-y-2">
        {leader && personRow(leader, "首领")}
        {leader && (
          <p className="text-xs text-[var(--dim)]">
            {tribe.leaderSince ?? state.year}年起任首领（已{Math.max(0, state.year - (tribe.leaderSince ?? state.year))}年）
            {heir ? ` · 继承人已确立` : " · 尚无确立的继承人"}
          </p>
        )}
        {heir && personRow(heir, "继承人")}
      </div>
      <p className="mt-4 text-sm font-bold">长老（{elders.length}人）</p>
      <div className="mt-1.5 space-y-2">
        {elders.map((p) => personRow(p, "长老"))}
        {elders.length === 0 && <p className="text-sm text-[var(--dim)]">尚无足够年长德高望重的族人。</p>}
      </div>
      <p className="mt-4 text-sm font-bold">职业层级</p>
      <div className="mt-1.5 space-y-1.5">
        {jobGroups.map(([job, list]) => (
          <div key={job} className="text-xs">
            <div className="flex justify-between">
              <span>{JOB_LABELS[job]}</span>
              <span className="text-[var(--dim)]">
                {list.length}人 · 平均财产{fmt(list.reduce((a, p) => a + wealthOf(p), 0) / list.length)}
              </span>
            </div>
            <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-black/40">
              <div className="h-full rounded-full bg-[var(--teal)]"
                style={{ width: `${list.length / Math.max(1, members.filter((p) => p.age >= 13).length) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function JobsView({ state, onResident }: {
  state: WorldState; onResident: (id: number) => void;
}) {
  const adults = (state.residents ?? []).filter((p) => p.age >= 13);
  const groups = useMemo(() => {
    const map = new Map<JobKind, Resident[]>();
    for (const p of adults) {
      const list = map.get(p.job ?? "none") ?? [];
      list.push(p);
      map.set(p.job ?? "none", list);
    }
    return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [adults]);
  const richest = [...adults].sort((a, b) => wealthOf(b) - wealthOf(a)).slice(0, 6);
  const tribeName = (id: number | null) =>
    id == null ? "流浪者" : (state.tribes ?? []).find((t) => t.id === id)?.name ?? "";

  return (
    <div className="mt-3">
      <p className="text-sm text-[var(--dim)]">
        职业由个人能力、性格兴趣与部落需求共同决定，专精者产出更高，也更容易积累财产——社会差异由此产生。
      </p>
      <div className="mt-3 space-y-2">
        {groups.map(([job, list]) => {
          const avgWealth = list.reduce((a, p) => a + wealthOf(p), 0) / list.length;
          const avgFame = list.reduce((a, p) => a + (p.fame ?? 0), 0) / list.length;
          const top = [...list].sort((a, b) => (b.jobXp ?? 0) - (a.jobXp ?? 0))[0];
          return (
            <div key={job} className="rounded-2xl bg-black/25 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <b>{JOB_LABELS[job]}</b>
                <span className="text-xs text-[var(--dim)]">
                  {list.length}人（{Math.round(list.length / Math.max(1, adults.length) * 100)}%）·
                  平均财产{fmt(avgWealth)} · 平均声望{avgFame.toFixed(0)}
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-black/40">
                <div className="h-full rounded-full bg-[var(--accent)]"
                  style={{ width: `${list.length / Math.max(1, adults.length) * 100}%` }} />
              </div>
              {top && (
                <button type="button" aria-label={`查看${JOB_LABELS[job]}${top.name}档案`}
                  onClick={() => onResident(top.id)}
                  className="mt-1.5 text-xs text-[var(--dim)] underline">
                  最资深：{top.name}（{tribeName(top.tribeId)}，专精{(top.jobXp ?? 0).toFixed(0)}）
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-sm font-bold">财产最多的人</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {richest.map((p) => (
          <button key={p.id} type="button" aria-label={`查看居民${p.name}档案`}
            onClick={() => onResident(p.id)}
            className="rounded-full border border-[var(--border)] px-2.5 text-xs">
            {p.name} · {JOB_LABELS[p.job ?? "none"]} · 财产{fmt(wealthOf(p))}
          </button>
        ))}
      </div>
    </div>
  );
}

function CultureView({ state, tribes, onSelectTribe }: {
  state: WorldState; tribes: Tribe[]; onSelectTribe: (id: number) => void;
}) {
  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-[var(--dim)]">
        图腾、信仰、语言、节日与禁忌都从营地环境与亲历事件中生长，并会随饥荒、发明、迁徙与神迹继续演变。
      </p>
      {tribes.map((t) => {
        const c = t.culture;
        const civ = state.civs.find((x) => x.id === t.civId);
        if (!c) return null;
        return (
          <article key={t.id} className="rounded-2xl bg-black/25 p-4">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-base font-black">
                <span className="mr-1.5 inline-block h-3 w-3 rounded-full align-middle"
                  style={{ background: civ?.color ?? "#555" }} />
                {t.name}
              </h3>
              <button type="button" aria-label={`在关系图谱中查看${t.name}`}
                onClick={() => onSelectTribe(t.id)}
                className="shrink-0 rounded-full border border-[var(--border)] px-2.5 text-xs">
                {GOV_LABELS[t.gov ?? "election"]}
              </button>
            </div>
            <dl className="mt-2 space-y-1 text-sm">
              <div><dt className="inline font-bold text-[var(--accent)]">图腾 </dt><dd className="inline">{c.totem}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">信仰 </dt><dd className="inline">{c.faith}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">语言 </dt><dd className="inline">{c.language}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">节日 </dt>
                <dd className="inline">{c.festival}（{SEASONS[c.festivalSeason]}季）— {c.festivalOrigin}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">禁忌 </dt><dd className="inline">{c.taboo}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">习俗 </dt><dd className="inline">{c.custom}</dd></div>
              <div><dt className="inline font-bold text-[var(--accent)]">价值观 </dt>
                <dd className="inline">{c.values.join("、")}</dd></div>
            </dl>
            <div className="mt-2"><Bar label="文化凝聚" value={c.cohesion} color="#3fe0c5" /></div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">{c.origin}</p>
          </article>
        );
      })}
    </div>
  );
}

function FiguresView({ state, onResident }: {
  state: WorldState; onResident: (id: number) => void;
}) {
  const living = [...(state.residents ?? [])]
    .filter((p) => (p.fame ?? 0) >= 16 || p.title)
    .sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0)).slice(0, 12);
  const figures = [...(state.figures ?? [])].sort((a, b) => b.fame - a.fame);
  const tribeName = (id: number | null) =>
    id == null ? "流浪者" : (state.tribes ?? []).find((t) => t.id === id)?.name ?? "";

  return (
    <div className="mt-3">
      <p className="text-sm text-[var(--dim)]">
        发明家、思想家、医者、远行者与首领——声望来自真实的事迹，他们会改变部落的命运并被载入历史。
      </p>
      <p className="mt-3 text-sm font-bold">在世的杰出人物</p>
      <div className="mt-1.5 space-y-2">
        {living.map((p) => (
          <button key={p.id} type="button" aria-label={`查看杰出人物${p.name}档案`}
            onClick={() => onResident(p.id)}
            className="w-full rounded-2xl bg-black/25 p-3 text-left">
            <span className="text-sm"><b>{p.name}</b>
              {p.title && <span className="ml-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-bold text-[var(--on-accent)]">{p.title}</span>}
              <span className="ml-2 text-xs text-[var(--dim)]">
                {p.house} · {tribeName(p.tribeId)} · {JOB_LABELS[p.job ?? "none"]} · 声望{(p.fame ?? 0).toFixed(0)}
              </span></span>
            {(p.deeds ?? []).length > 0 && (
              <span className="mt-1 block text-xs text-[var(--dim)]">{(p.deeds ?? []).join("；")}</span>
            )}
            <span className="mt-1 block text-xs text-[var(--dim)]">
              {(Object.keys(PERS_LABELS) as (keyof typeof PERS_LABELS)[])
                .sort((a, b) => (p.pers?.[b] ?? 0) - (p.pers?.[a] ?? 0)).slice(0, 3)
                .map((k) => `${PERS_LABELS[k]}${(p.pers?.[k] ?? 50).toFixed(0)}`).join(" · ")}
            </span>
          </button>
        ))}
        {living.length === 0 && <p className="text-sm text-[var(--dim)]">还没有人积累起足够的声望，推进时间让他们去发明、探索与传授。</p>}
      </div>
      <p className="mt-4 text-sm font-bold">历史人物档案（{figures.length}人）</p>
      <div className="mt-1.5 space-y-2">
        {figures.slice(0, 24).map((f) => (
          <article key={f.id} className="rounded-2xl border border-[var(--border)] p-3">
            <p className="text-sm"><b>{f.name}</b>
              <span className="ml-2 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs text-[var(--accent)]">{f.title}</span>
              <span className="ml-2 text-xs text-[var(--dim)]">
                {f.house} · {f.tribeName} · {JOB_LABELS[f.job]} · {f.bornYear}–{f.diedYear ?? "今"} · 声望{f.fame.toFixed(0)}
              </span></p>
            {f.deeds.length > 0 && (
              <p className="mt-1 text-xs text-[var(--dim)]">{f.deeds.join("；")}</p>
            )}
          </article>
        ))}
        {figures.length === 0 && <p className="text-sm text-[var(--dim)]">第一代人物的故事还在书写中。</p>}
      </div>
    </div>
  );
}
