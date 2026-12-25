import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

type Data = ApiResponse<typeof api, "getObservatory">;
type Verify = ApiResponse<typeof api, "verifySave">;

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");
const SEASONS = ["春", "夏", "秋", "冬"];

function Spark({ values, color = "var(--teal)", label }: {
  values: number[]; color?: string; label: string;
}) {
  if (values.length < 2) {
    return <p className="text-xs text-[var(--dim)]">{label}：趋势记录积累中（每年记录一次）。</p>;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(1, max - min);
  const points = values.map((v, i) =>
    `${(i / (values.length - 1)) * 100},${26 - ((v - min) / range) * 22}`).join(" ");
  return (
    <div>
      <svg viewBox="0 0 100 28" className="h-8 w-full" role="img"
        aria-label={`${label}趋势：从${fmt(values[0] ?? 0)}到${fmt(values[values.length - 1] ?? 0)}`}>
        <polyline points={points} fill="none" stroke={color} strokeWidth="1.6"
          vectorEffect="non-scaling-stroke" />
      </svg>
      <p className="text-[11px] text-[var(--dim)]">
        {label} {fmt(values[0] ?? 0)} → {fmt(values[values.length - 1] ?? 0)}
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="font-display text-base font-black">{title}</h3>
      <div className="mt-2 space-y-2">{children}</div>
    </section>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface2)]/60 p-3">
      {children}
    </div>
  );
}

export function ObservatoryPanel({ onNotice }: { onNotice: (text: string) => void }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["observatory"],
    queryFn: () => api.getObservatory({}),
    staleTime: 15000,
  });
  const [verify, setVerify] = useState<Verify | null>(null);
  const verifyMut = useMutation({
    mutationFn: () => api.verifySave({}),
    onSuccess: (d) => {
      setVerify(d);
      onNotice(d.ok ? "存档完整性校验通过：校验和与守恒审计均正常。"
        : "存档校验发现问题，详情见观测中心「存档健康」。");
    },
    onError: () => onNotice("存档校验暂时失败，存档不受影响，请稍后再试。"),
  });
  const backupMut = useMutation({
    mutationFn: () => api.createBackup({}),
    onSuccess: (d) => {
      if (d.notice) onNotice(d.notice);
      void qc.invalidateQueries({ queryKey: ["observatory"] });
      void qc.invalidateQueries({ queryKey: ["state"] });
    },
    onError: () => onNotice("创建备份暂时失败，存档不受影响，请稍后再试。"),
  });

  if (query.isPending) {
    return <p className="text-sm text-[var(--dim)]">正在汇总真实模拟数据…</p>;
  }
  if (query.error || !query.data) {
    return (
      <div>
        <h2 className="font-display text-xl font-black">📡 文明观测中心</h2>
        <p className="mt-2 text-sm text-red-300">观测数据读取失败，世界演化不受影响。</p>
        <button type="button" aria-label="重新读取观测数据"
          onClick={() => void query.refetch()}
          className="mt-3 rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)]">
          重新读取
        </button>
      </div>
    );
  }
  const d: Data = query.data;
  const r = d.runtime;
  const dem = d.demography;
  const maxAgeBand = Math.max(1, ...dem.ageStructure.map((b) => b.pop));

  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-xl font-black">📡 文明观测中心</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {r.name} · 第{r.year}年{SEASONS[r.season]}季 · 全部指标来自真实模拟状态与永久档案。
          </p>
        </div>
        <button type="button" aria-label="刷新观测数据"
          onClick={() => void query.refetch()}
          className="shrink-0 rounded-full border border-[var(--border)] px-3 text-sm">
          {query.isFetching ? "刷新中…" : "刷新"}
        </button>
      </div>

      <Section title="运行状态">
        <Card>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
            <span>人口 <b>{fmt(r.pop)}</b>（{fmt(r.agents)} 名代理）</span>
            <span>文明 {r.civs} · 部落 {r.tribes}</span>
            <span>国家 {r.nations}（帝国 {r.empires}）</span>
            <span>累计 {fmt(r.seasonCount)} 季</span>
            <span>自动演化 {r.offlineEnabled ? "开启（约1年/10分钟）" : "已暂停"}</span>
            <span>待补算 {r.autoRemainingSeasons} 季</span>
            <span>上季模拟耗时 {r.lastSeasonMs} ms</span>
            <span>平均每季 {r.avgSeasonMs} ms</span>
            <span>存档 {(r.stateBytes / 1048576).toFixed(1)} MB · rev {r.rev}</span>
            <span>校验和 {r.checksumOk == null ? "旧档待生成" : r.checksumOk ? "✓ 正常" : "✗ 不一致"}</span>
          </div>
          {r.advanceJob ? (
            <p className="mt-2 text-xs text-[var(--teal)]">
              推进任务：{r.advanceJob.status === "running" ? "运行中"
                : r.advanceJob.status === "paused" ? "已暂停"
                : r.advanceJob.status === "done" ? "已完成" : "已取消"}
              ，已推进 {Math.floor(r.advanceJob.doneSeasons / 4)}/
              {Math.floor(r.advanceJob.totalSeasons / 4)} 年
              （{r.advanceJob.doneSeasons}/{r.advanceJob.totalSeasons} 季）
            </p>
          ) : (
            <p className="mt-2 text-xs text-[var(--dim)]">当前没有手动推进任务。</p>
          )}
          <p className="mt-1 text-xs text-[var(--dim)]">
            出生/死亡/迁徙等流量计数自第{r.statsSinceYear}年起真实累计；
            此前年份只有人口趋势记录，不虚构流量。
          </p>
        </Card>
      </Section>

      <Section title="人口结构与流量">
        <Card>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
            <span>出生率 <b>{dem.birthRate}</b>‰/年</span>
            <span>死亡率 <b>{dem.deathRate}</b>‰/年</span>
            <span>迁徙率 <b>{dem.migrationRate}</b>‰/年</span>
            <span>平均年龄 {dem.avgAge} 岁</span>
            <span>女性占比 {dem.femaleShare}%</span>
            <span>抚养比 {dem.dependencyRatio}</span>
            <span>患病人口 {fmt(dem.sick)}</span>
            <span>流浪人口 {fmt(dem.serving.wanderers)}</span>
          </div>
          {dem.lastYear && (
            <p className="mt-2 text-xs text-[var(--dim)]">
              最近完整年度（{dem.lastYear.year}年）：出生 {fmt(dem.lastYear.births)}
              （{dem.lastYear.birthRate ?? "—"}‰）· 死亡 {fmt(dem.lastYear.deaths)}
              （{dem.lastYear.deathRate ?? "—"}‰，其中战争 {fmt(dem.lastYear.warDeaths)}）
              · 迁徙 {fmt(dem.lastYear.migrants)}（{dem.lastYear.migrationRate ?? "—"}‰）
            </p>
          )}
          <p className="mt-1 text-xs text-[var(--dim)]">
            累计：出生 {fmt(dem.birthsTotal)} · 死亡 {fmt(dem.deathsTotal)}
            （战争 {fmt(dem.warDeathsTotal)}）· 迁徙 {fmt(dem.migrantsTotal)}
            · 征募入伍/上船/探险 {fmt(dem.recruitedTotal)}
            · 海外移民 {fmt(dem.colonistsTotal)}
            {dem.godAddedTotal > 0 ? ` · 神明赐予 ${fmt(dem.godAddedTotal)}` : ""}
          </p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            在役：军队 {fmt(dem.serving.army)} 人 · 船员 {fmt(dem.serving.ship)} 人
            · 探险队 {fmt(dem.serving.expedition)} 人
          </p>
          <div className="mt-3 space-y-1">
            {dem.ageStructure.map((b) => (
              <div key={b.label} className="flex items-center gap-2 text-xs">
                <span className="w-14 shrink-0 text-[var(--dim)]">{b.label}</span>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-black/40">
                  <div className="h-full rounded-full bg-[var(--teal)]"
                    style={{ width: `${(b.pop / maxAgeBand) * 100}%` }} />
                </div>
                <span className="w-16 text-right">{fmt(b.pop)} 人</span>
              </div>
            ))}
          </div>
          <div className="mt-3">
            <Spark label="人口趋势（近60年记录）"
              values={dem.yearly.map((y) => y.pop)} />
          </div>
        </Card>
      </Section>

      <Section title="文明趋势与下一时代">
        {d.civs.length === 0 && (
          <p className="text-sm text-[var(--dim)]">当前没有存活文明。</p>
        )}
        {d.civs.map((c) => (
          <Card key={c.id}>
            <p className="font-bold">
              <span className="mr-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-xs text-white"
                style={{ background: c.color }}>{c.symbol}</span>
              {c.name}
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                {c.era} · {fmt(c.pop)}人 · {c.tribes}个部落
                {c.nation ? ` · ${c.isEmpire ? "帝国" : "国家"}「${c.nation}」` : " · 尚未建国"}
              </span>
            </p>
            <div className="mt-1.5 grid grid-cols-3 gap-x-2 gap-y-1 text-xs text-[var(--dim)]">
              <span>综合分 {c.eraScore}</span>
              <span>科技 {c.tech}</span>
              <span>财富 {fmt(c.wealth)}</span>
              <span>军事 {fmt(c.military)}</span>
              <span>文化 {fmt(c.culture)}</span>
              <span>稳定 {c.stability}</span>
              <span>已知世界 {c.knownPct}%</span>
              <span>识字率 {c.literacy}%</span>
              <span>人均粮食 {c.foodPerPop} 季</span>
            </div>
            <p className="mt-1 text-[11px] text-[var(--dim)]">
              分项：科技{c.parts.tech} · 生产{c.parts.prod} · 人口{c.parts.pop}
              · 经济{c.parts.econ} · 文化{c.parts.culture} · 制度{c.parts.inst}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <Spark label="人口" values={c.trend.map((t) => t.pop)} />
              <Spark label="综合分" color="var(--accent)"
                values={c.trend.map((t) => t.eraScore)} />
              <Spark label="科技" color="#8ab4ff"
                values={c.trend.map((t) => t.tech)} />
              <Spark label="财富" color="#f2c14e"
                values={c.trend.map((t) => t.wealth)} />
            </div>
            {c.gap.nextEra ? (
              <div className="mt-2 text-xs leading-relaxed">
                <p className="font-bold text-[var(--accent)]">
                  进入{c.gap.nextEra}还缺：
                </p>
                {c.gap.missing.length === 0
                  ? <p>条件已满足，等待年度时代判定。</p>
                  : (
                    <ul className="list-disc pl-4">
                      {c.gap.missing.map((m) => <li key={m}>{m}</li>)}
                    </ul>
                  )}
              </div>
            ) : (
              <p className="mt-2 text-xs text-[var(--accent)]">
                已进入大航海时代，重点是维持综合分与制度稳定，避免时代倒退。
              </p>
            )}
            {c.gap.stagnation.length > 0 && (
              <div className="mt-1.5 text-xs leading-relaxed text-[#ffb09a]">
                <p className="font-bold">停滞信号：</p>
                <ul className="list-disc pl-4">
                  {c.gap.stagnation.map((m) => <li key={m}>{m}</li>)}
                </ul>
              </div>
            )}
          </Card>
        ))}
      </Section>

      <Section title="资源生产、消费与短缺">
        {d.resources.map((res) => (
          <Card key={res.kind}>
            <p className="text-sm">
              <b>{res.label}</b>
              <span className="ml-2 text-xs text-[var(--dim)]">
                库存 {fmt(res.inventory)}（仓库 {fmt(res.inStores)} · 私产 {fmt(res.inStash)}
                · 国库储备 {fmt(res.inReserves)} · 在途货物 {fmt(res.inCargo)}）
              </span>
            </p>
            <p className="mt-1 text-xs text-[var(--dim)]">
              累计生产 {fmt(res.produced)} · 消费 {fmt(res.consumed)}
              · 腐损 {fmt(res.spoiled)}
              {res.avgPrice != null ? ` · 平均价格 ${res.avgPrice}` : ""}
            </p>
            <p className="mt-1 text-xs">
              {res.shortageTribes > 0
                ? <span className="text-[#ffb09a]">{res.shortageTribes} 个部落{res.label}储备偏低。</span>
                : <span className="text-[var(--teal)]">各部落{res.label}储备充足。</span>}
              <span className="text-[var(--dim)]">
                {" "}自然节点储量 {fmt(res.nodeStock)}/{fmt(res.nodeCapacity)}
                （已知 {res.knownNodes}/{res.totalNodes} 处）
              </span>
            </p>
          </Card>
        ))}
      </Section>

      <Section title="国家兴衰与大事">
        <Card>
          {d.nationTimeline.length === 0
            ? <p className="text-sm text-[var(--dim)]">尚未有国家诞生。</p>
            : (
              <ul className="space-y-1 text-sm">
                {d.nationTimeline.map((n) => (
                  <li key={n.id} className="flex flex-wrap gap-x-2">
                    <b>{n.isEmpire ? "🏛 " : ""}{n.name}</b>
                    <span className="text-xs text-[var(--dim)]">
                      {n.foundedYear}年建国
                      {n.alive ? ` · 现存 ${fmt(n.pop)}人 · 国力 ${fmt(n.power)} · 国库 ${fmt(n.treasury)}`
                        : ` · ${n.diedYear ?? "?"}年灭亡`}
                      {n.lifecycle ? ` · ${n.lifecycle}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
        </Card>
        <Card>
          <p className="text-sm font-bold">重大事件（近期）</p>
          {d.majorEvents.length === 0
            ? <p className="mt-1 text-sm text-[var(--dim)]">暂无重大事件记录。</p>
            : (
              <ul className="mt-1 space-y-1 text-sm">
                {d.majorEvents.map((e) => (
                  <li key={e.id}>
                    <span className="text-xs text-[var(--dim)]">
                      {e.year}年{SEASONS[e.season] ?? ""} · {e.kind}
                    </span>{" "}
                    {e.title}
                  </li>
                ))}
              </ul>
            )}
        </Card>
      </Section>

      <Section title="存档健康、任务与档案">
        <Card>
          <p className="text-sm">
            守恒审计：{d.audit.ok
              ? <b className="text-[var(--teal)]">通过</b>
              : <b className="text-red-300">发现问题</b>}
            <span className="ml-2 text-xs text-[var(--dim)]">
              居民人口 {fmt(d.audit.residentPop)} · 文明合计 {fmt(d.audit.civPop)}
              · 差 {d.audit.popDiff}
            </span>
          </p>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed">
            {d.audit.issues.map((i) => (
              <li key={i.label}>
                <span className={i.level === "ok" ? "text-[var(--teal)]"
                  : i.level === "warn" ? "text-[var(--accent)]" : "text-red-300"}>
                  {i.level === "ok" ? "✓" : i.level === "warn" ? "⚠" : "✗"} {i.label}
                </span>
                <span className="text-[var(--dim)]">：{i.detail}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
            实体上限：{d.audit.caps.map((c) => `${c.label} ${c.count}/${c.cap}`).join(" · ")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" aria-label="校验存档完整性"
              disabled={verifyMut.isPending}
              onClick={() => verifyMut.mutate()}
              className="rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40">
              {verifyMut.isPending ? "校验中…" : "校验存档"}
            </button>
            <button type="button" aria-label="立即创建自动备份"
              disabled={backupMut.isPending}
              onClick={() => backupMut.mutate()}
              className="rounded-full border border-[var(--border)] px-4 text-sm disabled:opacity-40">
              {backupMut.isPending ? "备份中…" : "立即备份"}
            </button>
          </div>
          {verify && (
            <p className="mt-2 text-xs text-[var(--dim)]">
              最近校验：{verify.parseOk ? "解析正常" : "解析失败"} ·
              校验和 {verify.checksumOk == null ? "旧档待生成"
                : verify.checksumOk ? "正常" : "不一致"} ·
              快照 手动 {verify.snapshots.manual} / 自动 {verify.snapshots.auto}
            </p>
          )}
          <p className="mt-1 text-xs text-[var(--dim)]">
            快照：手动 {d.snapshots.manual} 份 · 自动备份 {d.snapshots.auto} 份
            {d.snapshots.latestAutoYear != null
              ? `（最新 ${d.snapshots.latestAutoYear}年，每50年自动滚动备份）` : ""}
          </p>
        </Card>
        <Card>
          <p className="text-sm font-bold">推进任务记录（统一账本）</p>
          {d.tasks.length === 0
            ? <p className="mt-1 text-sm text-[var(--dim)]">尚无任务记录，下一次推进后会出现在这里。</p>
            : (
              <ul className="mt-1 space-y-1 text-xs text-[var(--dim)]">
                {d.tasks.map((t) => (
                  <li key={t.id}>
                    {t.kind === "manual" ? "手动推进"
                      : t.kind === "catchup" ? "离线补算" : "后台演化"}
                    {" "}{t.doneSeasons}/{t.totalSeasons} 季 · {
                      t.status === "running" ? "运行中"
                      : t.status === "paused" ? "已暂停"
                      : t.status === "done" ? "已完成" : "已取消"}
                    {t.startedYear != null ? ` · 起于${t.startedYear}年` : ""}
                    {" "}· {new Date(t.updatedAt).toLocaleString("zh-CN")}
                  </li>
                ))}
              </ul>
            )}
        </Card>
        <Card>
          <p className="text-sm">
            永久历史档案 <b>{fmt(d.archive.total)}</b> 条
            <span className="ml-2 text-xs text-[var(--dim)]">当前分支 {d.archive.branchId}</span>
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            {d.archive.kinds.map((k) => `${k.kind} ${fmt(k.count)}`).join(" · ")}
          </p>
        </Card>
      </Section>
    </div>
  );
}
