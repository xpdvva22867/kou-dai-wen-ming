import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
import {
  ACTION_LABELS, ADV_TECH_DEFS, BOND_LABELS, BUILDING_LABELS, CITY_TIER_LABELS,
  CODE_BIOME,
  ERAS, ERA_SCORE, GOV_LABELS, JOB_LABELS, NODE_LABELS, PERS_LABELS,
  POLITY_LABELS, RESOURCE_LABELS,
  SKILL_LABELS, TECH_DEFS, W, relationOf, stageOf, techName,
  type ActionKind, type Civ, type PersKey, type Resident, type ResourceKind, type Tribe,
  type WorldState,
} from "../../server/src/sim";
import { SocietyPanel, wealthOf } from "./SocietyPanel";
import { EncyclopediaPanel } from "./EncyclopediaPanel";
import { StatePanel } from "./StatePanel";
import { ObservePanel } from "./ObservePanel";
import { EmpirePanel } from "./EmpirePanel";
import { ObservatoryPanel } from "./ObservatoryPanel";
import { PlanetMap, type FocusTarget } from "./PlanetMap";

type StateData = ApiResponse<typeof api, "getState">;
type GodKind = "bless" | "plague" | "meteor" | "quake" | "grantTech" | "grantWealth"
  | "addPop" | "miracle" | "peace" | "war" | "createCiv" | "creature" | "ruin" | "terraform";
type Tab = "map" | "tribes" | "people" | "society" | "observe" | "states" | "empire" | "civs" | "history" | "god" | "world" | "observatory";

const SEASONS = ["春", "夏", "秋", "冬"];
const BIOME_CN: Record<string, string> = {
  deep: "深海", sea: "浅海", beach: "海岸", grass: "草原", forest: "森林",
  desert: "沙漠", hill: "丘陵", mountain: "山脉", snow: "雪原", swamp: "湿地",
};

const fmt = (n: number) => Math.round(n).toLocaleString("zh-CN");
const score = (c: Civ) => c.pop + c.tech * 220 + c.wealth * 0.6 + c.culture * 90;
const fmtSeasons = (seasons: number) => seasons < 4
  ? `${seasons}季`
  : `${Number.isInteger(seasons / 4) ? seasons / 4 : (seasons / 4).toFixed(1)}年`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Never surface the platform's English busy/timeout text: the page speaks
 *  Chinese, and the save is safe either way. */
function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : "";
  if (/busy|try again in a moment/i.test(msg)) {
    return "后台正忙，这次操作没有完成，存档不受影响，请稍后再试。";
  }
  if (/timeout|timed out/i.test(msg)) return "这次操作等待太久，存档不受影响，请稍后再试。";
  if (/network|fetch|connection|offline/i.test(msg)) {
    return "网络连接不稳定，存档不受影响，请稍后再试。";
  }
  if (/[一-鿿]/.test(msg)) return msg;
  return "操作失败，存档不受影响，请重试。";
}
setFailureNoticeText((_error, message) => friendlyError(new Error(message)));

type ActionErrorLike = {
  status?: number; retryAfterMs?: number; retrySafe?: boolean; message?: string;
};

/** Busy/backpressure and transient failures are worth queueing behind:
 *  advance chunks carry an idempotency token and catch-up follows the
 *  shared watermark, so retrying can never simulate time twice. */
function isRetryable(e: unknown): boolean {
  const err = (e ?? {}) as ActionErrorLike;
  const msg = err.message ?? "";
  if (/世界已切换|至少保留|不存在|已停止/.test(msg)) return false;
  if (err.retrySafe === true) return true;
  if (err.status === 429 || (err.status != null && err.status >= 500)) return true;
  return /busy|timeout|timed out|network|fetch|temporarily|try again/i.test(msg);
}

async function callWithRetry<T>(
  fn: () => Promise<T>,
  onRetrying?: (retrying: boolean) => void,
): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const result = await fn();
      onRetrying?.(false);
      return result;
    } catch (e) {
      lastError = e;
      if (!isRetryable(e) || attempt === 7) break;
      onRetrying?.(true);
      const hinted = (e as ActionErrorLike).retryAfterMs;
      const backoff = Math.min(8000, 800 * 2 ** attempt);
      await sleep(Math.max(hinted ?? 0, backoff) + Math.random() * 300);
    }
  }
  onRetrying?.(false);
  throw lastError;
}

export function App() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["state"], queryFn: () => api.getState({}),
    staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const state: WorldState | null = useMemo(() => {
    if (!query.data) return null;
    try { return JSON.parse(query.data.world.state) as WorldState; } catch { return null; }
  }, [query.data]);
  const [tab, setTab] = useState<Tab>("map");
  const [notice, setNotice] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1); // seasons per step: 1 / 4 / 20 / 80
  const [selectedCivId, setSelectedCivId] = useState<number | null>(null);
  const [selectedResidentId, setSelectedResidentId] = useState<number | null>(null);
  const [selectedTribeId, setSelectedTribeId] = useState<number | null>(null);
  const [selectedStateId, setSelectedStateId] = useState<number | null>(null);
  const [tile, setTile] = useState<{ x: number; y: number } | null>(null);
  const [focus, setFocus] = useState<FocusTarget | null>(null);
  const locate = (x: number, y: number) => {
    setFocus({ x, y, nonce: Date.now() });
    setTile({ x, y });
    setTab("map");
  };
  const [briefingDismissed, setBriefingDismissed] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [sheetY, setSheetY] = useState(0);
  const [sheetDragging, setSheetDragging] = useState(false);
  const sheetStart = useRef<number | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [tab]);

  // The mutation response already carries the fresh world; recording a
  // local invalidation (without refetching) stops the SDK bridge from
  // refetching the whole multi-MB state again a second later. Other open
  // clients still receive the server invalidation and refresh.
  const suppressRefetch = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["state"], refetchType: "none" });
  }, [qc]);
  const onData = useCallback((d: StateData) => {
    qc.setQueryData(["state"], d);
    suppressRefetch();
    if (d.notice) setNotice(d.notice);
  }, [qc, suppressRefetch]);
  useEffect(() => { if (query.data) suppressRefetch(); }, [query.data, suppressRefetch]);
  const onError = (e: unknown) => setNotice(friendlyError(e));

  const [progress, setProgress] = useState<
    { jobId: string; done: number; total: number; year: number; retrying: boolean } | null>(null);
  const [catchingUp, setCatchingUp] = useState<
    { remaining: number; retrying: boolean } | null>(null);
  // Which persisted advance job this page is currently driving, when a
  // loop last gave up (so auto-resume does not hammer a busy backend),
  // and which finished job already showed its completion notice.
  const jobLoopRef = useRef<string | null>(null);
  const jobFailedRef = useRef<{ jobId: string; at: number } | null>(null);
  const jobAckedRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  const [resumeTick, setResumeTick] = useState(0);

  const refreshState = useCallback(async (): Promise<boolean> => {
    const data = await callWithRetry(() => api.getState({})).catch(() => null);
    if (!data) return false;
    onData(data);
    return true;
  }, [onData]);

  /** Drive a persisted advance job in bounded, idempotent chunks
   *  (~1.5s each, size adapts to how heavy this world is). The job's
   *  total/done seasons live in the save, so if the page refreshes,
   *  remounts or the creator leaves and returns, the resume effect
   *  below picks the same job up and runs it to the full total; the
   *  background evolution job also chunks it meanwhile. Busy chunks
   *  queue and retry with the same token — never lost, never doubled,
   *  never past the target. */
  const runJobLoop = useCallback(async (v: { jobId: string; done: number; total: number; year: number }) => {
    if (jobLoopRef.current === v.jobId) return;
    jobLoopRef.current = v.jobId;
    let done = v.done;
    let total = v.total;
    let year = v.year;
    let chunk = Math.min(4, Math.max(1, total - done));
    setProgress({ jobId: v.jobId, done, total, year, retrying: false });
    try {
      for (;;) {
        const n = Math.min(chunk, Math.max(1, total - done));
        const started = Date.now();
        const res = await callWithRetry(
          () => api.advanceJobChunk({
            jobId: v.jobId, seasons: n, token: `${v.jobId}-${done}`,
          }),
          (retrying) => setProgress({ jobId: v.jobId, done, total, year, retrying }),
        );
        const job = res.job;
        if (!job || job.id !== v.jobId) break; // world switched / job replaced
        done = job.doneSeasons;
        total = job.totalSeasons;
        year = job.year;
        setProgress({ jobId: v.jobId, done, total, year, retrying: false });
        if (job.status === "done") {
          jobAckedRef.current = v.jobId;
          if (total >= 40) {
            setNotice(`推进完成：已推进 ${fmtSeasons(total)}，当前 ${year} 年。`);
          }
          await api.ackAdvance({ jobId: v.jobId }).catch(() => null);
          break;
        }
        if (job.status === "paused") {
          setNotice(`推进已暂停：已推进 ${fmtSeasons(done)}/${fmtSeasons(total)} 并已保存，点「继续推进」恢复。`);
          break;
        }
        if (job.status === "cancelled") {
          jobAckedRef.current = v.jobId;
          setNotice(`已取消推进：已推进 ${fmtSeasons(done)}/${fmtSeasons(total)}，剩余部分放弃。`);
          await api.ackAdvance({ jobId: v.jobId }).catch(() => null);
          break;
        }
        const duration = Math.max(1, Date.now() - started);
        const ideal = Math.round((Math.max(1, res.appliedSeasons) * 1500) / duration);
        chunk = Math.max(1, Math.min(20, n * 2, Math.max(1, ideal)));
      }
    } catch (e) {
      // The job itself is persisted; only this page's loop gave up.
      // Auto-resume waits a bit, and the 继续推进 button stays available.
      jobFailedRef.current = { jobId: v.jobId, at: Date.now() };
      setPlaying(false);
      setNotice(`推进暂时中断（已推进 ${fmtSeasons(done)}/${fmtSeasons(total)} 并已保存），稍后会自动继续，或点「继续推进」。${friendlyError(e)}`);
    } finally {
      jobLoopRef.current = null;
      setProgress(null);
      suppressRefetch();
      if (!(await refreshState())) {
        void qc.invalidateQueries({ queryKey: ["state"] });
      }
    }
  }, [qc, refreshState, suppressRefetch]);
  const advanceMut = useMutation({ mutationFn: runJobLoop, onError });

  /** Persist the job first, then drive it. Clicking during offline
   *  catch-up still persists immediately (queued behind catch-up in
   *  the save, not in page memory), and the resume effect starts the
   *  loop once catch-up finishes. */
  const startAdvance = useCallback(async (seasons: number) => {
    if (!query.data || startingRef.current) return;
    startingRef.current = true;
    try {
      const { job } = await callWithRetry(() => api.startAdvance({
        worldId: query.data.world.id, seasons,
      }));
      setNotice(null);
      if (jobLoopRef.current === job.id) {
        // Already driving this job; appended seasons show up in the
        // next chunk response.
        setProgress((p) => p && p.jobId === job.id
          ? { ...p, total: job.totalSeasons } : p);
        return;
      }
      setProgress({
        jobId: job.id, done: job.doneSeasons, total: job.totalSeasons,
        year: job.year, retrying: false,
      });
      if (!catchingUp) {
        advanceMut.mutate({
          jobId: job.id, done: job.doneSeasons,
          total: job.totalSeasons, year: job.year,
        });
      }
    } catch (e) {
      setNotice(friendlyError(e));
    } finally {
      startingRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, catchingUp]);

  const cancelAdvance = useCallback(async (jobId: string) => {
    try {
      await callWithRetry(() => api.cancelAdvance({ jobId }));
      if (jobLoopRef.current !== jobId) {
        // No loop running in this page to report it; do it here.
        jobAckedRef.current = jobId;
        setProgress(null);
        setNotice("已取消推进，已推进的部分已保存。");
        await api.ackAdvance({ jobId }).catch(() => null);
        await refreshState();
      }
      // Otherwise the loop sees status=cancelled on its next chunk.
    } catch (e) {
      setNotice(friendlyError(e));
    }
  }, [refreshState]);

  const pauseAdvance = useCallback(async (jobId: string) => {
    try {
      await callWithRetry(() => api.pauseAdvance({ jobId }));
      // the running loop sees status=paused on its next chunk and stops
      if (jobLoopRef.current !== jobId) {
        setProgress(null);
        setNotice("推进已暂停，进度已保存。");
        await refreshState();
      }
    } catch (e) {
      setNotice(friendlyError(e));
    }
  }, [refreshState]);

  const resumeAdvance = useCallback(async (jobId: string) => {
    try {
      const { job } = await callWithRetry(() => api.resumeAdvance({ jobId }));
      if (job?.status === "running") {
        jobFailedRef.current = null;
        advanceMut.mutate({
          jobId: job.id, done: job.doneSeasons,
          total: job.totalSeasons, year: job.year,
        });
      }
    } catch (e) {
      setNotice(friendlyError(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resume a persisted job after refresh / remount / reopening, and
  // surface completion if the background job finished it while away.
  const savedJob = state?.advanceJob ?? null;
  useEffect(() => {
    if (!savedJob || catchingUp || advanceMut.isPending) return;
    if (savedJob.status === "running") {
      if (jobLoopRef.current === savedJob.id) return;
      const failed = jobFailedRef.current;
      if (failed?.jobId === savedJob.id && Date.now() - failed.at < 30000) {
        // Re-check when the cooldown expires so the job really does
        // resume on its own, as the notice promises.
        const id = setTimeout(
          () => setResumeTick((t) => t + 1),
          30000 - (Date.now() - failed.at) + 500,
        );
        return () => clearTimeout(id);
      }
      advanceMut.mutate({
        jobId: savedJob.id, done: savedJob.doneSeasons,
        total: savedJob.totalSeasons, year: state?.year ?? savedJob.startedYear,
      });
    } else if (savedJob.status !== "paused" && jobAckedRef.current !== savedJob.id) {
      jobAckedRef.current = savedJob.id;
      if (savedJob.status === "done" && savedJob.totalSeasons >= 40) {
        setNotice(`推进完成：已推进 ${fmtSeasons(savedJob.totalSeasons)}，当前 ${state?.year} 年。`);
      }
      void api.ackAdvance({ jobId: savedJob.id })
        .then(() => refreshState())
        .catch(() => null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedJob?.id, savedJob?.status, catchingUp, advanceMut.isPending, resumeTick]);

  // Offline catch-up continues in chunks after the first one getState ran:
  // a long absence no longer simulates up to 60 years in a single request.
  const catchUpRunning = useRef(false);
  const catchUpAttempted = useRef<string | null>(null);
  useEffect(() => {
    if (!query.data || !state?.offlineEnabled || catchUpRunning.current
      || advanceMut.isPending
      || state?.advanceJob?.status === "running") return;
    const remaining = Math.min(240,
      Math.floor((Date.now() - state.lastAdvancedAt) / 150000));
    if (remaining <= 0) return;
    const key = `${query.data.world.id}:${state.lastAdvancedAt}`;
    if (catchUpAttempted.current === key) return;
    catchUpAttempted.current = key;
    catchUpRunning.current = true;
    setCatchingUp({ remaining, retrying: false });
    void (async () => {
      let left = remaining;
      try {
        for (let guard = 0; left > 0 && guard < 20; guard++) {
          const res = await callWithRetry(
            () => api.catchUpChunk({ final: false }),
            (retrying) => setCatchingUp({ remaining: left, retrying }),
          );
          left = res.remainingSeasons;
          setCatchingUp({ remaining: left, retrying: false });
          if (res.advancedSeasons === 0) break;
        }
        suppressRefetch();
        await refreshState();
      } catch {
        setNotice("离线补算暂时繁忙，已补算的部分已保存，稍后重新打开会继续补算。");
      } finally {
        catchUpRunning.current = false;
        setCatchingUp(null);
      }
    })();
  }, [query.data, state?.offlineEnabled, state?.lastAdvancedAt,
    state?.advanceJob?.status, advanceMut.isPending, refreshState, suppressRefetch]);
  const godMut = useMutation({
    mutationFn: (v: { kind: GodKind; civId: number | null; x: number | null; y: number | null }) => api.god(v),
    onSuccess: onData, onError,
  });
  const newWorldMut = useMutation({
    mutationFn: (v: { name: string; seed: string; population: number; civCount: number }) => api.newWorld(v),
    onSuccess: (d) => {
      onData(d); setTab("map"); setSelectedCivId(null); setTile(null);
      setProgress(null); setPlaying(false);
    },
    onError,
  });
  const switchMut = useMutation({
    mutationFn: (worldId: number) => api.switchWorld({ worldId }),
    onSuccess: (d) => { onData(d); setProgress(null); setPlaying(false); },
    onError,
  });
  const deleteWorldMut = useMutation({ mutationFn: (worldId: number) => api.deleteWorld({ worldId }), onSuccess: onData, onError });
  const snapMut = useMutation({ mutationFn: (name: string) => api.saveSnapshot({ name }), onSuccess: onData, onError });
  const restoreMut = useMutation({ mutationFn: (snapshotId: number) => api.restoreSnapshot({ snapshotId }), onSuccess: onData, onError });
  const deleteSnapMut = useMutation({ mutationFn: (snapshotId: number) => api.deleteSnapshot({ snapshotId }), onSuccess: onData, onError });
  const offlineMut = useMutation({ mutationFn: (enabled: boolean) => api.setOffline({ enabled }), onSuccess: onData, onError });

  const busy = advanceMut.isPending || godMut.isPending || catchingUp != null
    || progress != null;
  // Advance clicks during catch-up persist as a queued job (see
  // startAdvance), so those buttons stay enabled then; while a job is
  // already running they wait (cancel is offered instead), and god
  // interventions still wait for the world lock to free up.
  const advanceDisabled = godMut.isPending || (progress != null && !catchingUp);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      if (!advanceMut.isPending && !catchUpRunning.current && !progress
        && savedJob?.status !== "running" && query.data) {
        void startAdvance(speed);
      }
    }, 1500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, advanceMut.isPending, progress, savedJob?.status, query.data?.world.id]);

  if (query.isPending || !state || !query.data) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg)] text-[var(--text)]">
        <div className="animate-floaty text-5xl" aria-hidden>✦</div>
        <p className="font-display text-lg">造物主正在点亮起源星…</p>
        {query.error && <p className="text-sm text-red-300">加载失败：{friendlyError(query.error)}</p>}
      </div>
    );
  }

  const alive = state.civs.filter((c) => c.alive);
  const totalPop = alive.reduce((a, c) => a + c.pop, 0);
  const maxEra = alive.length ? Math.max(...alive.map((c) => c.eraIdx ?? 0)) : 0;
  const nationCount = (state.states ?? []).filter((n) => n.alive).length;
  const selectedCiv = state.civs.find((c) => c.id === selectedCivId) ?? alive[0] ?? null;
  const tileBiome = tile ? CODE_BIOME[state.biomes[tile.y * W + tile.x] ?? "D"] : null;
  const tileResource = tile ? state.resources.find((r) => r.x === tile.x && r.y === tile.y) : undefined;
  const tileCity = tile ? state.civs.flatMap((c) => c.cities.map((city) => ({ city, civ: c })))
    .find(({ city }) => Math.abs(city.x - tile.x) <= 1 && Math.abs(city.y - tile.y) <= 1) : undefined;
  const residents = state.residents ?? [];
  const tribes = (state.tribes ?? []).filter((t) => t.alive);
  const selectedResident = residents.find((p) => p.id === selectedResidentId)
    ?? (state.deadResidents ?? []).find((p) => p.id === selectedResidentId) ?? null;
  const selectedTribe = tribes.find((t) => t.id === selectedTribeId) ?? null;
  const tribePop = (t: Tribe) => residents.filter((p) => p.tribeId === t.id).reduce((a, p) => a + p.n, 0);
  const tileNodes = tile ? (state.nodes ?? []).filter((n) => n.known &&
    Math.abs(n.x - tile.x) <= 2 && Math.abs(n.y - tile.y) <= 2) : [];
  const tileOwnerTribe = tile ? (() => {
    const ownerId = (state.territoryMap ?? [])[tile.y * W + tile.x] ?? 0;
    return tribes.find((t) => t.id === ownerId) ?? null;
  })() : null;
  const tileNation = tileOwnerTribe?.stateId != null
    ? (state.states ?? []).find((n) => n.id === tileOwnerTribe.stateId && n.alive) ?? null
    : null;

  const god = (kind: GodKind, useTile = false) => godMut.mutate({
    kind,
    civId: selectedCiv?.id ?? null,
    x: useTile && tile ? tile.x : null,
    y: useTile && tile ? tile.y : null,
  });

  return (
    <div className="flex h-dvh-safe flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {/* header */}
      <header className="z-20 border-b border-[var(--border)] bg-[#12163a]/95 px-3 pb-2 pt-1 backdrop-blur">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="order-1 min-w-0">
            <span className="font-display text-lg font-black tracking-wide text-[var(--accent)]">{state.name}</span>
            <span className="ml-2 text-xs text-[var(--dim)]">
              {state.year} 年 · {SEASONS[state.season]}季 · {ERAS[maxEra]}
            </span>
          </div>
          {/* primary stats: always visible; on phones they share a row with step controls */}
          <div className="order-3 flex w-full items-center gap-x-3 text-xs text-[var(--dim)] md:order-2 md:w-auto">
            <span className="shrink-0">人口 <b className="text-[var(--text)]">{fmt(totalPop)}</b></span>
            <span className="min-w-0 truncate">{state.offlineEnabled
              ? <>自动演化 <b className="text-[var(--teal)]">进行中</b>
                  <span className="hidden md:inline">{state.lastAutoAt
                    ? ` · 上次${new Date(state.lastAutoAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}推进${state.lastAutoSeasons < 4 ? `${state.lastAutoSeasons}季` : `${(state.lastAutoSeasons / 4).toFixed(state.lastAutoSeasons % 4 ? 1 : 0)}年`}`
                    : " · 每10分钟约1年"}</span></>
              : <>自动演化 <b className="text-red-300">已暂停</b></>}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5 md:hidden">
              <button type="button" aria-label="切换时间流速（每步推进的季节数）"
                onClick={() => setSpeed(speed === 1 ? 4 : speed === 4 ? 20 : speed === 20 ? 80 : 1)}
                className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
                {speed === 1 ? "1季/步" : speed === 4 ? "1年/步" : speed === 20 ? "5年/步" : "20年/步"}
              </button>
              <button type="button" aria-label="推进一个季节" disabled={advanceDisabled}
                onClick={() => startAdvance(1)}
                className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)] disabled:opacity-40">+1季</button>
              <button type="button" aria-label="推进十年" disabled={advanceDisabled}
                onClick={() => startAdvance(40)}
                className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)] disabled:opacity-40">+10年</button>
            </span>
          </div>
          {/* secondary stats: expanded on phones, always shown on wider screens */}
          <div className={`order-4 w-full flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[var(--dim)] md:order-2 md:flex md:w-auto ${headerOpen ? "flex" : "hidden"}`}>
            <span>文明 <b className="text-[var(--text)]">{alive.length}</b></span>
            <span>部落 <b className="text-[var(--text)]">{(state.tribes ?? []).filter((t) => t.alive).length}</b></span>
            <span>国家 <b className="text-[var(--accent)]">{nationCount}</b></span>
            <span>原始科技 <b className="text-[var(--teal)]">
              {Math.max(0, ...(state.tribes ?? []).filter((t) => t.alive).map((t) =>
                TECH_DEFS.filter((d) => (t.techs[d.id]?.m ?? 0) >= 22).length))}/12</b></span>
            <span>宗教 <b className="text-[var(--text)]">{(state.religions ?? []).filter((x) => x.alive).length}</b></span>
            <span>奇观 <b className="text-[var(--accent)]">{(state.wonders ?? []).filter((w) => w.phase === "done").length}</b></span>
            <span>造物主传说 <b className="text-[var(--accent)]">{Math.round(state.creatorMyth)}%</b></span>
            <span>气候 <b className="text-[var(--text)]">
              {state.climate > 0.25 ? "温暖期" : state.climate < -0.25 ? "寒冷期" : "温和"}</b></span>
            <span>种子 {state.seed}</span>
            <button type="button" aria-label="推进一百年" disabled={advanceDisabled}
              onClick={() => startAdvance(400)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)] disabled:opacity-40 md:hidden">+100年</button>
          </div>
          <div className="order-2 ml-auto flex items-center gap-1.5 md:order-3">
            <button type="button" aria-label={playing ? "暂停时间" : "播放时间"}
              onClick={() => setPlaying(!playing)}
              className="rounded-full bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)]">
              {playing ? "⏸ 暂停" : "▶ 演化"}
            </button>
            <button type="button" aria-label="切换时间流速（每步推进的季节数）"
              onClick={() => setSpeed(speed === 1 ? 4 : speed === 4 ? 20 : speed === 20 ? 80 : 1)}
              className="hidden rounded-full border border-[var(--border)] px-2.5 text-sm md:inline-block">
              {speed === 1 ? "1季/步" : speed === 4 ? "1年/步" : speed === 20 ? "5年/步" : "20年/步"}
            </button>
            <button type="button" aria-label="推进一个季节" disabled={advanceDisabled}
              onClick={() => startAdvance(1)}
              className="hidden rounded-full border border-[var(--border)] px-2.5 text-sm disabled:opacity-40 md:inline-block">+1季</button>
            <button type="button" aria-label="推进十年" disabled={advanceDisabled}
              onClick={() => startAdvance(40)}
              className="hidden rounded-full border border-[var(--border)] px-2.5 text-sm disabled:opacity-40 md:inline-block">+10年</button>
            <button type="button" aria-label="推进一百年" disabled={advanceDisabled}
              onClick={() => startAdvance(400)}
              className="hidden rounded-full border border-[var(--border)] px-2.5 text-sm disabled:opacity-40 md:inline-block">+100年</button>
            <button type="button" aria-label={headerOpen ? "收起世界指标" : "展开世界指标"}
              aria-expanded={headerOpen} onClick={() => setHeaderOpen(!headerOpen)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm md:hidden">
              {headerOpen ? "收起 ⌃" : "指标 ⌄"}
            </button>
          </div>
        </div>
        {catchingUp ? (
          <p className="mt-1 text-xs text-[var(--teal)]" role="status">
            正在补算离线演化，还剩约{fmtSeasons(catchingUp.remaining)}…
            {catchingUp.retrying ? "后台正忙，正在排队重试" : ""}
            {progress ? `已排队：补算后推进${fmtSeasons(progress.total - progress.done)}（已保存，刷新也不会丢）` : ""}
          </p>
        ) : progress ? (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--teal)]" role="status">
            <span>
              世界演化中…已推进 {fmtSeasons(progress.done)}/{fmtSeasons(progress.total)}
              （当前 {progress.year} 年，刷新或退出后会自动继续到满额）
              {progress.retrying ? "，后台正忙，正在排队重试（不会重复推进）" : ""}
            </span>
            <button type="button" aria-label="暂停本次推进"
              onClick={() => void pauseAdvance(progress.jobId)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              暂停推进
            </button>
            <button type="button" aria-label="取消本次推进"
              onClick={() => void cancelAdvance(progress.jobId)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              取消推进
            </button>
          </p>
        ) : savedJob?.status === "paused" && !busy ? (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--teal)]" role="status">
            <span>
              推进任务已暂停：已推进 {fmtSeasons(savedJob.doneSeasons)}/{fmtSeasons(savedJob.totalSeasons)}，
              还剩 {fmtSeasons(savedJob.totalSeasons - savedJob.doneSeasons)}，进度已保存。
            </span>
            <button type="button" aria-label={`继续推进剩余${fmtSeasons(savedJob.totalSeasons - savedJob.doneSeasons)}`}
              onClick={() => void resumeAdvance(savedJob.id)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              继续推进
            </button>
            <button type="button" aria-label="取消本次推进"
              onClick={() => void cancelAdvance(savedJob.id)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              取消推进
            </button>
          </p>
        ) : savedJob?.status === "running" && !busy ? (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--teal)]" role="status">
            <span>
              推进任务进行中：已推进 {fmtSeasons(savedJob.doneSeasons)}/{fmtSeasons(savedJob.totalSeasons)}，
              还剩 {fmtSeasons(savedJob.totalSeasons - savedJob.doneSeasons)}，会自动继续。
            </span>
            <button type="button" aria-label={`继续推进剩余${fmtSeasons(savedJob.totalSeasons - savedJob.doneSeasons)}`}
              onClick={() => {
                jobFailedRef.current = null;
                advanceMut.mutate({
                  jobId: savedJob.id, done: savedJob.doneSeasons,
                  total: savedJob.totalSeasons, year: state.year,
                });
              }}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              继续推进
            </button>
            <button type="button" aria-label="取消本次推进"
              onClick={() => void cancelAdvance(savedJob.id)}
              className="rounded-full border border-[var(--border)] px-2.5 text-sm text-[var(--text)]">
              取消推进
            </button>
          </p>
        ) : busy ? (
          <p className="mt-1 text-xs text-[var(--teal)]" role="status">世界演化中…</p>
        ) : null}
      </header>

      {state.briefing && !briefingDismissed && (
        <div className="z-20 mx-3 mt-2 rounded-2xl border border-[var(--accent)]/50 bg-[#262052]/90 p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <p className={`whitespace-pre-line leading-relaxed md:line-clamp-none ${briefingOpen ? "" : "line-clamp-2"}`}>{state.briefing}</p>
            <span className="flex shrink-0 flex-col gap-1.5 md:flex-row">
              <button type="button" aria-label={briefingOpen ? "收起简报" : "展开简报"}
                aria-expanded={briefingOpen} onClick={() => setBriefingOpen(!briefingOpen)}
                className="rounded-full border border-[var(--border)] px-2 text-xs md:hidden">
                {briefingOpen ? "收起" : "展开"}</button>
              <button type="button" aria-label="关闭简报" onClick={() => setBriefingDismissed(true)}
                className="rounded-full border border-[var(--border)] px-2 text-xs">知道了</button>
            </span>
          </div>
        </div>
      )}
      {notice && (
        <div className="z-20 mx-3 mt-2 flex items-start justify-between gap-2 rounded-2xl bg-[var(--surface2)] p-3 text-sm" role="status">
          <p className="whitespace-pre-line">{notice}</p>
          <button type="button" aria-label="关闭通知" onClick={() => setNotice(null)}
            className="shrink-0 rounded-full border border-[var(--border)] px-2 text-xs">关闭</button>
        </div>
      )}

      {/* main */}
      <main className="relative flex min-h-0 flex-1">
        <section className="relative min-w-0 flex-1" aria-label="世界地图">
          <PlanetMap state={state} selectedCivId={selectedCiv?.id ?? null} tile={tile} focus={focus}
            selectedResidentId={selectedResidentId} selectedTribeId={selectedTribeId}
            onSelectResident={(id) => {
              setSelectedResidentId(id); setTile(null);
              const person = residents.find((p) => p.id === id);
              if (person) { setSelectedCivId(person.civId); setSelectedTribeId(person.tribeId); }
            }}
            onSelectTribe={(id) => {
              setSelectedTribeId(id); setSelectedResidentId(null); setTile(null);
              const tribe = tribes.find((t) => t.id === id);
              if (tribe) setSelectedCivId(tribe.civId);
            }}
            onSelect={(x, y) => {
              setSelectedResidentId(null); setSelectedTribeId(null);
              setTile({ x, y });
              const distTo = (c: { x: number; y: number }) => {
                const dx0 = Math.abs(c.x - x);
                return Math.hypot(Math.min(dx0, 76 - dx0), c.y - y);
              };
              const near = [...alive].sort((a, b) => distTo(a) - distTo(b))[0];
              if (near && distTo(near) < near.territory + 2) setSelectedCivId(near.id);
            }} />
          <div className="pointer-events-none absolute left-3 top-3 hidden rounded-full bg-black/45 px-3 py-1 text-xs text-white/85 lg:block">
            拖动 360° 旋转 · 点击居民 / 部落营地 / 土地查看详情 · 居民会自己劳动、建设与探索
          </div>
          {!tile && selectedResident && (
            <div className="absolute bottom-3 left-3 right-3 rounded-2xl bg-[#12163a]/92 p-3 shadow-xl backdrop-blur sm:right-auto sm:max-w-sm">
              <p className="font-bold">{selectedResident.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  {stageOf(selectedResident.age)} · {Math.floor(selectedResident.age)}岁{(selectedResident.ageQ ?? 0) % 4 ? `${(selectedResident.ageQ ?? 0) % 4}季` : ""} · {selectedResident.sex}
                  {selectedResident.n > 1.01 ? ` · 代表${selectedResident.n.toFixed(0)}人之家户` : ""}
                </span></p>
              <p className="mt-0.5 text-sm text-[var(--dim)]">
                {tribes.find((t) => t.id === selectedResident.tribeId)?.name ?? "流浪者"} ·
                正在{ACTION_LABELS[selectedResident.act.kind]} ·
                健康{selectedResident.health.toFixed(0)} · 饥饿{selectedResident.hunger.toFixed(0)}
              </p>
              <div className="mt-2 flex gap-1.5">
                <button type="button" aria-label={`查看${selectedResident.name}的详细档案`}
                  onClick={() => setTab("people")}
                  className="rounded-full bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]">个人档案</button>
                <button type="button" aria-label="定位该居民"
                  onClick={() => locate(selectedResident.act.x, selectedResident.act.y)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs">定位</button>
                <button type="button" aria-label="取消选择居民" onClick={() => setSelectedResidentId(null)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs">关闭</button>
              </div>
            </div>
          )}
          {!tile && !selectedResident && selectedTribe && (
            <div className="absolute bottom-3 left-3 right-3 rounded-2xl bg-[#12163a]/92 p-3 shadow-xl backdrop-blur sm:right-auto sm:max-w-sm">
              <p className="font-bold">{selectedTribe.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                  {fmt(tribePop(selectedTribe))}人 · {selectedTribe.cityName} ·
                  首领{residents.find((p) => p.id === selectedTribe.leaderId)?.name ?? "待推选"}
                </span></p>
              <p className="mt-0.5 text-sm text-[var(--dim)]">
                领地{selectedTribe.landCells ?? 0}格 · 特产{selectedTribe.specialty ?? "自给自足"} ·
                食物{fmt(selectedTribe.store.food)} · 淡水{fmt(selectedTribe.store.water)} ·
                木材{fmt(selectedTribe.store.wood)} · 茅屋{selectedTribe.buildings.huts} ·
                科技{TECH_DEFS.filter((d) => (selectedTribe.techs[d.id]?.m ?? 0) >= 22).length}/12
              </p>
              <div className="mt-2 flex gap-1.5">
                <button type="button" aria-label={`查看${selectedTribe.name}详情`}
                  onClick={() => setTab("tribes")}
                  className="rounded-full bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]">部落详情</button>
                <button type="button" aria-label="定位该部落" onClick={() => locate(selectedTribe.x, selectedTribe.y)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs">定位</button>
                <button type="button" aria-label="取消选择部落" onClick={() => setSelectedTribeId(null)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs">关闭</button>
              </div>
            </div>
          )}
          {!tile && !selectedResident && !selectedTribe && selectedCiv && (
            <div className="absolute bottom-3 left-3 right-3 flex items-center gap-2 rounded-2xl bg-[#12163a]/88 py-2 pl-3 pr-2 shadow-xl backdrop-blur sm:right-auto">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base text-white"
                style={{ background: selectedCiv.color }}>{selectedCiv.symbol}</span>
              <span className="min-w-0 flex-1 sm:flex-none">
                <span className="block truncate whitespace-nowrap text-sm font-bold">{selectedCiv.name}</span>
                <span className="block whitespace-nowrap text-xs text-[var(--dim)]">
                  {ERAS[selectedCiv.eraIdx ?? 0]} · {fmt(selectedCiv.pop)}人 · {selectedCiv.cities.length}城
                </span>
              </span>
              <button type="button" aria-label={`定位${selectedCiv.name}首都`}
                onClick={() => locate(selectedCiv.x, selectedCiv.y)}
                className="shrink-0 rounded-full border border-[var(--border)] px-2.5 text-xs">定位</button>
              <button type="button" aria-label="查看文明详情" onClick={() => setTab("civs")}
                className="shrink-0 rounded-full border border-[var(--border)] px-2.5 text-xs">详情</button>
              <button type="button" aria-label="对该文明使用神明干预" onClick={() => setTab("god")}
                className="shrink-0 rounded-full bg-[var(--accent)] px-2.5 text-xs font-bold text-[var(--on-accent)]">✦ 干预</button>
            </div>
          )}
          {tile && (
            <div className="absolute bottom-3 left-3 right-3 rounded-2xl bg-[#12163a]/92 p-3 text-sm shadow-xl backdrop-blur sm:right-auto sm:max-w-[86%]">
              <p>
                <b>{tileBiome ? BIOME_CN[tileBiome] : "未知"}</b>
                <span className="text-[var(--dim)]"> · 坐标 ({tile.x}, {tile.y})</span>
                {tileResource && <span className="text-[var(--accent)]"> · {tileResource.kind}</span>}
                {tileCity && <span> · {tileCity.civ.name}的{tileCity.city.name}
                  （{CITY_TIER_LABELS[tileCity.city.tier ?? 0]} · {fmt(tileCity.city.pop)}人）</span>}
              </p>
              {tileOwnerTribe && (
                <p className="mt-1 text-xs text-[var(--dim)]">
                  领地归属：{tileNation
                    ? `${tileNation.flag.symbol} ${tileNation.name}（${POLITY_LABELS[tileNation.polity]}）· ${tileOwnerTribe.name}`
                    : `${tileOwnerTribe.name}（尚未建国）`}
                  {" "}· {tileOwnerTribe.cityName}{CITY_TIER_LABELS[tileOwnerTribe.urban?.tier ?? 0]}
                  · {tileOwnerTribe.urban?.industry}
                </p>
              )}
              {(() => {
                const wonder = (state.wonders ?? []).find((w) =>
                  Math.abs(w.x - tile.x) <= 1 && Math.abs(w.y - tile.y) <= 1);
                const ruin = (state.ruins ?? []).find((x) =>
                  Math.abs(x.x - tile.x) <= 1 && Math.abs(x.y - tile.y) <= 1);
                const province = tileOwnerTribe
                  ? (state.provinces ?? []).find((p) =>
                      p.dissolvedYear == null &&
                      p.tribeIds.includes(tileOwnerTribe.id))
                  : undefined;
                const nearArmies = (state.armies ?? []).filter((a) =>
                  a.size > 0 && Math.abs(a.x - tile.x) <= 1 &&
                  Math.abs(a.y - tile.y) <= 1);
                const nearShips = (state.ships ?? []).filter((sh) =>
                  sh.phase !== "wrecked" &&
                  Math.abs(sh.x - tile.x) <= 1 &&
                  Math.abs(sh.y - tile.y) <= 1);
                const overseasHere = tileOwnerTribe
                  ? (state.overseas ?? []).find((o) =>
                      o.alive && o.tribeId === tileOwnerTribe.id)
                  : undefined;
                const roadHere = (state.roads ?? []).find((rd) =>
                  rd.cell === tile.y * W + tile.x);
                return (<>
                  {province && <p className="mt-1 text-xs text-[var(--dim)]">
                    行政区划：{province.name}（首府{province.capitalName}
                    {province.governorName
                      ? `，长官${province.governorName}` : ""}
                    ，自治{Math.round(province.autonomy)} ·
                    忠诚{Math.round(province.loyalty)} ·
                    治理难度{Math.round(province.governDifficulty)}）
                  </p>}
                  {overseasHere && <p className="mt-1 text-xs text-[#a3e635]">
                    海外聚落：{overseasHere.name}（{overseasHere.foundedYear}年建立，
                    本地认同{Math.round(overseasHere.identity)} ·
                    自治{Math.round(overseasHere.autonomy)}）
                  </p>}
                  {nearArmies.length > 0 && <p className="mt-1 text-xs text-[#ffb09a]">
                    驻军：{nearArmies.map((a) =>
                      `${a.name} ${a.size}人${a.commanderName ? `（${a.commanderName}）` : ""}`).join("、")}
                  </p>}
                  {nearShips.length > 0 && <p className="mt-1 text-xs text-[#bef0e6]">
                    船只：{nearShips.map((sh) =>
                      `${sh.name}（${sh.ownerName}，船员${sh.crewIds.length}人，耐久${Math.round(sh.durability)}）`).join("、")}
                  </p>}
                  {roadHere && <p className="mt-1 text-xs text-[var(--dim)]">
                    道路：{["", "土路", "石路", "驿道"][roadHere.q]}（{roadHere.builtYear}年建成）
                  </p>}
                  {wonder && <p className="mt-1 text-xs text-[var(--accent)]">
                    奇观：{wonder.name}（{wonder.builderName}主持，{wonder.startedYear}年立项
                    {wonder.completedYear ? `，${wonder.completedYear}年建成` : ""}，完好度{Math.round(wonder.condition)}%）
                  </p>}
                  {ruin && <p className="mt-1 text-xs text-[var(--dim)]">
                    遗迹：{ruin.discovered
                      ? `${ruin.name}（源于${ruin.originName ?? "远古文明"}，发掘${Math.round(ruin.excavation ?? 0)}%）`
                      : "未探索的遗迹痕迹"}
                  </p>}
                </>);
              })()}
              {tileNodes.length > 0 && (
                <p className="mt-1 text-xs text-[var(--dim)]">
                  已知资源：{tileNodes.map((n) =>
                    `${NODE_LABELS[n.kind]}（储量${Math.round(n.amount / Math.max(n.capacity, 1) * 100)}%）`).join("、")}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} onClick={() => god("terraform", true)}
                  className="rounded-full bg-[var(--teal)] px-3 text-xs font-bold text-[#04211c] disabled:opacity-40">抬升地形</button>
                <button type="button" disabled={busy} onClick={() => god("createCiv", true)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs disabled:opacity-40">在此创造文明</button>
                <button type="button" disabled={busy} onClick={() => god("creature", true)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs disabled:opacity-40">放出神造生物</button>
                {tileNation && (
                  <button type="button" aria-label={`查看国家${tileNation.name}详情`}
                    onClick={() => { setSelectedStateId(tileNation.id); setTab("states"); }}
                    className="rounded-full bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]">
                    {tileNation.flag.symbol} {tileNation.name}
                  </button>
                )}
                {tileOwnerTribe && (
                  <button type="button" aria-label={`查看部落${tileOwnerTribe.name}详情`}
                    onClick={() => { setSelectedTribeId(tileOwnerTribe.id); setTab("tribes"); }}
                    className="rounded-full border border-[var(--border)] px-3 text-xs">部落详情</button>
                )}
                <button type="button" aria-label="取消选择土地" onClick={() => setTile(null)}
                  className="rounded-full border border-[var(--border)] px-3 text-xs">取消</button>
              </div>
            </div>
          )}
        </section>

        {tab !== "map" && (
          <aside
            style={{ "--sheet-y": `${sheetY}px` } as CSSProperties}
            className={`sheet-panel scroll-thin absolute inset-x-0 bottom-0 z-10 max-h-[82%] translate-y-[var(--sheet-y)] overflow-y-auto overscroll-contain rounded-t-3xl border-t border-[var(--border)] bg-[var(--surface)]/97 px-4 pb-8 pt-1 shadow-2xl backdrop-blur lg:static lg:max-h-none lg:w-[410px] lg:shrink-0 lg:translate-y-0 lg:rounded-none lg:border-l lg:border-t-0 lg:p-4 ${sheetDragging ? "" : "transition-transform duration-200"}`}>
            <div className="relative flex touch-none items-center justify-center py-2.5 lg:hidden"
              role="button" aria-label="下滑收起面板" tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setTab("map"); } }}
              onPointerDown={(e) => {
                sheetStart.current = e.clientY; setSheetDragging(true);
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (sheetStart.current == null) return;
                setSheetY(Math.max(0, e.clientY - sheetStart.current));
              }}
              onPointerUp={() => {
                setSheetDragging(false);
                if (sheetY > 90) setTab("map");
                setSheetY(0); sheetStart.current = null;
              }}
              onPointerCancel={() => { setSheetDragging(false); setSheetY(0); sheetStart.current = null; }}>
              <span className="h-1.5 w-12 rounded-full bg-[var(--dim)]/60" aria-hidden />
              <button type="button" aria-label="收起面板，回到地图"
                onClick={() => setTab("map")}
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute right-0 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border)] text-sm">✕</button>
            </div>
            {tab === "tribes" && (
              <TribesPanel state={state} selectedId={selectedTribeId}
                onSelect={(id) => {
                  setSelectedTribeId(id);
                  const tribe = tribes.find((t) => t.id === id);
                  if (tribe) setSelectedCivId(tribe.civId);
                }}
                onLocate={locate}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }} />
            )}
            {tab === "people" && (
              <ResidentsPanel state={state} selectedId={selectedResidentId}
                onSelect={(id) => setSelectedResidentId(id)}
                onLocate={(x, y) => locate(x, y)}
                onTribe={(id) => { setSelectedTribeId(id); setTab("tribes"); }} />
            )}
            {tab === "society" && (
              <SocietyPanel state={state} tribeId={selectedTribeId}
                onSelectTribe={(id) => {
                  setSelectedTribeId(id);
                  const tribe = tribes.find((t) => t.id === id);
                  if (tribe) setSelectedCivId(tribe.civId);
                }}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }}
                residentId={selectedResidentId} />
            )}
            {tab === "observe" && (
              <ObservePanel state={state} tribeId={selectedTribeId}
                onSelectTribe={(id) => {
                  setSelectedTribeId(id);
                  const tribe = tribes.find((t) => t.id === id);
                  if (tribe) setSelectedCivId(tribe.civId);
                }}
                onLocate={locate}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }} />
            )}
            {tab === "states" && (
              <StatePanel state={state} selectedId={selectedStateId}
                onSelect={(id) => setSelectedStateId(id)}
                onLocate={locate}
                onTribe={(id) => { setSelectedTribeId(id); setTab("tribes"); }}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }} />
            )}
            {tab === "empire" && (
              <EmpirePanel state={state} onLocate={locate}
                onTribe={(id) => { setSelectedTribeId(id); setTab("tribes"); }}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }} />
            )}
            {tab === "civs" && (
              <CivsPanel state={state} selectedId={selectedCiv?.id ?? null}
                onSelect={(id) => setSelectedCivId(id)} onLocate={locate}
                onTribe={(id) => { setSelectedTribeId(id); setTab("tribes"); }} />
            )}
            {tab === "history" && (
              <EncyclopediaPanel state={state}
                onTribe={(id) => { setSelectedTribeId(id); setTab("tribes"); }}
                onResident={(id) => { setSelectedResidentId(id); setTab("people"); }}
                onState={(id) => { setSelectedStateId(id); setTab("states"); }}
                onLocate={locate}
                legacy={<HistoryPanel state={state} />} />
            )}
            {tab === "observatory" && (
              <ObservatoryPanel onNotice={(text) => setNotice(text)} />
            )}
            {tab === "god" && (
              <GodPanel state={state} selectedId={selectedCiv?.id ?? null}
                onSelect={(id) => setSelectedCivId(id)} god={god} busy={busy} hasTile={!!tile} />
            )}
            {tab === "world" && (
              <WorldPanel data={query.data} state={state}
                onNew={(v) => newWorldMut.mutate(v)}
                onSwitch={(id) => switchMut.mutate(id)}
                onDeleteWorld={(id) => deleteWorldMut.mutate(id)}
                onSnapshot={(name) => snapMut.mutate(name)}
                onRestore={(id) => restoreMut.mutate(id)}
                onDeleteSnap={(id) => deleteSnapMut.mutate(id)}
                onOffline={(en) => offlineMut.mutate(en)} />
            )}
          </aside>
        )}
      </main>

      {/* tab bar */}
      <nav ref={navRef} className="z-20 border-t border-[var(--border)] bg-[#12163a] pb-safe" aria-label="主导航">
        <div className="no-scrollbar flex overflow-x-auto lg:mx-auto lg:grid lg:max-w-2xl lg:grid-cols-12 lg:overflow-visible">
          {([
            ["map", "🗺 地图"], ["tribes", "🏕 部落"], ["people", "👥 居民"],
            ["society", "🧬 社会"], ["observe", "🔭 观察"], ["states", "👑 国家"],
            ["empire", "🏛 帝国纪元"],
            ["civs", "♜ 文明"], ["history", "📚 百科"],
            ["observatory", "📡 观测中心"],
            ["god", "✦ 神明"], ["world", "🌍 世界"],
          ] as [Tab, string][]).map(([t, label]) => {
            const [icon, text] = label.split(" ");
            return (
              <button key={t} type="button" aria-label={label} aria-pressed={tab === t}
                onClick={() => { setTab(t); setSheetY(0); }}
                className={`flex min-h-[3.25rem] min-w-[4.25rem] shrink-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] lg:min-h-0 lg:min-w-0 lg:flex-row lg:gap-1 lg:py-2.5 lg:text-sm ${tab === t ? "font-bold text-[var(--accent)]" : "text-[var(--dim)]"}`}>
                <span className="text-base leading-none lg:text-sm" aria-hidden>{icon}</span>
                <span>{text}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

// ---------------- panels ----------------
function Bar({ label, value, max = 100, color = "var(--teal)" }: { label: string; value: number; max?: number; color?: string }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-14 shrink-0 text-[var(--dim)]">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-black/40">
        <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, background: color }} />
      </div>
      <span className="w-10 text-right">{fmt(value)}</span>
    </div>
  );
}

function tribeMembersOf(state: WorldState, tribeId: number): Resident[] {
  return (state.residents ?? []).filter((p) => p.tribeId === tribeId);
}
function tribePopOf(state: WorldState, tribeId: number): number {
  return tribeMembersOf(state, tribeId).reduce((a, p) => a + p.n, 0);
}

function TribesPanel({ state, selectedId, onSelect, onLocate, onResident }: {
  state: WorldState; selectedId: number | null;
  onSelect: (id: number) => void; onLocate: (x: number, y: number) => void;
  onResident: (id: number) => void;
}) {
  const tribes = (state.tribes ?? []).filter((t) => t.alive)
    .sort((a, b) => tribePopOf(state, b.id) - tribePopOf(state, a.id));
  const tribe = tribes.find((t) => t.id === selectedId) ?? tribes[0];
  const members = tribe ? tribeMembersOf(state, tribe.id) : [];
  const pop = tribe ? tribePopOf(state, tribe.id) : 0;
  const leader = tribe ? members.find((p) => p.id === tribe.leaderId) : undefined;
  const civ = tribe ? state.civs.find((c) => c.id === tribe.civId) : undefined;
  const stages = ["婴儿", "儿童", "成年", "老年"] as const;
  const stagePop = (stage: string) =>
    members.filter((p) => stageOf(p.age) === stage).reduce((a, p) => a + p.n, 0);
  const laborEntries = tribe
    ? (Object.entries(tribe.labor) as [ActionKind, number][])
      .filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
    : [];
  return (
    <div>
      <h2 className="font-display text-xl font-black">部落</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        居民自主组建部落、推选首领、分配劳动。仓库里的每一份资源都来自居民的采集、狩猎与建造。
      </p>
      <div className="mt-3 space-y-2">
        {tribes.map((t) => {
          const tCiv = state.civs.find((c) => c.id === t.civId);
          const tLeader = tribeMembersOf(state, t.id).find((p) => p.id === t.leaderId);
          return (
            <button key={t.id} type="button" aria-label={`查看部落${t.name}`}
              onClick={() => onSelect(t.id)}
              className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${t.id === tribe?.id ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"}`}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg text-white"
                style={{ background: tCiv?.color ?? "#555" }}>🏕</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{t.name}
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">{tCiv?.name} · {t.cityName}</span></span>
                <span className="block text-xs text-[var(--dim)]">
                  首领{tLeader?.name ?? "待推选"} · 食物{fmt(t.store.food)} · 茅屋{t.buildings.huts} ·
                  科技{TECH_DEFS.filter((d) => (t.techs[d.id]?.m ?? 0) >= 22).length}/12
                </span>
              </span>
              <span className="text-right text-sm"><b>{fmt(tribePopOf(state, t.id))}</b>
                <span className="block text-xs text-[var(--dim)]">人口</span></span>
            </button>
          );
        })}
        {tribes.length === 0 && <p className="text-sm text-[var(--dim)]">暂无部落，推进时间后居民会相遇组建。</p>}
      </div>

      {tribe && (
        <div className="mt-5 rounded-2xl bg-black/25 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="font-display text-lg font-black">{tribe.name}</h3>
              <p className="text-xs text-[var(--dim)]">
                {tribe.foundedYear}年建立 · {tribe.cityName}
                （{CITY_TIER_LABELS[tribe.urban?.tier ?? 0]} · {tribe.urban?.industry}）·
                属{civ?.name ?? "无"} · {(() => {
                  const nation = tribe.stateId != null
                    ? (state.states ?? []).find((n) => n.id === tribe.stateId && n.alive)
                    : undefined;
                  return nation
                    ? `${nation.flag.symbol} ${nation.name}${nation.capitalTribeId === tribe.id ? "首都" : "成员"}`
                    : "尚未建国";
                })()} ·
                累计出生{fmt(tribe.births)} · 死亡{fmt(tribe.deaths)}
              </p>
            </div>
            <button type="button" aria-label={`在星球上定位${tribe.name}`}
              onClick={() => onLocate(tribe.x, tribe.y)}
              className="shrink-0 rounded-full border border-[var(--border)] px-2.5 text-xs">📍 定位</button>
          </div>
          {leader && (
            <button type="button" aria-label={`查看首领${leader.name}档案`}
              onClick={() => onResident(leader.id)}
              className="mt-3 flex w-full items-center gap-2 rounded-xl border border-[var(--border)] p-2.5 text-left">
              <span className="flex h-9 w-9 items-center justify-center rounded-full font-display font-black text-white"
                style={{ background: civ?.color ?? "#555" }}>{leader.name.slice(0, 1)}</span>
              <span className="text-sm"><b>首领 {leader.name}</b>
                <span className="block text-xs text-[var(--dim)]">
                  {leader.age.toFixed(0)}岁 · {leader.house} · {leader.traits.join("、")} · 声望{(leader.fame ?? 0).toFixed(0)} ·
                  {GOV_LABELS[tribe.gov ?? "election"]} · 正在{ACTION_LABELS[leader.act.kind]}
                </span></span>
            </button>
          )}

          <p className="mt-4 text-sm font-bold">人口结构（{fmt(pop)}人）</p>
          <div className="mt-1.5 space-y-1.5">
            {stages.map((stage) => (
              <Bar key={stage} label={stage} value={stagePop(stage)} max={Math.max(pop, 1)}
                color={stage === "成年" ? "#3fe0c5" : stage === "老年" ? "#a3aad0" : "#f2c14e"} />
            ))}
          </div>

          <p className="mt-4 text-sm font-bold">公共仓库</p>
          <div className="mt-1.5 space-y-1.5">
            {(Object.keys(RESOURCE_LABELS) as ResourceKind[]).map((k) => (
              <Bar key={k} label={RESOURCE_LABELS[k]} value={tribe.store[k]}
                max={Math.max(pop * (k === "food" ? 2.6 : k === "water" ? 1.7 : 1.2), 60)}
                color={k === "food" ? "#7bc96f" : k === "water" ? "#38bdf8" : k === "ore" ? "#f2c14e" : "#c9a876"} />
            ))}
          </div>
          <p className="mt-1 text-xs text-[var(--dim)]">
            工具水平{tribe.tools.toFixed(0)} · 衣物{tribe.clothing.toFixed(0)} · 牲畜{fmt(tribe.herd)}头 ·
            士气{tribe.morale.toFixed(0)}
          </p>

          <p className="mt-4 text-sm font-bold">建筑</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            <span className="rounded-full border border-[var(--border)] px-2.5 py-1">🛖 茅屋 {tribe.buildings.huts}（容纳约{fmt(tribe.buildings.huts * ((tribe.techs.hut?.m ?? 0) >= 22 ? 7.5 : 6))}人）</span>
            <span className="rounded-full border border-[var(--border)] px-2.5 py-1">🔥 篝火 {tribe.buildings.campfire ? "燃烧中" : "已熄灭"}</span>
            <span className="rounded-full border border-[var(--border)] px-2.5 py-1">🏺 储藏室 {tribe.buildings.storage}</span>
            <span className="rounded-full border border-[var(--border)] px-2.5 py-1">🌾 农田 {tribe.buildings.farms}</span>
            <span className="rounded-full border border-[var(--border)] px-2.5 py-1">🐑 畜栏 {tribe.buildings.pens}</span>
            {Object.entries(tribe.urban?.buildings ?? {})
              .filter(([, v]) => v > 0)
              .map(([k, v]) => (
                <span key={k} className="rounded-full border border-[var(--teal)] px-2.5 py-1">
                  {BUILDING_LABELS[k as keyof typeof BUILDING_LABELS] ?? k} {v}
                </span>
              ))}
          </div>
          {tribe.project && (
            <div className="mt-2">
              <Bar label={`建造${tribe.project.kind}`} value={tribe.project.progress}
                max={tribe.project.needed} color="#f2c14e" />
            </div>
          )}

          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            公共卫生{(tribe.urban?.sanitation ?? 0).toFixed(0)} ·
            基础设施{(tribe.urban?.infra ?? 0).toFixed(0)} ·
            人口密度{(tribe.urban?.density ?? 0).toFixed(0)}
            {tribe.urban?.project
              ? ` · 在建${BUILDING_LABELS[tribe.urban.project.kind]}（${tribe.urban.project.phase === "plan" ? "规划中" : tribe.urban.project.phase === "transport" ? "运输材料中" : `施工${Math.round(tribe.urban.project.progress / tribe.urban.project.needed * 100)}%`}）`
              : " · 暂无在建工程"}
          </p>
          <p className="mt-4 text-sm font-bold">进阶科技（冶铜、文字、车轮…由实践驱动）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            {ADV_TECH_DEFS.map((d) => {
              const t = tribe.advTechs?.[d.id];
              const m = t?.m ?? 0;
              return (
                <span key={d.id}
                  className={`rounded-full border px-2.5 py-1 ${m >= 22 ? "border-[var(--teal)] text-[var(--teal)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
                  {m >= 22 ? "◆" : "◇"} {d.name}
                  {m > 0 ? ` ${m.toFixed(0)}%` : ""}
                </span>
              );
            })}
          </div>
          <p className="mt-4 text-sm font-bold">本季劳动分配（居民自主选择）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            {laborEntries.map(([kind, n]) => (
              <span key={kind} className="rounded-full bg-[var(--surface2)] px-2.5 py-1">
                {ACTION_LABELS[kind]} {n}人
              </span>
            ))}
            {laborEntries.length === 0 && <span className="text-[var(--dim)]">推进一个季节后显示</span>}
          </div>

          <p className="mt-4 text-sm font-bold">原始科技（由实践经验驱动）</p>
          <div className="mt-2 space-y-2">
            {TECH_DEFS.map((def) => {
              const slot = tribe.techs[def.id] ?? { m: 0, xp: 0 };
              const known = slot.m >= 22;
              const knowers = members.filter((p) => p.age >= 13 && p.techs.includes(def.id)).length;
              return (
                <div key={def.id} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className={known ? "font-bold text-[var(--teal)]" : "text-[var(--dim)]"}>
                      {known ? "✓" : "○"} {def.name}
                      {def.prereq.length > 0 && (
                        <span className="ml-1 font-normal text-[var(--dim)]">
                          （需{def.prereq.map(techName).join("、")}）
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-[var(--dim)]">
                      {known ? `掌握度${slot.m.toFixed(0)} · ${knowers}人会` : `经验 ${Math.min(100, slot.xp / def.threshold * 100).toFixed(0)}%`}
                    </span>
                  </div>
                  <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-black/40">
                    <div className="h-full rounded-full"
                      style={{
                        width: `${known ? slot.m : Math.min(100, slot.xp / def.threshold * 100)}%`,
                        background: known ? "#3fe0c5" : "#f2c14e",
                      }} />
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-4 text-sm font-bold">社会与文化</p>
          <div className="mt-1.5 space-y-1.5">
            <Bar label="首领威望" value={tribe.legitimacy ?? 50} color="#f2c14e" />
            <Bar label="部落不满" value={tribe.unrest ?? 20} color="#ef4444" />
            <Bar label="文化凝聚" value={tribe.culture?.cohesion ?? 50} color="#3fe0c5" />
            <Bar label="财富分化" value={(tribe.inequality ?? 0) * 100} color="#fb923c" />
            <Bar label="交换活跃" value={tribe.market ?? 0} color="#38bdf8" />
            <Bar label="识字率" value={tribe.edu?.literacy ?? 0} color="#a78bfa" />
            <Bar label="入学率" value={tribe.edu?.schooling ?? 0} color="#38bdf8" />
            <Bar label="学术水平" value={tribe.edu?.academia ?? 0} color="#f2c14e" />
          </div>
          {Object.keys(tribe.religionShares ?? {}).length > 0 && (
            <p className="mt-2 text-sm leading-relaxed">
              信仰构成：{Object.entries(tribe.religionShares ?? {})
                .sort((a, b) => b[1] - a[1]).slice(0, 4)
                .map(([id, share]) => {
                  const rel = (state.religions ?? []).find((x) => x.id === Number(id));
                  return rel ? `${rel.name} ${Math.round(share * 100)}%` : "";
                }).filter(Boolean).join(" · ")}
              {(() => {
                const lang = (state.languages ?? []).find((l) => l.id === tribe.languageId);
                return lang ? <>；语言<b>{lang.name}</b></> : null;
              })()}
            </p>
          )}
          <p className="mt-2 text-sm leading-relaxed">
            实行<b>{GOV_LABELS[tribe.gov ?? "election"]}</b>，物资「{tribe.distribution ?? "均分共享"}」；
            长老{(tribe.elders ?? []).length}人{tribe.heirId ? "，继承人已确立" : ""}。
            {tribe.culture && <>
              图腾<b>{tribe.culture.totem}</b>，信仰{tribe.culture.faith}，说{tribe.culture.language}；
              {SEASONS[tribe.culture.festivalSeason]}季过{tribe.culture.festival}；
              禁忌：{tribe.culture.taboo}。
            </>}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
            {Object.entries(members.filter((m) => m.age >= 13).reduce((acc, m) => {
              acc[m.job ?? "none"] = (acc[m.job ?? "none"] ?? 0) + 1; return acc;
            }, {} as Record<string, number>))
              .sort((a, b) => b[1] - a[1])
              .map(([job, n]) => (
                <span key={job} className="rounded-full bg-[var(--surface2)] px-2.5 py-1">
                  {JOB_LABELS[job as keyof typeof JOB_LABELS]} {n}人
                </span>
              ))}
          </div>

          <p className="mt-4 text-sm font-bold">领土、聚落与外交</p>
          <p className="mt-1 text-sm leading-relaxed">
            控制土地<b>{tribe.landCells ?? 0}格</b>
            {(tribe.contestedCells ?? 0) > 0 && <>（其中{tribe.contestedCells}格与邻人争议）</>}，
            主营地{tribe.cityName}
            {(tribe.settlements ?? []).length > 0 &&
              <>，外围聚落{(tribe.settlements ?? []).map((st) =>
                `${st.name}（约${fmt(st.pop)}人）`).join("、")}</>}。
            特产<b>{tribe.specialty ?? "自给自足"}</b>{tribe.fair ? "，设有集市⚖" : ""}。
            {tribe.envFx?.hazard && <>当前正受灾害影响，族人已开始储粮应对。</>}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            {(Object.keys(RESOURCE_LABELS) as ResourceKind[]).map((k) => (
              <span key={k} className="rounded-full bg-[var(--surface2)] px-2 py-0.5">
                {RESOURCE_LABELS[k]}价 {(tribe.prices?.[k] ?? 0).toFixed(2)}
              </span>
            ))}
          </div>
          <div className="mt-2 space-y-1 text-xs text-[var(--dim)]">
            {(state.diplomacy ?? [])
              .filter((d) => d.a === tribe.id || d.b === tribe.id)
              .sort((a, b) => b.score - a.score)
              .slice(0, 6)
              .map((d) => {
                const otherId = d.a === tribe.id ? d.b : d.a;
                const other = (state.tribes ?? []).find((t) => t.id === otherId);
                if (!other?.alive) return null;
                const status = d.allied ? "联盟" : d.score >= 35 ? "友好"
                  : d.score >= -15 ? "中立" : d.score >= -45 ? "竞争" : "敌对";
                return (
                  <p key={`${d.a}-${d.b}`}>
                    与{other.name}：<b className="text-[var(--text)]">{status}</b>
                    （关系{d.score.toFixed(0)} · 信任{d.trust.toFixed(0)} · 积怨{d.grievance.toFixed(0)}
                    {d.kinship > 0 ? ` · 联姻${d.kinship}次` : ""}）
                  </p>
                );
              })}
          </div>

          <p className="mt-4 text-sm font-bold">杰出居民（点击查看档案）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {[...members].filter((p) => p.age >= 13)
              .sort((a, b) => Object.values(b.skills).reduce((x, y) => x + y, 0) -
                Object.values(a.skills).reduce((x, y) => x + y, 0))
              .slice(0, 12).map((p) => (
                <button key={p.id} type="button" aria-label={`查看居民${p.name}`}
                  onClick={() => onResident(p.id)}
                  className="rounded-full border border-[var(--border)] px-2.5 text-xs">
                  {p.name} · {ACTION_LABELS[p.act.kind]}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ResidentsPanel({ state, selectedId, onSelect, onLocate, onTribe }: {
  state: WorldState; selectedId: number | null;
  onSelect: (id: number | null) => void;
  onLocate: (x: number, y: number) => void;
  onTribe: (id: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<string>("全部");
  const [showNotables, setShowNotables] = useState(false);
  const residents = state.residents ?? [];
  const dead = state.deadResidents ?? [];
  const selected = residents.find((p) => p.id === selectedId)
    ?? dead.find((p) => p.id === selectedId) ?? null;
  const tribeName = (id: number | null) =>
    id == null ? "流浪者" : (state.tribes ?? []).find((t) => t.id === id)?.name ?? "未知部落";
  const personById = (id: number | null) =>
    id == null ? undefined : residents.find((p) => p.id === id) ?? dead.find((p) => p.id === id);

  if (showNotables) {
    return (
      <div>
        <button type="button" aria-label="返回居民列表" onClick={() => setShowNotables(false)}
          className="rounded-full border border-[var(--border)] px-3 text-xs">← 居民</button>
        <div className="mt-3">
          <PeoplePanel state={state} onLocate={(civ) => onLocate(civ.x, civ.y)} />
        </div>
      </div>
    );
  }

  if (selected) {
    const spouse = personById(selected.spouseId);
    const parents = selected.parentIds.map(personById).filter(Boolean) as Resident[];
    const children = residents.filter((p) => p.parentIds.includes(selected.id));
    const node = selected.act.nodeId != null
      ? (state.nodes ?? []).find((n) => n.id === selected.act.nodeId) : undefined;
    const civ = state.civs.find((c) => c.id === selected.civId);
    return (
      <div>
        <button type="button" aria-label="返回居民列表" onClick={() => onSelect(null)}
          className="rounded-full border border-[var(--border)] px-3 text-xs">← 居民列表</button>
        <div className="mt-3 flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-full font-display text-xl font-black text-white"
            style={{ background: civ?.color ?? "#555" }}>{selected.name.slice(0, 1)}</span>
          <div>
            <h2 className="font-display text-xl font-black">{selected.name}
              {selected.diedYear ? <span className="ml-2 text-sm font-normal text-[var(--dim)]">已故</span> : null}
            </h2>
            <p className="text-xs text-[var(--dim)]">
              {stageOf(selected.age)} · {selected.age.toFixed(0)}岁 · {selected.sex} · {selected.bornYear}年生
              {selected.n > 1.01 ? ` · 代表${selected.n.toFixed(0)}人之家户` : ""}
            </p>
          </div>
        </div>
        <p className="mt-3 text-sm leading-relaxed">
          {selected.traits.join("、")}。属于
          {selected.tribeId != null ? (
            <button type="button" aria-label={`查看${tribeName(selected.tribeId)}`}
              onClick={() => onTribe(selected.tribeId as number)}
              className="mx-1 font-bold text-[var(--accent)] underline">{tribeName(selected.tribeId)}</button>
          ) : "荒野（尚未加入部落）"}
          {civ ? `（${civ.name}）` : ""}。
          {!selected.diedYear && <>当前正在<b>{ACTION_LABELS[selected.act.kind]}</b>
            {node ? `，目标是${NODE_LABELS[node.kind]}（储量${Math.round(node.amount / Math.max(node.capacity, 1) * 100)}%）` : ""}。</>}
          {selected.preg > 0 ? "正在孕育新生命。" : ""}
          {selected.sick > 0 ? "目前生病休养中。" : ""}
        </p>
        <div className="mt-3 space-y-1.5">
          <Bar label="健康" value={selected.health} color="#7bc96f" />
          <Bar label="饥饿" value={selected.hunger} color="#e4572e" />
          <Bar label="体力" value={selected.energy} color="#38bdf8" />
          <Bar label="士气" value={selected.morale} color="#f2c14e" />
        </div>
        <p className="mt-3 flex flex-wrap gap-1.5 text-xs">
          <span className="rounded-full bg-[var(--accent)] px-2.5 py-1 font-bold text-[var(--on-accent)]">
            {JOB_LABELS[selected.job ?? "none"]}{selected.title ? ` · ${selected.title}` : ""}
          </span>
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1">{selected.house}</span>
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1">声望{(selected.fame ?? 0).toFixed(0)}</span>
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1">
            个人财产{fmt(wealthOf(selected))}（部落第{selected.rank ?? 50}百分位）
          </span>
          {(selected.jobXp ?? 0) > 4 && (
            <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1">
              职业专精{(selected.jobXp ?? 0).toFixed(0)}
            </span>
          )}
        </p>
        <p className="mt-4 text-sm font-bold">性格（直接影响自主行为）</p>
        <div className="mt-1.5 space-y-1.5">
          {(Object.keys(PERS_LABELS) as PersKey[]).map((k) => (
            <Bar key={k} label={PERS_LABELS[k]} value={selected.pers?.[k] ?? 50}
              color={k === "greedy" ? "#fb923c" : k === "ambitious" ? "#f472b6" : "#a78bfa"} />
          ))}
        </div>
        {selected.stash && (
          <>
            <p className="mt-4 text-sm font-bold">个人财产（与公共仓库分开）</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {(Object.keys(RESOURCE_LABELS) as ResourceKind[])
                .filter((k) => (selected.stash?.[k] ?? 0) > 0.05)
                .map((k) => `${RESOURCE_LABELS[k]}${(selected.stash?.[k] ?? 0).toFixed(1)}`)
                .join(" · ") || "暂无存货"}
              {(selected.goods ?? 0) > 0.05 ? ` · 器物饰品${(selected.goods ?? 0).toFixed(1)}` : ""}
            </p>
          </>
        )}
        <p className="mt-4 text-sm font-bold">技能</p>
        <div className="mt-1.5 space-y-1.5">
          {(Object.keys(SKILL_LABELS) as (keyof typeof SKILL_LABELS)[]).map((k) => (
            <Bar key={k} label={SKILL_LABELS[k]} value={selected.skills[k]} color="#3fe0c5" />
          ))}
        </div>
        <p className="mt-4 text-sm font-bold">掌握的技艺</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {selected.techs.map((id) => (
            <span key={id} className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs text-[var(--teal)]">
              ✓ {techName(id)}
            </span>
          ))}
          {selected.techs.length === 0 && <span className="text-sm text-[var(--dim)]">尚未掌握成体系的技艺，正在劳动中学习。</span>}
        </div>
        <p className="mt-4 text-sm font-bold">家庭</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
          {spouse && (
            <button type="button" aria-label={`查看伴侣${spouse.name}`} onClick={() => onSelect(spouse.id)}
              className="rounded-full border border-[var(--border)] px-2.5">伴侣 {spouse.name}</button>
          )}
          {parents.map((parent) => (
            <button key={parent.id} type="button" aria-label={`查看父母${parent.name}`}
              onClick={() => onSelect(parent.id)}
              className="rounded-full border border-[var(--border)] px-2.5">父母 {parent.name}</button>
          ))}
          {children.slice(0, 8).map((child) => (
            <button key={child.id} type="button" aria-label={`查看孩子${child.name}`}
              onClick={() => onSelect(child.id)}
              className="rounded-full border border-[var(--border)] px-2.5">孩子 {child.name}（{child.age.toFixed(0)}岁）</button>
          ))}
          {!spouse && parents.length === 0 && children.length === 0 && (
            <span className="text-sm text-[var(--dim)]">暂无记录在案的家人{selected.children > 0 ? `，育有${selected.children}个孩子` : ""}。</span>
          )}
        </div>
        <p className="mt-4 text-sm font-bold">社会关系</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
          {[...(selected.bonds ?? [])].sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).map((bond) => {
            const other = personById(bond.id);
            if (!other) return null;
            return (
              <button key={bond.id} type="button" aria-label={`查看${BOND_LABELS[bond.kind]}${other.name}`}
                onClick={() => onSelect(other.id)}
                className="rounded-full border border-[var(--border)] px-2.5">
                {BOND_LABELS[bond.kind]} {other.name}（{bond.v}）
              </button>
            );
          })}
          {(selected.bonds ?? []).length === 0 && (
            <span className="text-sm text-[var(--dim)]">纽带还在形成中。</span>
          )}
        </div>
        {(() => {
          const mentor = personById(selected.mentorId);
          const apprentices = residents.filter((q) => q.mentorId === selected.id);
          if (!mentor && apprentices.length === 0) return null;
          return (
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {mentor && (
                <button type="button" aria-label={`查看师父${mentor.name}`}
                  onClick={() => onSelect(mentor.id)}
                  className="rounded-full border border-[var(--border)] px-2.5">师父 {mentor.name}</button>
              )}
              {apprentices.slice(0, 6).map((a) => (
                <button key={a.id} type="button" aria-label={`查看学徒${a.name}`}
                  onClick={() => onSelect(a.id)}
                  className="rounded-full border border-[var(--border)] px-2.5">学徒 {a.name}</button>
              ))}
            </p>
          );
        })()}
        {(selected.deeds ?? []).length > 0 && (
          <>
            <p className="mt-4 text-sm font-bold">事迹</p>
            <ul className="mt-1.5 space-y-1 text-sm text-[var(--dim)]">
              {(selected.deeds ?? []).map((d, i) => <li key={i}>⭐ {d}</li>)}
            </ul>
          </>
        )}
        {(selected.mems ?? []).length > 0 && (
          <>
            <p className="mt-4 text-sm font-bold">个人记忆</p>
            <ol className="mt-1.5 space-y-1.5">
              {[...(selected.mems ?? [])].reverse().map((entry, i) => (
                <li key={i} className="border-l-2 border-[var(--accent)] pl-3 text-sm text-[var(--dim)]">{entry}</li>
              ))}
            </ol>
          </>
        )}
        <p className="mt-4 text-sm font-bold">人生经历</p>
        <ol className="mt-1.5 space-y-1.5">
          {[...selected.log].reverse().map((entry, i) => (
            <li key={i} className="border-l-2 border-[var(--border)] pl-3 text-sm text-[var(--dim)]">{entry}</li>
          ))}
        </ol>
        {!selected.diedYear && (
          <button type="button" aria-label={`在星球上定位${selected.name}`}
            onClick={() => onLocate(selected.act.x, selected.act.y)}
            className="mt-4 rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)]">
            📍 在星球上定位
          </button>
        )}
      </div>
    );
  }

  const filtered = residents.filter((p) =>
    (stage === "全部" || stageOf(p.age) === stage) &&
    (!query || p.name.includes(query) || tribeName(p.tribeId).includes(query) ||
      ACTION_LABELS[p.act.kind].includes(query) || JOB_LABELS[p.job ?? "none"].includes(query) ||
      (p.house ?? "").includes(query)));
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-xl font-black">居民</h2>
        <button type="button" aria-label="查看重要人物档案" onClick={() => setShowNotables(true)}
          className="rounded-full border border-[var(--border)] px-3 text-xs">重要人物</button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        共{fmt(residents.reduce((a, p) => a + p.n, 0))}名居民，每个人都有自己的年龄、健康、性格、技能与人生。
        在地图上点击移动的小人也能查看。
      </p>
      <input aria-label="搜索居民（姓名、部落或当前行为）" placeholder="搜索姓名 / 部落 / 行为，如：狩猎"
        value={query} onChange={(e) => setQuery(e.target.value)}
        className="mt-3 w-full rounded-xl border border-[var(--border)] bg-black/30 px-3 py-2 text-sm" />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {["全部", "婴儿", "儿童", "成年", "老年"].map((stageName) => (
          <button key={stageName} type="button" aria-label={`只看${stageName}居民`}
            onClick={() => setStage(stageName)}
            className={`rounded-full px-3 text-xs ${stage === stageName ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
            {stageName}
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-2">
        {filtered.slice(0, 70).map((p) => {
          const civ = state.civs.find((c) => c.id === p.civId);
          return (
            <button key={p.id} type="button" aria-label={`查看居民${p.name}档案`}
              onClick={() => onSelect(p.id)}
              className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] p-3 text-left">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-display font-black text-white"
                style={{ background: civ?.color ?? "#555" }}>{p.name.slice(0, 1)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{p.name}
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                    {stageOf(p.age)} · {p.age.toFixed(0)}岁 · {tribeName(p.tribeId)}
                  </span></span>
                <span className="block text-xs text-[var(--dim)]">
                  {JOB_LABELS[p.job ?? "none"]} · 正在{ACTION_LABELS[p.act.kind]} · 健康{p.health.toFixed(0)} · 饥饿{p.hunger.toFixed(0)} · {p.traits.join("、")}
                </span>
              </span>
            </button>
          );
        })}
        {filtered.length > 70 && (
          <p className="text-center text-xs text-[var(--dim)]">显示前70名，共{filtered.length}名符合条件，可用搜索缩小范围。</p>
        )}
        {filtered.length === 0 && <p className="text-sm text-[var(--dim)]">没有符合条件的居民。</p>}
      </div>
      {dead.length > 0 && (
        <div className="mt-5">
          <p className="text-sm font-bold">已故居民（载入部落记忆）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {[...dead].reverse().slice(0, 16).map((p) => (
              <button key={p.id} type="button" aria-label={`查看已故居民${p.name}`}
                onClick={() => onSelect(p.id)}
                className="rounded-full border border-[var(--border)] px-2.5 text-xs opacity-70">
                {p.name}（{p.bornYear}–{p.diedYear}）
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CivsPanel({ state, selectedId, onSelect, onLocate, onTribe }: {
  state: WorldState; selectedId: number | null;
  onSelect: (id: number) => void; onLocate: (x: number, y: number) => void;
  onTribe: (id: number) => void;
}) {
  const ranked = [...state.civs].sort((a, b) => Number(b.alive) - Number(a.alive) || score(b) - score(a));
  const civ = state.civs.find((c) => c.id === selectedId) ?? ranked[0];
  const leader = civ ? state.people.find((p) => p.id === civ.leaderId) : undefined;
  return (
    <div>
      <h2 className="font-display text-xl font-black">文明排行榜</h2>
      <div className="mt-3 space-y-2">
        {ranked.map((c, i) => (
          <button key={c.id} type="button" aria-label={`查看${c.name}`}
            onClick={() => onSelect(c.id)}
            className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${c.id === civ?.id ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"} ${c.alive ? "" : "opacity-50"}`}>
            <span className="font-display text-lg text-[var(--dim)]">{i + 1}</span>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg text-white" style={{ background: c.color }}>{c.symbol}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold">{c.name}{c.alive ? "" : "（已灭亡）"}</span>
              <span className="block text-xs text-[var(--dim)]">{ERAS[c.eraIdx ?? 0]}（{(c.eraScore ?? 0).toFixed(0)}分）· {c.cities.length} 城 · {c.government}</span>
            </span>
            <span className="text-right text-sm"><b>{fmt(c.pop)}</b><span className="block text-xs text-[var(--dim)]">人口</span></span>
          </button>
        ))}
      </div>
      {civ && (
        <div className="mt-5 rounded-2xl bg-black/25 p-4">
          <h3 className="font-display text-lg font-black" style={{ color: civ.color }}>
            {civ.symbol} {civ.name}
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {civ.foundedYear}年建立{civ.diedYear ? ` · ${civ.diedYear}年灭亡` : ""} · 巅峰人口 {fmt(civ.peakPop)}
            {civ.special ? ` · 特殊路线：${civ.special}` : ""}
          </p>
          <p className="mt-2 text-sm leading-relaxed">
            说{civ.language}，信仰{civ.religion}，实行{civ.government}。
            民族性格{civ.traits.join("、")}。{leader ? `现任领袖${leader.name}（${leader.age}岁，${leader.talent}）。` : ""}
          </p>
          <div className="mt-3 space-y-1.5">
            <Bar label="粮食" value={civ.food} max={Math.max(civ.pop * 2.2, 1)} color="#7bc96f" />
            <Bar label="财富" value={civ.wealth} max={Math.max(civ.pop * 2, 100)} color="#f2c14e" />
            <Bar label="时代评分" value={civ.eraScore ?? 0}
              max={ERA_SCORE[Math.min(7, (civ.eraIdx ?? 0) + 1)] ?? 100} color="#2e9be4" />
            <Bar label="科技" value={civ.eraParts?.tech ?? 0} color="#2e9be4" />
            <Bar label="生产力" value={civ.eraParts?.prod ?? 0} color="#7bc96f" />
            <Bar label="经济" value={civ.eraParts?.econ ?? 0} color="#f2c14e" />
            <Bar label="制度" value={civ.eraParts?.inst ?? 0} color="#3fe0c5" />
            <Bar label="稳定" value={civ.stability} />
            <Bar label="军力" value={civ.military} max={Math.max(civ.pop * 0.2, 10)} color="#e4572e" />
            <Bar label="文化" value={civ.culture} max={Math.max(civ.culture, 100)} color="#d64f8a" />
            <Bar label="造物主信仰" value={civ.faith} color="#f2c14e" />
          </div>
          <div className="mt-3">
            <p className="text-sm text-[var(--dim)]">城市（点击在星球上定位）：</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {civ.cities.map((c) => (
                <button key={c.id} type="button" aria-label={`在地图上定位城市${c.name}`}
                  onClick={() => onLocate(c.x, c.y)}
                  className="rounded-full border border-[var(--border)] px-2.5 text-xs">
                  📍 {c.name}{c.capital ? "★" : ""} · {CITY_TIER_LABELS[c.tier ?? 0]} · {fmt(c.pop)}人
                </button>
              ))}
              {civ.cities.length === 0 && <span className="text-sm">无</span>}
            </div>
          </div>
          <p className="mt-1 text-sm"><span className="text-[var(--dim)]">发明：</span>
            {civ.inventions.join("、") || "尚未有成文发明"}</p>
          <div className="mt-3">
            <p className="text-sm font-bold">所属部落（人口、仓库与科技由此汇入文明）</p>
            <div className="mt-1.5 space-y-1.5">
              {(state.tribes ?? []).filter((t) => t.civId === civ.id && t.alive).map((t) => (
                <button key={t.id} type="button" aria-label={`查看部落${t.name}`}
                  onClick={() => onTribe(t.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-left text-sm">
                  <span>🏕 {t.name}<span className="ml-2 text-xs text-[var(--dim)]">{t.cityName}</span></span>
                  <span className="text-xs text-[var(--dim)]">
                    {fmt(tribePopOf(state, t.id))}人 · 食物{fmt(t.store.food)} ·
                    科技{TECH_DEFS.filter((d) => (t.techs[d.id]?.m ?? 0) >= 22).length}/12
                  </span>
                </button>
              ))}
              {(state.tribes ?? []).every((t) => t.civId !== civ.id || !t.alive) && (
                <p className="text-sm text-[var(--dim)]">暂无存活部落。</p>
              )}
            </div>
          </div>
          <div className="mt-3">
            <p className="text-sm font-bold">外交关系</p>
            {state.civs.filter((o) => o.id !== civ.id && o.alive).map((o) => {
              const rel = Math.round(relationOf(state, civ.id, o.id));
              const label = rel > 45 ? "盟友" : rel > 15 ? "友好" : rel < -45 ? "敌对" : rel < -15 ? "紧张" : "中立";
              return (
                <div key={o.id} className="mt-1 flex items-center gap-2 text-sm">
                  <span className="h-3 w-3 rounded-full" style={{ background: o.color }} />
                  <span className="flex-1">{o.name}</span>
                  <span className={rel < -15 ? "text-red-300" : rel > 15 ? "text-emerald-300" : "text-[var(--dim)]"}>{label} {rel > 0 ? "+" : ""}{rel}</span>
                </div>
              );
            })}
            {state.civs.filter((o) => o.id !== civ.id && o.alive).length === 0 && (
              <p className="text-sm text-[var(--dim)]">世上只剩这一个文明了。</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PeoplePanel({ state, onLocate }: { state: WorldState; onLocate: (civ: Civ) => void }) {
  const [filter, setFilter] = useState<"alive" | "all">("alive");
  const people = [...state.people]
    .filter((p) => filter === "all" || p.alive)
    .sort((a, b) => Number(b.alive) - Number(a.alive) || b.achievements.length - a.achievements.length);
  return (
    <div>
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-black">重要人物档案</h2>
        <div className="flex gap-1">
          <button type="button" aria-label="只看在世人物" onClick={() => setFilter("alive")}
            className={`rounded-full px-3 text-xs ${filter === "alive" ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>在世</button>
          <button type="button" aria-label="查看全部人物含已故" onClick={() => setFilter("all")}
            className={`rounded-full px-3 text-xs ${filter === "all" ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>全部</button>
        </div>
      </div>
      <div className="mt-3 space-y-3">
        {people.slice(0, 40).map((p) => {
          const civ = state.civs.find((c) => c.id === p.civId);
          return (
            <article key={p.id} className={`rounded-2xl border border-[var(--border)] p-3 ${p.alive ? "" : "opacity-60"}`}>
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-full font-display font-black text-white"
                  style={{ background: civ?.color ?? "#555" }}>{p.name.slice(0, 1)}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{p.name} <span className="text-xs font-normal text-[var(--dim)]">
                    {civ?.name ?? "无国"} · {p.role} · {p.alive ? `${p.age}岁` : `${p.bornYear}–${p.diedYear}年`}</span></p>
                  <p className="text-xs text-[var(--dim)]">{p.traits.join("、")} · 天赋：{p.talent}</p>
                </div>
              </div>
              <p className="mt-2 text-sm">人生目标：{p.goal}。{p.attitude}。</p>
              <p className="text-xs text-[var(--dim)]">
                {p.spouse ? `配偶${p.spouse}` : "未婚"} · {p.children}个孩子
              </p>
              {p.achievements.length > 0 && (
                <p className="mt-1 text-sm text-[var(--accent)]">成就：{p.achievements.join("；")}</p>
              )}
              {p.memories.length > 0 && (
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">记忆：{p.memories.slice(-3).join("；")}</p>
              )}
              {civ?.alive && (
                <button type="button" aria-label={`在地图上查看${p.name}所属的${civ.name}`}
                  onClick={() => onLocate(civ)}
                  className="mt-2 rounded-full border border-[var(--border)] px-2.5 text-xs">
                  📍 在星球上查看{civ.name}
                </button>
              )}
            </article>
          );
        })}
        {people.length === 0 && <p className="text-sm text-[var(--dim)]">暂无人物档案，推进时间后杰出居民会出现。</p>}
      </div>
    </div>
  );
}

function HistoryPanel({ state }: { state: WorldState }) {
  const [sub, setSub] = useState<"events" | "pop" | "tech" | "diplo" | "news" | "museum" | "god">("events");
  const tabs: [typeof sub, string][] = [
    ["events", "大事记"], ["pop", "人口曲线"], ["tech", "科技树"], ["diplo", "外交图"],
    ["news", "世界晨报"], ["museum", "博物馆"], ["god", "神明记录"],
  ];
  const [kindFilter, setKindFilter] = useState("全部");
  const allEvents = [...state.events].reverse();
  const eventKinds = ["全部", ...Array.from(new Set(allEvents.map((e) => e.kind)))];
  const events = kindFilter === "全部" ? allEvents : allEvents.filter((e) => e.kind === kindFilter);
  const hist = state.history;
  const maxPop = Math.max(1, ...hist.map((h) => h.pop));
  const points = hist.map((h, i) =>
    `${(i / Math.max(1, hist.length - 1)) * 320},${110 - (h.pop / maxPop) * 96}`).join(" ");
  const alive = state.civs.filter((c) => c.alive);
  // diplomacy graph stays readable (and light) when many civilizations live:
  // chart the strongest fourteen, the rest are in the ranking/museum lists
  const diploCivs = [...alive].sort((a, b) => b.pop - a.pop).slice(0, 14);
  return (
    <div>
      <h2 className="font-display text-xl font-black">历史与观察</h2>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" aria-label={`查看${label}`} onClick={() => setSub(t)}
            className={`rounded-full px-3 text-xs ${sub === t ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
            {label}
          </button>
        ))}
      </div>

      {sub === "events" && (
        <>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {eventKinds.map((kind) => (
            <button key={kind} type="button" aria-label={`只看${kind}事件`}
              onClick={() => setKindFilter(kind)}
              className={`rounded-full px-2.5 text-xs ${kindFilter === kind ? "bg-[var(--teal)] font-bold text-[#04211c]" : "border border-[var(--border)]"}`}>
              {kind}
            </button>
          ))}
        </div>
        <ol className="mt-4 space-y-3">
          {events.slice(0, 60).map((e) => (
            <li key={e.id} className="border-l-2 border-[var(--border)] pl-3">
              <p className="text-xs text-[var(--dim)]">{e.year} 年 · {e.kind}</p>
              <p className="font-bold">{e.title}</p>
              <p className="text-sm leading-relaxed text-[var(--dim)]">{e.body}</p>
            </li>
          ))}
        </ol>
        </>
      )}

      {sub === "pop" && (
        <div className="mt-4">
          <p className="text-sm text-[var(--dim)]">全球人口（峰值 {fmt(maxPop)}，当前 {fmt(hist[hist.length - 1]?.pop ?? 0)}）</p>
          <svg viewBox="0 0 320 120" className="mt-2 w-full rounded-2xl bg-black/25" role="img" aria-label="全球人口变化曲线">
            <polyline points={points} fill="none" stroke="#2dd4bf" strokeWidth="2.5" />
            {hist.map((h, i) => (
              <circle key={i} cx={(i / Math.max(1, hist.length - 1)) * 320}
                cy={110 - (h.pop / maxPop) * 96} r="2" fill="#f2c14e" />
            ))}
          </svg>
          <p className="mt-2 text-xs text-[var(--dim)]">
            {hist[0]?.year ?? 1} 年 → {hist[hist.length - 1]?.year ?? state.year} 年 · 每5年记录一次
          </p>
          <div className="mt-3 space-y-1 text-sm">
            {[...state.civs].sort((a, b) => b.peakPop - a.peakPop).map((c) => (
              <p key={c.id}><span className="mr-2 inline-block h-3 w-3 rounded-full" style={{ background: c.color }} />
                {c.name}：现 {fmt(c.pop)} / 巅峰 {fmt(c.peakPop)}{c.alive ? "" : "（已灭亡）"}</p>
            ))}
          </div>
        </div>
      )}

      {sub === "tech" && (
        <ol className="mt-4 space-y-2">
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            时代由科技、生产力、人口、经济、文化、制度六项综合判定，可倒退；
            详细评分见「国家」页的时代分布。
          </p>
          {ERAS.map((era, i) => (
            <li key={era} className="rounded-2xl border border-[var(--border)] p-3">
              <p className="font-bold">{i + 1}. {era}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">综合评分 ≥ {ERA_SCORE[i]}</span></p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {alive.filter((c) => (c.eraIdx ?? 0) === i).map((c) => (
                  <span key={c.id} className="rounded-full px-2.5 py-0.5 text-xs font-bold text-white" style={{ background: c.color }}>
                    {c.symbol} {c.name} · {(c.eraScore ?? 0).toFixed(0)}分
                  </span>
                ))}
                {alive.every((c) => (c.eraIdx ?? 0) !== i) && <span className="text-xs text-[var(--dim)]">暂无文明处于此时代</span>}
              </div>
            </li>
          ))}
          <li className="rounded-2xl border border-[var(--border)] p-3">
            <p className="font-bold">进阶科技（实践驱动）</p>
            <div className="mt-1.5 space-y-1">
              {ADV_TECH_DEFS.map((d) => {
                const holders = (state.tribes ?? []).filter((t) =>
                  t.alive && (t.advTechs?.[d.id]?.m ?? 0) >= 22);
                return (
                  <p key={d.id} className="text-sm">
                    <span className={holders.length ? "text-[var(--teal)]" : "text-[var(--dim)]"}>
                      {holders.length ? "◆" : "◇"} {d.name}
                    </span>
                    <span className="ml-2 text-xs text-[var(--dim)]">
                      {holders.length ? holders.map((t) => t.name).join("、") : "尚未被掌握"}
                    </span>
                  </p>
                );
              })}
            </div>
          </li>
          {alive.some((c) => c.special) && (
            <p className="text-sm text-[var(--accent)]">
              特殊路线：{alive.filter((c) => c.special).map((c) => `${c.name}·${c.special}`).join("、")}
            </p>
          )}
        </ol>
      )}

      {sub === "diplo" && (
        <div className="mt-4">
          <svg viewBox="0 0 320 240" className="w-full rounded-2xl bg-black/25" role="img" aria-label="国家外交关系图">
            {diploCivs.map((a, i) => diploCivs.slice(i + 1).map((b) => {
              const pa = nodePos(i, diploCivs.length), pb = nodePos(diploCivs.indexOf(b), diploCivs.length);
              const rel = relationOf(state, a.id, b.id);
              return <line key={`${a.id}-${b.id}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y}
                stroke={rel > 15 ? "#2ea86b" : rel < -15 ? "#e4572e" : "#5a7186"}
                strokeWidth={1 + Math.abs(rel) / 34} strokeDasharray={rel < -45 ? "5 4" : undefined} />;
            }))}
            {diploCivs.map((c, i) => {
              const p = nodePos(i, diploCivs.length);
              return (
                <g key={c.id}>
                  <circle cx={p.x} cy={p.y} r="17" fill={c.color} stroke="#fff" strokeWidth="1.5" />
                  <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fill="#fff">{c.symbol}</text>
                  <text x={p.x} y={p.y + 32} textAnchor="middle" fontSize="11" fill="#e8f1f8">{c.name}</text>
                </g>
              );
            })}
          </svg>
          <p className="mt-2 text-xs text-[var(--dim)]">绿线盟友/友好 · 灰线中立 · 红线紧张/敌对（虚线为战争边缘）
            {alive.length > diploCivs.length ? ` · 图中为人口最强的${diploCivs.length}个文明（共${alive.length}个存活）` : ""}</p>
        </div>
      )}

      {sub === "news" && (
        <div className="mt-4 rounded-2xl bg-[#f3ead2] p-4 text-[#2a2118]">
          <p className="text-center font-display text-2xl font-black tracking-widest">世界晨报</p>
          <p className="mt-1 border-y border-[#2a2118]/40 py-1 text-center text-xs">
            {state.name} · {state.year} 年{SEASONS[state.season]}季刊 · 全球人口 {fmt(alive.reduce((a, c) => a + c.pop, 0))}
          </p>
          {events.slice(0, 5).map((e, i) => (
            <article key={e.id} className="mt-3">
              <h3 className={i === 0 ? "font-display text-xl font-black" : "font-display text-base font-black"}>{e.title}</h3>
              <p className="text-sm leading-relaxed">{e.body}</p>
            </article>
          ))}
          <p className="mt-4 border-t border-[#2a2118]/40 pt-2 text-xs">
            造物主传说指数 {Math.round(state.creatorMyth)}% ——{" "}
            {state.creatorMyth > 60 ? "神殿遍布大陆，孩子们以造物主之名起誓。"
              : state.creatorMyth > 30 ? "关于天空之眼的歌谣正在各国流传。"
              : "篝火边的老人偶尔抬头，说星星在看着我们。"}
          </p>
        </div>
      )}

      {sub === "museum" && (
        <div className="mt-4 space-y-3">
          <h3 className="font-display font-black">文明博物馆</h3>
          {state.civs.filter((c) => !c.alive).map((c) => (
            <article key={c.id} className="rounded-2xl border border-[var(--border)] p-3 opacity-80">
              <p className="font-bold"><span style={{ color: c.color }}>{c.symbol}</span> {c.name}
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">{c.foundedYear}–{c.diedYear}年</span></p>
              <p className="text-sm text-[var(--dim)]">
                巅峰人口 {fmt(c.peakPop)} · 止步于{ERAS[c.eraIdx ?? 0]} · 遗留发明：{c.inventions.join("、") || "无"} ·
                {c.language}与{c.religion}仍在邻国歌谣中流传。
              </p>
            </article>
          ))}
          {state.civs.every((c) => c.alive) && <p className="text-sm text-[var(--dim)]">尚无文明灭亡，展厅虚位以待。</p>}
          <h3 className="pt-2 font-display font-black">已发现的秘密</h3>
          {state.discoveries.map((d) => <p key={d} className="text-sm">✦ {d}</p>)}
          {state.discoveries.length === 0 && <p className="text-sm text-[var(--dim)]">世界还藏着许多秘密，等待文明去发现……</p>}
          {state.ruins.filter((r) => r.discovered).map((r) => (
            <p key={r.id} className="text-sm">🏛 {r.name}（{r.kind}，{r.discoveredYear}年发现）</p>
          ))}
          {state.creatures.map((c) => <p key={c.id} className="text-sm">🐉 {c.name}栖息于 ({c.x}, {c.y})</p>)}
        </div>
      )}

      {sub === "god" && (
        <ol className="mt-4 space-y-2">
          {[...state.godLog].reverse().map((g, i) => (
            <li key={i} className="rounded-2xl border border-[var(--border)] p-3 text-sm">
              <span className="text-[var(--dim)]">{g.year} 年 · </span>{g.text}
            </li>
          ))}
          {state.godLog.length === 0 && <p className="text-sm text-[var(--dim)]">造物主尚未干预过这个世界。</p>}
        </ol>
      )}
    </div>
  );
}

function nodePos(i: number, n: number) {
  if (n === 1) return { x: 160, y: 110 };
  const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
  return { x: 160 + Math.cos(angle) * 104, y: 112 + Math.sin(angle) * 82 };
}

function GodPanel({ state, selectedId, onSelect, god, busy, hasTile }: {
  state: WorldState; selectedId: number | null; onSelect: (id: number) => void;
  god: (kind: GodKind, useTile?: boolean) => void; busy: boolean; hasTile: boolean;
}) {
  const alive = state.civs.filter((c) => c.alive);
  const actions: { kind: GodKind; label: string; desc: string; danger?: boolean; tile?: boolean }[] = [
    { kind: "bless", label: "🌧 丰收之雨", desc: "粮食与稳定大涨" },
    { kind: "miracle", label: "✨ 显现神迹", desc: "信仰与传说沸腾" },
    { kind: "grantTech", label: "💡 赐予知识", desc: "科技跃进，可能跨时代" },
    { kind: "grantWealth", label: "💰 赐下富矿", desc: "财富与粮食涌入" },
    { kind: "addPop", label: "👥 创造居民", desc: "新增约两成人口" },
    { kind: "peace", label: "🕊 撮合和平", desc: "与最近邻国结盟" },
    { kind: "war", label: "⚔️ 挑动战争", desc: "与最近邻国反目", danger: true },
    { kind: "plague", label: "🦠 降下瘟疫", desc: "人口锐减，信仰上升", danger: true },
    { kind: "quake", label: "🌋 大地撕裂", desc: "地震重创文明", danger: true },
    { kind: "meteor", label: "☄️ 陨星坠落", desc: "最沉重的神罚", danger: true },
    { kind: "createCiv", label: "🌱 创造新文明", desc: hasTile ? "在所选土地诞生" : "在宜居之地诞生", tile: true },
    { kind: "creature", label: "🐉 神造生物", desc: hasTile ? "出现在所选土地" : "出现在荒野", tile: true },
    { kind: "ruin", label: "🏛 埋下遗迹", desc: "等待后世发现", tile: true },
    { kind: "terraform", label: "⛰ 抬升地形", desc: hasTile ? "抬升所选土地" : "先在地图点击土地", tile: true },
  ];
  return (
    <div>
      <h2 className="font-display text-xl font-black">造物主面板</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        每一次干预都会被居民感知，化作传说、神话与信仰（当前传说指数 {Math.round(state.creatorMyth)}%）。
      </p>
      <p className="mt-4 text-sm font-bold">目标文明</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {alive.map((c) => (
          <button key={c.id} type="button" aria-label={`选择${c.name}为干预目标`} onClick={() => onSelect(c.id)}
            className={`rounded-full px-3 text-sm ${c.id === selectedId ? "font-bold text-white" : "border border-[var(--border)]"}`}
            style={c.id === selectedId ? { background: c.color } : undefined}>
            {c.symbol} {c.name}
          </button>
        ))}
        {alive.length === 0 && <p className="text-sm text-[var(--dim)]">没有存活文明，可先创造一个新文明。</p>}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        {actions.map((a) => (
          <button key={a.kind} type="button" aria-label={a.label} disabled={busy}
            onClick={() => god(a.kind, a.tile)}
            className={`rounded-2xl border p-3 text-left disabled:opacity-40 ${a.danger ? "border-red-400/40 bg-red-950/30" : "border-[var(--border)] bg-black/20"}`}>
            <span className="block font-bold">{a.label}</span>
            <span className="mt-0.5 block text-xs text-[var(--dim)]">{a.desc}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function WorldPanel({ data, state, onNew, onSwitch, onDeleteWorld, onSnapshot, onRestore, onDeleteSnap, onOffline }: {
  data: StateData; state: WorldState;
  onNew: (v: { name: string; seed: string; population: number; civCount: number }) => void;
  onSwitch: (id: number) => void; onDeleteWorld: (id: number) => void;
  onSnapshot: (name: string) => void; onRestore: (id: number) => void;
  onDeleteSnap: (id: number) => void; onOffline: (enabled: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [seed, setSeed] = useState("");
  const [population, setPopulation] = useState(1000);
  const [civCount, setCivCount] = useState(3);
  const [snapName, setSnapName] = useState("");
  const [formError, setFormError] = useState("");
  const inputCls = "w-full rounded-xl border border-[var(--border)] bg-black/30 px-3 py-2 text-sm";
  return (
    <div className="space-y-6">
      <section>
        <h2 className="font-display text-xl font-black">世界与存档</h2>
        <label className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] p-3 text-sm">
          <span>离线 / 后台自动演化
            <span className="block text-xs text-[var(--dim)]">
              每10分钟后台推进约1年（每2.5分钟1季）；重新打开时按离开时长补算并生成简报，单次最多补算60年。暂停期间不累积。
            </span>
            <span className="mt-1 block text-xs">
              {state.offlineEnabled
                ? state.lastAutoAt
                  ? <>上次自动演化：{new Date(state.lastAutoAt).toLocaleString("zh-CN")}，
                      推进了{state.lastAutoSeasons < 4 ? `${state.lastAutoSeasons}个季节` : `${(state.lastAutoSeasons / 4).toFixed(state.lastAutoSeasons % 4 ? 1 : 0)}年`}
                      {state.lastAutoLabel ? `（${state.lastAutoLabel}）` : ""}</>
                  : "自动演化已开启，世界会在你离开后继续生长。"
                : "自动演化已暂停：世界将停在当前年份等你回来。"}
            </span>
          </span>
          <input type="checkbox" aria-label="离线演化开关" checked={state.offlineEnabled}
            onChange={(e) => onOffline(e.target.checked)} className="h-6 w-6 shrink-0 accent-[#f2c14e]" />
        </label>
        <div className="mt-3 space-y-2">
          {data.worlds.map((w) => (
            <div key={w.id} className={`flex items-center gap-2 rounded-2xl border p-3 ${w.active ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{w.name}{w.active ? "（当前）" : ""}</p>
                <p className="text-xs text-[var(--dim)]">{w.year} 年 · 人口 {fmt(w.pop)} · 种子 {w.seed}</p>
              </div>
              {!w.active && (
                <button type="button" aria-label={`切换到${w.name}`} onClick={() => onSwitch(w.id)}
                  className="rounded-full bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]">进入</button>
              )}
              <button type="button" aria-label={`删除世界${w.name}`} onClick={() => onDeleteWorld(w.id)}
                className="rounded-full border border-red-400/40 px-3 text-xs text-red-300">删除</button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h3 className="font-display text-lg font-black">世界快照</h3>
        <div className="mt-2 flex gap-2">
          <input aria-label="快照名称" placeholder={`如：${state.year}年黄金年代`} value={snapName}
            onChange={(e) => setSnapName(e.target.value)} className={inputCls} {...FIELDS.saveSnapshot.name} />
          <button type="button" aria-label="保存快照"
            onClick={() => { onSnapshot(snapName.trim() || `${state.year}年快照`); setSnapName(""); }}
            className="shrink-0 rounded-xl bg-[var(--teal)] px-4 text-sm font-bold text-[#04211c]">保存</button>
        </div>
        <div className="mt-2 space-y-2">
          {data.snapshots.map((s) => (
            <div key={s.id} className="flex items-center gap-2 rounded-2xl border border-[var(--border)] p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{s.name}</p>
                <p className="text-xs text-[var(--dim)]">
                  {s.kind === "auto" ? "自动备份" : "手动快照"} · {s.year} 年
                  {s.seasonCount != null ? `（累计${s.seasonCount}季）` : ""}
                  · {new Date(s.createdAt).toLocaleString("zh-CN")}
                </p>
              </div>
              <button type="button" aria-label={`回溯到快照${s.name}`} onClick={() => onRestore(s.id)}
                className="rounded-full border border-[var(--border)] px-3 text-xs">回溯</button>
              <button type="button" aria-label={`删除快照${s.name}`} onClick={() => onDeleteSnap(s.id)}
                className="rounded-full border border-red-400/40 px-3 text-xs text-red-300">删除</button>
            </div>
          ))}
          {data.snapshots.length === 0 && <p className="text-sm text-[var(--dim)]">暂无快照。重要时刻记得存档，可回溯历史。</p>}
        </div>
      </section>

      <section>
        <h3 className="font-display text-lg font-black">重新创世</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">生成一颗全新的星球（旧世界保留，可随时切换回来）。</p>
        <div className="mt-3 space-y-2">
          <input aria-label="新世界名称" placeholder="星球名称，如：黎明星" value={name}
            onChange={(e) => setName(e.target.value)} className={inputCls} {...FIELDS.newWorld.name} />
          <div className="flex gap-2">
            <input aria-label="世界种子" placeholder="世界种子（决定地形）" value={seed}
              onChange={(e) => setSeed(e.target.value)} className={inputCls} {...FIELDS.newWorld.seed} />
            <button type="button" aria-label="随机种子"
              onClick={() => setSeed(`seed-${Math.floor(Math.random() * 900000 + 100000)}`)}
              className="shrink-0 rounded-xl border border-[var(--border)] px-3 text-sm">🎲 随机</button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-[var(--dim)]">初始人口
              <input aria-label="初始人口" value={population} {...FIELDS.newWorld.population}
                onChange={(e) => setPopulation(Number(e.target.value))} className={`${inputCls} mt-1`} />
            </label>
            <label className="text-xs text-[var(--dim)]">原始文明数（1–32）
              <input aria-label="原始文明数" value={civCount} {...FIELDS.newWorld.civCount}
                onChange={(e) => setCivCount(Number(e.target.value))} className={`${inputCls} mt-1`} />
            </label>
          </div>
          <p className="text-xs text-[var(--dim)]">
            初始人口会精确分配给各文明，合计严格等于设定值。创世之后，部落分裂、迁徙与独立
            还会自然诞生更多文明——总数不受创世数量限制。
          </p>
          {Number.isInteger(population) && Number.isInteger(civCount) &&
            population >= 100 && population <= 20000 &&
            civCount >= 1 && civCount <= 32 && (
            <p className={`text-xs ${population / civCount < 24
              ? "text-[var(--accent)]" : "text-[var(--dim)]"}`} role="status">
              平均每个文明约 {Math.floor(population / civCount)} 人。
              {population / civCount < 24
                ? `低于约24人的生存线，文明可能很快因饥饿与近亲衰退而消亡；建议把初始人口提高到至少 ${civCount * 24}，或把文明数降到 ${Math.max(1, Math.floor(population / 24))} 个以内。仍可按当前参数创世。`
                : "人口规模可以支撑文明存活与繁衍。"}
            </p>
          )}
          {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
          <button type="button" aria-label="创建新世界"
            onClick={() => {
              if (!name.trim()) { setFormError("请先给新星球起个名字。"); return; }
              if (!Number.isInteger(population) || population < 100 || population > 20000) {
                setFormError("初始人口必须是 100–20000 的整数，不会替你悄悄改数。"); return;
              }
              if (!Number.isInteger(civCount) || civCount < 1 || civCount > 32) {
                setFormError("原始文明数必须是 1–32 的整数。"); return;
              }
              if (population < civCount) {
                setFormError("初始人口不能少于文明数，每个文明至少要分到1人。"); return;
              }
              setFormError("");
              onNew({
                name: name.trim(),
                seed: seed.trim() || `seed-${Math.floor(Math.random() * 900000 + 100000)}`,
                population, civCount,
              });
            }}
            className="w-full rounded-xl bg-[var(--accent)] py-2.5 font-bold text-[var(--on-accent)]">
            ✦ 创世
          </button>
        </div>
      </section>
    </div>
  );
}
