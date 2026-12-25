import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";

const FIELDS = actionFields<typeof Actions>();
import {
  ADV_TECH_DEFS, ERAS, IDEA_LABELS, JOB_LABELS, LANGUAGE_STATUS_LABELS,
  MEDIEVAL_TECH_IDS, POLITY_LABELS, RELIGION_KIND_LABELS, SCRIPT_LABELS,
  TECH_DEFS, WORK_KIND_LABELS, WONDER_LABELS, WONDER_PHASE_LABELS,
  medievalTechCount,
  type WorldState,
} from "../../server/src/sim";

// 文明百科: the planet's living knowledge base. Every entry is read from
// the simulation state or the permanent history archive — no prewritten
// history. Entries cross-link (religion -> founder -> tribe -> nation…).

type Section = "history" | "nations" | "religions" | "languages" | "tech"
  | "figures" | "works" | "academia" | "wonders" | "ruins" | "empire";
const SECTIONS: [Section, string][] = [
  ["history", "世界历史"], ["nations", "国家档案"], ["religions", "宗教百科"],
  ["languages", "语言谱系"], ["tech", "科技百科"], ["figures", "历史人物"],
  ["works", "文学与艺术"], ["academia", "学术思想"], ["wonders", "世界奇观"],
  ["ruins", "文明遗迹"], ["empire", "帝国与航海"],
];

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");

export function EncyclopediaPanel({ state, onTribe, onResident, onState, onLocate, legacy }: {
  state: WorldState;
  legacy?: React.ReactNode;
  onTribe: (id: number) => void;
  onResident: (id: number) => void;
  onState: (id: number) => void;
  onLocate: (x: number, y: number) => void;
}) {
  const [section, setSection] = useState<Section>("history");
  const [selected, setSelected] = useState<{ section: Section; id: number } | null>(null);
  const go = (s: Section, id: number) => { setSection(s); setSelected({ section: s, id }); };
  const selId = selected?.section === section ? selected.id : null;

  return (
    <div>
      <h2 className="font-display text-lg font-bold">📚 文明百科</h2>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        {state.name} · {state.year}年 · 宗教{(state.religions ?? []).filter((x) => x.alive).length}种 ·
        语言{(state.languages ?? []).filter((l) => l.speakers > 0).length}种 ·
        作品{(state.works ?? []).filter((w) => w.status !== "lost").length}件 ·
        奇观{(state.wonders ?? []).filter((w) => w.phase === "done").length}座 ·
        遗迹{(state.ruins ?? []).length}处
      </p>
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="百科分类">
        {SECTIONS.map(([key, label]) => (
          <button key={key} type="button" aria-label={`百科：${label}`}
            aria-pressed={section === key}
            onClick={() => { setSection(key); setSelected(null); }}
            className={`rounded-full border px-2.5 py-1 text-xs ${
              section === key
                ? "border-[var(--accent)] bg-[var(--accent)] font-bold text-[var(--on-accent)]"
                : "border-[var(--border)] text-[var(--dim)]"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3">
        {section === "history" && (
          <>
            <HistoryArchive state={state} go={go} onResident={onResident} />
            {legacy && (
              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <h3 className="font-display font-bold">世界观察档案</h3>
                <p className="mb-2 text-xs text-[var(--dim)]">
                  人口曲线、科技树、外交图、世界晨报、博物馆与神明记录
                </p>
                {legacy}
              </div>
            )}
          </>
        )}
        {section === "nations" && (
          <Nations state={state} selId={selId} go={go} onState={onState} onTribe={onTribe} />
        )}
        {section === "religions" && (
          <Religions state={state} selId={selId} go={go} onResident={onResident} onLocate={onLocate} />
        )}
        {section === "languages" && (
          <Languages state={state} selId={selId} go={go} />
        )}
        {section === "tech" && <Tech state={state} />}
        {section === "figures" && (
          <Figures state={state} selId={selId} onResident={onResident} />
        )}
        {section === "works" && (
          <Works state={state} selId={selId} go={go} onResident={onResident} />
        )}
        {section === "academia" && (
          <Academia state={state} selId={selId} go={go} onResident={onResident} onTribe={onTribe} />
        )}
        {section === "wonders" && (
          <Wonders state={state} selId={selId} onLocate={onLocate} onTribe={onTribe} />
        )}
        {section === "ruins" && (
          <Ruins state={state} selId={selId} go={go} onLocate={onLocate} />
        )}
        {section === "empire" && (
          <EmpireEntries state={state} onLocate={onLocate}
            onResident={onResident} onState={onState} />
        )}
      </div>
    </div>
  );
}

function Card({ title, sub, children, active, onClick }: {
  title: string; sub?: string; children?: React.ReactNode;
  active?: boolean; onClick?: () => void;
}) {
  return (
    <div className={`rounded-2xl border p-3 ${
      active ? "border-[var(--accent)] bg-[var(--surface2)]"
        : "border-[var(--border)] bg-[var(--surface2)]/60"}`}>
      {onClick ? (
        <button type="button" aria-label={`查看${title}`} onClick={onClick}
          className="block w-full text-left">
          <span className="font-bold">{title}</span>
          {sub && <span className="ml-2 text-xs text-[var(--dim)]">{sub}</span>}
        </button>
      ) : (
        <p><span className="font-bold">{title}</span>
          {sub && <span className="ml-2 text-xs text-[var(--dim)]">{sub}</span>}</p>
      )}
      {children}
    </div>
  );
}
function Empty({ text }: { text: string }) {
  return <p className="rounded-2xl border border-dashed border-[var(--border)] p-4 text-sm text-[var(--dim)]">{text}</p>;
}
function LinkBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--teal)]">
      {label}
    </button>
  );
}

// ---------------- world history: permanent archive timeline ----------------
function HistoryArchive({ state, go, onResident }: {
  state: WorldState;
  go: (s: Section, id: number) => void;
  onResident: (id: number) => void;
}) {
  const [kind, setKind] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [zoom, setZoom] = useState<"all" | "century" | "decade">("all");
  const [page, setPage] = useState(0);
  const yearFrom = zoom === "century" ? Math.max(0, state.year - 100)
    : zoom === "decade" ? Math.max(0, state.year - 10) : null;
  const query = useQuery({
    queryKey: ["archive", kind, submitted, zoom, page, state.year],
    queryFn: () => api.getArchive({
      kind, civId: null, nationId: null, residentId: null,
      entityKind: null, entityId: null,
      search: submitted || null,
      yearFrom, yearTo: null, page, pageSize: 25,
    }),
  });
  const data = query.data;
  const entitySection = (entityKind: string | null): Section | null =>
    entityKind === "religion" ? "religions"
    : entityKind === "language" ? "languages"
    : entityKind === "work" ? "works"
    : entityKind === "wonder" ? "wonders"
    : entityKind === "ruin" ? "ruins"
    : entityKind === "figure" ? "figures"
    : entityKind === "idea" || entityKind === "school" || entityKind === "research"
      ? "academia" : null;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input {...FIELDS.getArchive.search} aria-label="搜索历史档案" value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索人物、国家、宗教、事件…"
          className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-black/30 px-3 text-sm" />
        <button type="button" aria-label="执行历史搜索"
          onClick={() => { setSubmitted(search.trim()); setPage(0); }}
          className="rounded-full bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)]">
          搜索
        </button>
        {([["all", "全部年代"], ["century", "近百年"], ["decade", "近十年"]] as const)
          .map(([key, label]) => (
            <button key={key} type="button" aria-label={`时间轴缩放：${label}`}
              aria-pressed={zoom === key}
              onClick={() => { setZoom(key); setPage(0); }}
              className={`rounded-full border px-2 py-1 text-xs ${
                zoom === key ? "border-[var(--teal)] text-[var(--teal)]"
                  : "border-[var(--border)] text-[var(--dim)]"}`}>
              {label}
            </button>
          ))}
      </div>
      {data && data.kinds.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="按事件类型筛选">
          <button type="button" aria-label="全部事件类型" aria-pressed={kind === null}
            onClick={() => { setKind(null); setPage(0); }}
            className={`rounded-full border px-2 py-0.5 text-xs ${kind === null ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
            全部
          </button>
          {data.kinds.slice(0, 18).map((k) => (
            <button key={k.kind} type="button" aria-label={`只看${k.kind}类历史`}
              aria-pressed={kind === k.kind}
              onClick={() => { setKind(k.kind); setPage(0); }}
              className={`rounded-full border px-2 py-0.5 text-xs ${kind === k.kind ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
              {k.kind} {k.count}
            </button>
          ))}
        </div>
      )}
      {query.isPending && <p className="mt-3 text-sm text-[var(--dim)]">正在翻阅永久档案…</p>}
      {query.error && <p className="mt-3 text-sm text-red-300">档案读取失败，请重试。</p>}
      {data && (
        <>
          <p className="mt-2 text-xs text-[var(--dim)]">
            共 {fmt(data.total)} 条永久记录（第 {data.page + 1} 页）·
            国家兴亡、宗教、科技、文化、家族与人物史都在此归档，不随时间删除
          </p>
          <div className="mt-2 space-y-2">
            {data.entries.map((e) => {
              const target = entitySection(e.entityKind);
              return (
                <Card key={`${e.id}-${e.year}`} title={`${e.year}年 · ${e.title}`}
                  sub={e.kind}>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{e.body}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {target && e.entityId != null && (
                      <LinkBtn label="查看百科条目" onClick={() => go(target, e.entityId as number)} />
                    )}
                    {e.residentId != null && (
                      <LinkBtn label="相关人物" onClick={() => onResident(e.residentId as number)} />
                    )}
                  </div>
                </Card>
              );
            })}
            {data.entries.length === 0 && (
              <Empty text="这一筛选下暂无记录。世界继续演化，历史会自己写下去。" />
            )}
          </div>
          <div className="mt-3 flex items-center justify-between">
            <button type="button" aria-label="历史档案上一页" disabled={page === 0}
              onClick={() => setPage(Math.max(0, page - 1))}
              className="rounded-full border border-[var(--border)] px-3 text-sm disabled:opacity-40">上一页</button>
            <span className="text-xs text-[var(--dim)]">第 {page + 1} 页</span>
            <button type="button" aria-label="历史档案下一页"
              disabled={(page + 1) * data.pageSize >= data.total}
              onClick={() => setPage(page + 1)}
              className="rounded-full border border-[var(--border)] px-3 text-sm disabled:opacity-40">下一页</button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------- nations ----------------
function Nations({ state, selId, go, onState, onTribe }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
  onState: (id: number) => void; onTribe: (id: number) => void;
}) {
  const nations = [...(state.states ?? [])]
    .sort((a, b) => Number(b.alive) - Number(a.alive) || b.pop - a.pop);
  if (!nations.length) return <Empty text="尚无国家诞生。部落五维达标并持续数年后，国家将自然形成。" />;
  return (
    <div className="space-y-2">
      {nations.map((n) => {
        const rel = (state.religions ?? []).find((x) => x.id === n.officialReligionId);
        const lang = (state.languages ?? []).find((l) => l.id === n.officialLanguageId);
        const open = selId === n.id;
        return (
          <Card key={n.id} active={open}
            title={`${n.flag.symbol} ${n.name}`}
            sub={`${POLITY_LABELS[n.polity]} · ${n.foundedYear}年建国${n.alive ? "" : ` · ${n.diedYear ?? "?"}年灭亡`} · 都${n.capitalName}`}
            onClick={() => go("nations", n.id)}>
            <p className="mt-1 text-sm text-[var(--dim)]">
              人口{fmt(n.pop)} · 统治者{n.rulerName}（{n.dynasty}）·
              {n.currencyKind !== "none" ? n.currencyName : "以物易物"} ·
              满意度{Math.round(n.satisfaction)} · 合法性{Math.round(n.legitimacy)}
            </p>
            {open && (
              <div className="mt-2 space-y-1.5 text-sm">
                <p>官方信仰：{rel ? `${rel.name}（${n.religiousPolicy ?? "共存"}）` : "未确立"}
                  {rel && <> <LinkBtn label="宗教条目" onClick={() => go("religions", rel.id)} /></>}
                </p>
                <p>官方语言：{lang ? `${lang.name}（${SCRIPT_LABELS[lang.scriptStage]}）` : "未确立"}
                  {lang && <> <LinkBtn label="语言条目" onClick={() => go("languages", lang.id)} /></>}
                </p>
                {n.ideaRoute && <p className="text-[var(--dim)]">{n.ideaRoute}</p>}
                <p className="text-[var(--dim)]">建国：{n.foundingNote}</p>
                <p className="text-[var(--dim)]">
                  历代统治者：{n.rulers.map((x) => `${x.name}(${x.fromYear}–${x.toYear ?? "今"})`).join("、") || "—"}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {n.alive && <LinkBtn label="国家详情" onClick={() => onState(n.id)} />}
                  <LinkBtn label="首都部落" onClick={() => onTribe(n.capitalTribeId)} />
                </div>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ---------------- religions ----------------
function Religions({ state, selId, go, onResident, onLocate }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
  onResident: (id: number) => void; onLocate: (x: number, y: number) => void;
}) {
  const religions = [...(state.religions ?? [])]
    .sort((a, b) => Number(b.alive) - Number(a.alive) || b.followers - a.followers);
  if (!religions.length) return <Empty text="宗教尚未成形。居民的图腾与信仰会在灾害、神迹与讲述中凝聚。" />;
  return (
    <div className="space-y-2">
      {religions.map((rel) => {
        const open = selId === rel.id;
        const parent = (state.religions ?? []).find((x) => x.id === rel.parentId);
        return (
          <Card key={rel.id} active={open}
            title={`${rel.symbol} ${rel.name}`}
            sub={`${RELIGION_KIND_LABELS[rel.kind]} · ${rel.foundedYear}年创立${rel.alive ? ` · 信徒${fmt(rel.followers)}` : ` · ${rel.diedYear ?? "?"}年消亡（鼎盛${fmt(rel.peakFollowers)}）`}`}
            onClick={() => go("religions", rel.id)}>
            <p className="mt-1 text-sm text-[var(--dim)]">
              创始人{rel.founderName} · 圣地{rel.holySite.name} · 宽容{Math.round(rel.tolerance)} · 传教{Math.round(rel.missionary)}
            </p>
            {open && (
              <div className="mt-2 space-y-1.5 text-sm">
                <p>教义：{rel.doctrine}</p>
                <p className="text-[var(--dim)]">
                  神灵：{rel.deities.join("、") || "无"} · 仪式：{rel.rituals.join("、")}
                </p>
                <p className="text-[var(--dim)]">对造物主的解读：{rel.creatorView}</p>
                {parent && <p>源流：<LinkBtn label={parent.name} onClick={() => go("religions", parent.id)} /></p>}
                {rel.mergedFrom.length > 0 && (
                  <p className="text-[var(--dim)]">由{rel.mergedFrom.length}种信仰融合而成</p>
                )}
                <ul className="list-inside list-disc text-[var(--dim)]">
                  {rel.history.slice(-6).map((h, i) => <li key={i}>{h}</li>)}
                </ul>
                <div className="flex flex-wrap gap-1.5">
                  {rel.founderId != null && (
                    <LinkBtn label="创始人档案" onClick={() => onResident(rel.founderId as number)} />
                  )}
                  <LinkBtn label="定位圣地" onClick={() => onLocate(rel.holySite.x, rel.holySite.y)} />
                </div>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ---------------- languages ----------------
function Languages({ state, selId, go }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
}) {
  const languages = [...(state.languages ?? [])]
    .sort((a, b) => b.speakers - a.speakers);
  if (!languages.length) return <Empty text="语言尚未分化。" />;
  const childrenOf = (id: number) => languages.filter((l) => l.parentId === id);
  return (
    <div className="space-y-2">
      {languages.map((lang) => {
        const open = selId === lang.id;
        const parent = languages.find((l) => l.id === lang.parentId);
        const kids = childrenOf(lang.id);
        return (
          <Card key={lang.id} active={open} title={lang.name}
            sub={`${LANGUAGE_STATUS_LABELS[lang.status]} · ${SCRIPT_LABELS[lang.scriptStage]} · 使用者${fmt(lang.speakers)}`}
            onClick={() => go("languages", lang.id)}>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {lang.foundedYear}年形成{parent ? ` · 源自${parent.name}` : " · 独立源头"}
              {lang.loanwords > 0 ? ` · 借词${lang.loanwords}` : ""}
              {lang.decipheredYear ? ` · ${lang.decipheredYear}年被破译` : ""}
            </p>
            {open && (
              <div className="mt-2 space-y-1.5 text-sm">
                <p className="text-[var(--dim)]">{lang.note}</p>
                {parent && <p>母语：<LinkBtn label={parent.name} onClick={() => go("languages", parent.id)} /></p>}
                {kids.length > 0 && (
                  <p>方言/后代语言：{kids.map((k) => (
                    <span key={k.id} className="mr-1.5">
                      <LinkBtn label={k.name} onClick={() => go("languages", k.id)} />
                    </span>
                  ))}</p>
                )}
                <p className="text-[var(--dim)]">
                  文字阶段：{SCRIPT_LABELS.map((s, i) =>
                    i === lang.scriptStage ? `【${s}】` : s).join(" → ")}
                </p>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ---------------- technology ----------------
function Tech({ state }: { state: WorldState }) {
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const best = (id: string, adv: boolean) => Math.max(0, ...tribes.map((t) =>
    adv ? (t.advTechs?.[id]?.m ?? 0) : (t.techs[id]?.m ?? 0)));
  const holders = (id: string, adv: boolean) => tribes
    .filter((t) => (adv ? (t.advTechs?.[id]?.m ?? 0) : (t.techs[id]?.m ?? 0)) >= 22)
    .map((t) => t.name);
  const row = (id: string, name: string, desc: string, adv: boolean,
    prereq: string[]) => {
    const m = best(id, adv);
    const hs = holders(id, adv);
    return (
      <Card key={id} title={name}
        sub={m >= 22 ? `已掌握 · 最高熟练${Math.round(m)}` : m > 0 ? `摸索中 · ${Math.round(m)}` : "未发现"}>
        <p className="mt-1 text-sm text-[var(--dim)]">{desc}</p>
        <p className="mt-0.5 text-xs text-[var(--dim)]">
          {prereq.length ? `前置：${prereq.join("、")} · ` : ""}
          {hs.length ? `掌握者：${hs.slice(0, 5).join("、")}${hs.length > 5 ? `等${hs.length}个部落` : ""}` : "尚无部落掌握"}
        </p>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/40">
          <div className="h-full rounded-full bg-[var(--teal)]"
            style={{ width: `${Math.min(100, m)}%` }} />
        </div>
      </Card>
    );
  };
  const nameOf = (id: string) =>
    ADV_TECH_DEFS.find((d) => d.id === id)?.name ??
    TECH_DEFS.find((d) => d.id === id)?.name ?? id;
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-bold">原始科技（实践发明）</h3>
        <div className="mt-2 space-y-2">
          {TECH_DEFS.map((d) => row(d.id, d.name, d.desc, false, d.prereq.map(nameOf)))}
        </div>
      </div>
      <div>
        <h3 className="font-bold">进阶科技（古典时代）</h3>
        <div className="mt-2 space-y-2">
          {ADV_TECH_DEFS.filter((d) => !MEDIEVAL_TECH_IDS.includes(d.id))
            .map((d) => row(d.id, d.name, d.desc, true, d.prereq.map(nameOf)))}
        </div>
      </div>
      <div>
        <h3 className="font-bold">中世纪科技（古典→中世纪过渡）</h3>
        <p className="mt-0.5 text-xs text-[var(--dim)]">
          当前最先进部落已掌握{Math.max(0, ...tribes.map(medievalTechCount))}/15项中世纪科技；
          时代判定综合科技、生产力、人口、经济、文化与制度，可倒退。
        </p>
        <div className="mt-2 space-y-2">
          {ADV_TECH_DEFS.filter((d) => MEDIEVAL_TECH_IDS.includes(d.id))
            .map((d) => row(d.id, d.name, d.desc, true, d.prereq.map(nameOf)))}
        </div>
      </div>
      <p className="text-xs text-[var(--dim)]">
        各文明时代：{state.civs.filter((c) => c.alive)
          .map((c) => `${c.name}·${ERAS[c.eraIdx ?? 0]}`).join("；")}
      </p>
    </div>
  );
}

// ---------------- figures ----------------
function Figures({ state, selId, onResident }: {
  state: WorldState; selId: number | null;
  onResident: (id: number) => void;
}) {
  const figures = [...(state.figures ?? [])]
    .sort((a, b) => (b.evaluation ?? 0) - (a.evaluation ?? 0));
  const worksByAuthor = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const w of state.works ?? []) {
      map.set(w.authorId, [...(map.get(w.authorId) ?? []), w.title]);
    }
    return map;
  }, [state.works]);
  if (!figures.length) return <Empty text="尚无历史人物被载入档案。杰出居民的事迹会被后世记住。" />;
  return (
    <div className="space-y-2">
      {figures.map((f) => (
        <Card key={f.id} active={selId === f.id}
          title={`${f.house}${f.name}`}
          sub={`${f.title} · ${f.bornYear}–${f.diedYear ?? "今"}年 · ${f.roleType ?? JOB_LABELS[f.job]}`}
          onClick={() => onResident(f.id)}>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {f.tribeName}{f.stateName ? ` · ${f.stateName}` : ""} ·
            声望{Math.round(f.fame)} · 后世评价{Math.round(f.evaluation ?? 50)}
            {f.evalNote ? `（${f.evalNote}）` : ""}
          </p>
          {(f.deeds.length > 0 || worksByAuthor.has(f.id)) && (
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              {f.deeds.slice(-3).join("；")}
              {worksByAuthor.has(f.id)
                ? ` · 著作：${(worksByAuthor.get(f.id) ?? []).join("、")}` : ""}
            </p>
          )}
        </Card>
      ))}
      <p className="text-xs text-[var(--dim)]">
        更早的人物档案已转入「世界历史」永久档案，可按姓名搜索。
      </p>
    </div>
  );
}

// ---------------- works ----------------
function Works({ state, selId, go, onResident }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
  onResident: (id: number) => void;
}) {
  const [kind, setKind] = useState<string | null>(null);
  const works = [...(state.works ?? [])]
    .filter((w) => !kind || w.kind === kind)
    .sort((a, b) => b.influence - a.influence);
  if (!(state.works ?? []).length) {
    return <Empty text="尚无文化作品。学者、祭司、艺术家与长者会根据亲历之事创作。" />;
  }
  return (
    <div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="按作品类型筛选">
        <button type="button" aria-label="全部作品类型" aria-pressed={kind === null}
          onClick={() => setKind(null)}
          className={`rounded-full border px-2 py-0.5 text-xs ${kind === null ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
          全部
        </button>
        {Object.entries(WORK_KIND_LABELS).map(([key, label]) => (
          <button key={key} type="button" aria-label={`只看${label}`}
            aria-pressed={kind === key} onClick={() => setKind(key)}
            className={`rounded-full border px-2 py-0.5 text-xs ${kind === key ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-2 space-y-2">
        {works.slice(0, 60).map((w) => {
          const open = selId === w.id;
          const lang = (state.languages ?? []).find((l) => l.id === w.languageId);
          const authorAlive = (state.residents ?? []).some((p) => p.id === w.authorId);
          return (
            <Card key={w.id} active={open} title={w.title}
              sub={`${WORK_KIND_LABELS[w.kind]} · ${w.authorName} · ${w.year}年`}
              onClick={() => go("works", w.id)}>
              <p className="mt-1 text-sm text-[var(--dim)]">
                影响力{Math.round(w.influence)} · 抄本{w.copies} · 保存度{Math.round(w.condition)}% ·
                {w.status === "lost" ? "已失传" : w.status === "rediscovered" ? "重新发现" : "流传中"}
                {authorAlive ? "" : " · 作者已逝，作品仍在传播"}
              </p>
              {open && (
                <div className="mt-2 space-y-1.5 text-sm">
                  <p>创作背景：{w.background}</p>
                  <p className="text-[var(--dim)]">
                    语言：{lang?.name ?? "口传"} · 藏于{w.locationTribeIds.length}个部落
                  </p>
                  <ul className="list-inside list-disc text-[var(--dim)]">
                    {w.history.slice(-5).map((h, i) => <li key={i}>{h}</li>)}
                  </ul>
                  <LinkBtn label="作者档案" onClick={() => onResident(w.authorId)} />
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- academia & ideas ----------------
function Academia({ state, selId, go, onResident, onTribe }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
  onResident: (id: number) => void; onTribe: (id: number) => void;
}) {
  const tribes = (state.tribes ?? []).filter((t) => t.alive)
    .sort((a, b) => (b.edu?.academia ?? 0) - (a.edu?.academia ?? 0));
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-bold">教育与学术水平</h3>
        <div className="mt-2 space-y-2">
          {tribes.slice(0, 10).map((t) => (
            <Card key={t.id} title={`${t.cityName}（${t.name}）`}
              sub={`识字${Math.round(t.edu?.literacy ?? 0)}% · 入学${Math.round(t.edu?.schooling ?? 0)}% · 学术${Math.round(t.edu?.academia ?? 0)}`}
              onClick={() => onTribe(t.id)}>
              <p className="mt-1 text-sm text-[var(--dim)]">
                教师{t.edu?.teachers ?? 0} · 学者{t.edu?.scholars ?? 0} ·
                学校{t.urban?.buildings.school ?? 0} 学院{t.urban?.buildings.academy ?? 0}
                图书馆{t.urban?.buildings.library ?? 0} 研究院{t.urban?.buildings.institute ?? 0}
                天文台{t.urban?.buildings.observatory ?? 0} ·
                研究经费约{Math.round(t.edu?.researchFund ?? 0)}
              </p>
            </Card>
          ))}
        </div>
      </div>
      <div>
        <h3 className="font-bold">学派与理论</h3>
        <div className="mt-2 space-y-2">
          {(state.thoughtSchools ?? []).length === 0 &&
            <Empty text="尚无学派。学术积累深厚的城市会诞生学派与理论。" />}
          {[...(state.thoughtSchools ?? [])]
            .sort((a, b) => b.influence - a.influence).map((school) => (
            <Card key={school.id} active={selId === school.id} title={school.name}
              sub={`${school.field} · ${school.foundedYear}年 · ${school.status === "active" ? "活跃" : school.status === "refuted" ? "已被证伪" : "修正后复兴"} · 影响力${Math.round(school.influence)}`}
              onClick={() => go("academia", school.id)}>
              <p className="mt-1 text-sm text-[var(--dim)]">
                创始人{school.founderName} · 门徒约{school.adherents} · 理论：「{school.theory}」
              </p>
              {selId === school.id && (
                <div className="mt-2 space-y-1.5 text-sm">
                  <ul className="list-inside list-disc text-[var(--dim)]">
                    {school.history.slice(-5).map((h, i) => <li key={i}>{h}</li>)}
                  </ul>
                  <LinkBtn label="创始人档案" onClick={() => onResident(school.founderId)} />
                </div>
              )}
            </Card>
          ))}
        </div>
      </div>
      <div>
        <h3 className="font-bold">研究项目</h3>
        <div className="mt-2 space-y-2">
          {(state.researchProjects ?? []).length === 0 &&
            <Empty text="暂无研究项目。学者、设施、经费与材料齐备时研究才会启动。" />}
          {[...(state.researchProjects ?? [])].reverse().slice(0, 16).map((p) => (
            <Card key={p.id} title={`${p.techName}研究`}
              sub={`${p.leaderName}主持 · ${p.startedYear}年启动 · ${p.status === "active" ? `进度${Math.round(p.progress / Math.max(p.needed, 1) * 100)}%` : p.status === "done" ? "已攻克" : p.status === "failed" ? "失败" : "中断"}`}>
              <p className="mt-1 text-sm text-[var(--dim)]">
                已耗经费约{Math.round(p.fundingSpent)}{p.wrongTheory ? " · 曾推翻错误理论" : ""} · {p.note}
              </p>
            </Card>
          ))}
        </div>
      </div>
      <div>
        <h3 className="font-bold">思想运动</h3>
        <div className="mt-2 space-y-2">
          {(state.ideas ?? []).filter((i) => i.alive).length === 0 &&
            <Empty text="思想尚未成潮。教育、财富差距与政治环境会催生它们。" />}
          {[...(state.ideas ?? [])].filter((i) => i.alive)
            .sort((a, b) => b.influence - a.influence).map((idea) => (
            <Card key={idea.id} active={selId === idea.id} title={idea.name}
              sub={`${IDEA_LABELS[idea.kind]} · ${idea.foundedYear}年 · 影响力${Math.round(idea.influence)}`}
              onClick={() => go("academia", idea.id)}>
              <p className="mt-1 text-sm text-[var(--dim)]">
                提出者{idea.founderName} · {idea.cause}
              </p>
              {selId === idea.id && (
                <div className="mt-2 space-y-1.5 text-sm">
                  <ul className="list-inside list-disc text-[var(--dim)]">
                    {idea.history.slice(-5).map((h, i) => <li key={i}>{h}</li>)}
                  </ul>
                  <LinkBtn label="提出者档案" onClick={() => onResident(idea.founderId)} />
                </div>
              )}
            </Card>
          ))}
          {(state.states ?? []).filter((n) => n.alive && n.ideaRoute).map((n) => (
            <p key={n.id} className="text-sm text-[var(--dim)]">· {n.ideaRoute}</p>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------- wonders ----------------
function Wonders({ state, selId, onLocate, onTribe }: {
  state: WorldState; selId: number | null;
  onLocate: (x: number, y: number) => void; onTribe: (id: number) => void;
}) {
  const wonders = [...(state.wonders ?? [])]
    .sort((a, b) => b.culturalValue - a.culturalValue);
  if (!wonders.length) {
    return <Empty text="尚无奇观立项。经济、科技、信仰与统治者追求齐备时，文明会自主规划大型工程。" />;
  }
  return (
    <div className="space-y-2">
      {wonders.map((w) => {
        const open = selId === w.id;
        const paidTotal = Object.values(w.paid).reduce((a, v) => a + v, 0);
        const costTotal = Object.values(w.cost).reduce((a, v) => a + v, 0);
        return (
          <Card key={w.id} active={open} title={w.name}
            sub={`${WONDER_LABELS[w.kind]} · ${WONDER_PHASE_LABELS[w.phase]} · ${w.era}`}
            onClick={() => onLocate(w.x, w.y)}>
            <p className="mt-1 text-sm text-[var(--dim)]">
              坐标({w.x}, {w.y}) · {w.builderName}主持 · {w.startedYear}年立项
              {w.completedYear ? ` · ${w.completedYear}年建成` : ""} ·
              完好度{Math.round(w.condition)}% · 文化价值{Math.round(w.culturalValue)}
            </p>
            {(w.phase === "gathering" || w.phase === "building" || w.phase === "repairing") && (
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/40">
                <div className="h-full rounded-full bg-[var(--accent)]"
                  style={{ width: `${Math.min(100, w.phase === "building"
                    ? w.progress / Math.max(w.needed, 1) * 100
                    : paidTotal / Math.max(costTotal, 1) * 100)}%` }} />
              </div>
            )}
            {open && (
              <ul className="mt-2 list-inside list-disc text-sm text-[var(--dim)]">
                {w.history.slice(-6).map((h, i) => <li key={i}>{h}</li>)}
              </ul>
            )}
            <div className="mt-1.5 flex gap-1.5">
              <LinkBtn label="在地图定位" onClick={() => onLocate(w.x, w.y)} />
              <LinkBtn label="建造者部落" onClick={() => onTribe(w.tribeId)} />
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// ---------------- ruins ----------------
function Ruins({ state, selId, go, onLocate }: {
  state: WorldState; selId: number | null;
  go: (s: Section, id: number) => void;
  onLocate: (x: number, y: number) => void;
}) {
  const ruins = [...(state.ruins ?? [])]
    .sort((a, b) => Number(b.discovered) - Number(a.discovered));
  if (!ruins.length) return <Empty text="大地上尚无遗迹。" />;
  return (
    <div className="space-y-2">
      {ruins.map((ruin) => {
        const open = selId === ruin.id;
        const artifacts = ruin.artifacts ?? [];
        const found = artifacts.filter((a) => a.foundYear != null);
        return (
          <Card key={ruin.id} active={open}
            title={ruin.discovered ? ruin.name : "未探索的遗迹痕迹"}
            sub={`${ruin.heritageKind ?? ruin.kind} · 坐标(${ruin.x}, ${ruin.y})`}
            onClick={() => go("ruins", ruin.id)}>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {ruin.discovered
                ? `源于${ruin.originName ?? "远古文明"} · 始建于${ruin.foundedYear ?? "?"}年 · ${ruin.discoveredYear ?? "?"}年被发现 · 发掘${Math.round(ruin.excavation ?? 0)}% · 完好度${Math.round(ruin.condition ?? 0)}%`
                : "探索者尚未抵达，只在传说与地名中留下影子。"}
            </p>
            {open && ruin.discovered && (
              <div className="mt-2 space-y-1.5 text-sm">
                {found.length > 0 ? (
                  <ul className="list-inside list-disc text-[var(--dim)]">
                    {found.map((a) => (
                      <li key={a.id}>
                        {a.name}（{a.material}，{a.year}年，保存度{Math.round(a.condition)}%）
                        {a.foundByName ? ` — ${a.foundYear}年由${a.foundByName}发掘` : ""}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[var(--dim)]">尚未出土文物。</p>}
                {artifacts.length > found.length && (
                  <p className="text-[var(--dim)]">
                    估计仍有{artifacts.length - found.length}件文物埋藏地下。
                  </p>
                )}
                {ruin.reusedByTribeId != null && (
                  <p className="text-[var(--dim)]">已被后世文明修缮重新利用。</p>
                )}
              </div>
            )}
            <div className="mt-1.5">
              <LinkBtn label="在地图定位" onClick={() => onLocate(ruin.x, ruin.y)} />
            </div>
          </Card>
        );
      })}
    </div>
  );
}


/** Empire & seafaring entries: provinces, ships, companies, discoveries —
 *  all read live from simulation state, cross-linked to people/places. */
function EmpireEntries({ state, onLocate, onResident, onState }: {
  state: WorldState;
  onLocate: (x: number, y: number) => void;
  onResident: (id: number) => void;
  onState: (id: number) => void;
}) {
  const nations = (state.states ?? []).filter((n) => n.alive);
  const provinces = (state.provinces ?? [])
    .filter((p) => p.dissolvedYear == null);
  const ships = (state.ships ?? []).filter((s) => s.phase !== "wrecked");
  const wrecked = (state.ships ?? []).filter((s) => s.phase === "wrecked");
  const companies = (state.companies ?? []);
  const overseas = (state.overseas ?? []);
  const empty = !nations.length && !ships.length && !companies.length;
  if (empty) {
    return (
      <p className="rounded-2xl bg-[var(--surface2)]/60 p-3 text-sm leading-relaxed text-[var(--dim)]">
        帝国、行省、船舶与商业组织的档案将在它们真实诞生后出现在这里：
        国家凭五维条件建国、凭领土人口行政经济文化称帝；船只由真实材料
        与船匠建造；商会公司由商人出资组建。
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {nations.map((n) => (
        <Card key={`n${n.id}`}
          title={`${n.isEmpire ? "👑 " : ""}${n.name}`}
          sub={`${n.isEmpire ? "帝国" : "国家"} · 人口${fmt(n.pop)} · 国力${Math.round(n.powerScore ?? 0)}`}
          onClick={() => onState(n.id)}>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            行省{provinces.filter((p) => p.nationId === n.id).length}处 ·
            军队{(state.armies ?? []).filter((a) => a.nationId === n.id && a.size > 0)
              .reduce((a, u) => a + u.size, 0)}人 ·
            船只{ships.filter((s) => s.nationId === n.id).length}艘
            {n.powerTags?.length ? ` · ${n.powerTags.join(" / ")}` : ""}
          </p>
        </Card>
      ))}
      {provinces.slice(0, 30).map((p) => (
        <Card key={`p${p.id}`} title={p.name}
          sub={`首府${p.capitalName} · 人口${fmt(p.pop)}`}
          onClick={() => onLocate(p.x, p.y)}>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            {p.cultureNote}；{p.resourcesNote}。自治{Math.round(p.autonomy)} ·
            忠诚{Math.round(p.loyalty)} · 动荡{Math.round(p.unrest)}
            {p.governorName ? (
              <>
                {" "}· 长官{" "}
                <button type="button" aria-label={`查看长官${p.governorName}`}
                  onClick={() => p.governorId != null && onResident(p.governorId)}
                  className="font-bold text-[var(--text)] underline">
                  {p.governorName}
                </button>
              </>
            ) : ""}
          </p>
        </Card>
      ))}
      {[...ships, ...wrecked].slice(0, 30).map((sh) => (
        <Card key={`s${sh.id}`} title={`⛵ ${sh.name}`}
          sub={`${sh.ownerName} · 母港${sh.homePort}${sh.phase === "wrecked" ? " · 已沉没" : ""}`}
          onClick={() => onLocate(sh.x, sh.y)}>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            {sh.foundedYear}年建造 · 航程{fmt(sh.distanceSailed)}格 ·
            远航{sh.voyages}次
            {sh.captainName ? (
              <>
                {" "}· 船长{" "}
                <button type="button" aria-label={`查看船长${sh.captainName}`}
                  onClick={() => sh.captainId != null && onResident(sh.captainId)}
                  className="font-bold text-[var(--text)] underline">
                  {sh.captainName}
                </button>
              </>
            ) : ""}
            {sh.history.length ? `。${sh.history[sh.history.length - 1]}` : ""}
          </p>
        </Card>
      ))}
      {companies.slice(0, 20).map((c) => (
        <Card key={`c${c.id}`} title={c.name}
          sub={`${c.homeName} · ${c.foundedYear}年创立${c.alive ? "" : " · 已破产"}`}>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            资产{fmt(c.assets)} · 成员{c.memberIds.length}人 ·
            经营范围{Math.round(c.reach)}
            {c.history.length ? `。${c.history[c.history.length - 1]}` : ""}
          </p>
        </Card>
      ))}
      {overseas.slice(0, 20).map((o) => (
        <Card key={`o${o.id}`} title={`🌱 ${o.name}`}
          sub={`${o.foundedYear}年建立${o.alive ? "" : " · 已独立/消亡"}`}
          onClick={() => onLocate(o.x, o.y)}>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            本地认同{Math.round(o.identity)} · 自治{Math.round(o.autonomy)} ·
            对母国忠诚{Math.round(o.loyalty)}
            {o.history.length ? `。${o.history[o.history.length - 1]}` : ""}
          </p>
        </Card>
      ))}
      {(state.geoTimeline ?? []).length > 0 && (
        <Card title="🌍 地理大发现时间轴"
          sub={`共${(state.geoTimeline ?? []).length}条`}>
          <div className="mt-1 space-y-1 text-xs leading-relaxed text-[var(--dim)]">
            {[...(state.geoTimeline ?? [])].reverse().slice(0, 15).map((g) => (
              <p key={g.id}>
                <span className="font-bold text-[var(--accent)]">{g.year}年</span>
                {" "}{g.title}
              </p>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
