import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gte, like, lte, or, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  advance, advanceSeasons, appendBriefingEvents, briefingFrom, createWorld,
  ensureResidentLayer, ensureStats, godAction, startBriefingReport,
  totalPop, validateCreation, type GodKind, type WorldState,
} from "./sim";
import {
  REV_CONFLICT, checksumState, flushArchiveBatch, saveWorldState,
  type TaskRecord,
} from "./persistence";
import {
  auditWorld, buildObservatory, type ObservatoryData,
} from "./diagnostics";

// Auto-evolution rate: one game season per 2.5 real minutes (1 year per
// 10 minutes, 144 years/day). The 10-minute background job, the legacy
// daily job and the reopen catch-up all advance from the same `lastAdvancedAt` watermark in
// the world state, so each stretch of real time is simulated exactly once.
// A single catch-up is capped at 60 years so a long absence stays readable
// (and bounded in compute); the watermark then jumps to now.
const AUTO_SEASON_MS = 2.5 * 60 * 1000; // 1 year per 10 real minutes
const AUTO_MAX_SEASONS = 240; // 60 years per catch-up, however long the absence
// One action never simulates more than this many seasons (5 years): a long
// absence or a +100年 click is split into bounded chunks the client (or the
// next background run) continues, so no single request runs long enough to
// be rejected as "busy" while holding the world lock.
const CHUNK_MAX_SEASONS = 20;

function fmtSeasons(seasons: number): string {
  if (seasons < 4) return `${seasons}个季节`;
  const years = seasons / 4;
  return `${Number.isInteger(years) ? years : years.toFixed(1)}年`;
}

/** Seasons of real time still waiting to be caught up (0 when paused).
 *  Capped at AUTO_MAX_SEASONS: absence beyond the cap is discarded, exactly
 *  as the old single-shot catch-up discarded it. */
export function autoRemaining(state: WorldState, now: number): number {
  if (!state.offlineEnabled) return 0;
  const elapsed = Math.floor((now - state.lastAdvancedAt) / AUTO_SEASON_MS);
  return Math.max(0, Math.min(elapsed, AUTO_MAX_SEASONS));
}

/** Advance the world for real time elapsed since the watermark, at most
 *  `chunkCap` seasons in this call. Any remainder stays behind the
 *  watermark for the next chunk / background run, so chunking neither
 *  loses nor repeats time. Returns seasons advanced. */
export function autoAdvance(
  state: WorldState, now: number, label: string,
  chunkCap: number = CHUNK_MAX_SEASONS,
): number {
  if (!state.offlineEnabled) {
    state.lastAdvancedAt = now; // paused time never accumulates
    return 0;
  }
  const elapsed = Math.floor((now - state.lastAdvancedAt) / AUTO_SEASON_MS);
  if (elapsed < 1) return 0;
  const seasons = Math.min(elapsed, AUTO_MAX_SEASONS, chunkCap);
  const fromYear = state.year;
  // One report accumulates across every chunk of this catch-up: events
  // are captured by id, so same-year events survive and later chunks
  // append instead of overwriting the briefing.
  if (!state.briefingReport) {
    state.briefingReport = startBriefingReport(state, label);
  }
  const report = state.briefingReport;
  const cursor = report.eventIds.length
    ? Math.max(...report.eventIds)
    : state.nextId - 1;
  advanceSeasons(state, seasons);
  report.seasons += seasons;
  appendBriefingEvents(state, report, cursor);
  // Move the watermark past what was simulated; if the absence exceeded
  // the 60-year cap, also jump it to (now - cap) so the excess is dropped
  // once, up front, instead of being re-offered to every later chunk.
  state.lastAdvancedAt = Math.max(
    state.lastAdvancedAt + seasons * AUTO_SEASON_MS,
    now - (AUTO_MAX_SEASONS - seasons) * AUTO_SEASON_MS,
  );
  if (seasons >= elapsed) state.lastAdvancedAt = Math.min(state.lastAdvancedAt, now);
  state.lastAutoAt = now;
  state.lastAutoSeasons = seasons;
  state.lastAutoLabel = label;
  const remaining = autoRemaining(state, now);
  const totalSeasons = report.seasons;
  state.briefing = briefingFrom(state, report.fromYear,
    `${report.label}（自动推进${fmtSeasons(totalSeasons)}${elapsed > AUTO_MAX_SEASONS ? `，已达单次补算上限${AUTO_MAX_SEASONS / 4}年` : ""}${remaining > 0 ? `，还剩约${fmtSeasons(remaining)}正在继续补算` : ""}）`,
    report);
  if (remaining === 0) state.briefingReport = null; // report complete
  void fromYear;
  return seasons;
}

/** Manual play / intervention counts as "caught up to now", so the
 *  background job never re-simulates time the creator spent in-world. */
function markPresent(state: WorldState) {
  const now = Date.now();
  state.lastSeenAt = now;
  state.lastAdvancedAt = now;
}

/** Manual play/intervention while offline time is still waiting to be
 *  caught up must not erase that backlog: only reset the watermark when
 *  it is already current (<1 season behind). The backlog stays for the
 *  catch-up chunks / background job to simulate on top. */
function markPresentPreservingBacklog(state: WorldState) {
  const now = Date.now();
  state.lastSeenAt = now;
  if (now - state.lastAdvancedAt < AUTO_SEASON_MS) state.lastAdvancedAt = now;
}

const autoResponse = z.object({
  advanced: z.boolean(), seasons: z.number(), years: z.number(),
  year: z.number(), briefing: z.string().nullable(),
});
type AutoResponse = z.infer<typeof autoResponse>;

type AdvanceJob = NonNullable<WorldState["advanceJob"]>;

const jobOut = z.object({
  id: z.string(), totalSeasons: z.number(), doneSeasons: z.number(),
  remainingSeasons: z.number(),
  status: z.enum(["running", "paused", "done", "cancelled"]),
  startedYear: z.number(), year: z.number(), season: z.number(),
});
type JobOut = z.infer<typeof jobOut>;

function jobView(state: WorldState, job: AdvanceJob): JobOut {
  return {
    id: job.id, totalSeasons: job.totalSeasons, doneSeasons: job.doneSeasons,
    remainingSeasons: Math.max(0, job.totalSeasons - job.doneSeasons),
    status: job.status, startedYear: job.startedYear,
    year: state.year, season: state.season,
  };
}

/** Apply one bounded chunk of the persisted manual-advance job. The
 *  chunk is capped by the job's remaining seasons on the server, so
 *  concurrent drivers (page loop + background job) can never overshoot
 *  the requested total; the token makes a retried chunk a no-op. */
export function applyJobChunk(
  state: WorldState, maxSeasons: number, token: string | null,
): { applied: number; duplicate: boolean } {
  const job = state.advanceJob;
  if (!job || job.status !== "running") return { applied: 0, duplicate: false };
  if (token != null && (job.lastToken === token ||
      (job.recentTokens ?? []).includes(token))) {
    return { applied: 0, duplicate: true };
  }
  const n = Math.min(maxSeasons, job.totalSeasons - job.doneSeasons);
  if (n <= 0) { job.status = "done"; return { applied: 0, duplicate: false }; }
  advanceSeasons(state, n);
  job.doneSeasons += n;
  if (token != null) {
    job.lastToken = token;
    job.recentTokens = [...(job.recentTokens ?? []), token].slice(-64);
  }
  if (job.doneSeasons >= job.totalSeasons) job.status = "done";
  markPresentPreservingBacklog(state);
  return { applied: n, duplicate: false };
}

async function runAutoEvolution(ctx: Ctx, label: string): Promise<AutoResponse> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { active } = await loadActive(ctx);
    const state = parseState(active);
    // A persisted manual-advance job (+100年…) keeps progressing in the
    // background even if the page was refreshed or closed mid-wait.
    const jobSeasons = applyJobChunk(state, CHUNK_MAX_SEASONS,
      `bg-${Date.now().toString(36)}-${attempt}`).applied;
    const jobStillRunning = state.advanceJob?.status === "running";
    const autoFromYear = state.year;
    const autoSeasons = autoAdvance(state, Date.now(), label);
    const seasons = jobSeasons + autoSeasons;
    if (seasons === 0) {
      // Nothing to simulate (paused, or <1 season elapsed): do not rewrite
      // the multi-MB save or invalidate open clients. Paused time still
      // never accumulates — setOffline resets the watermark on re-enable.
      return { advanced: false, seasons: 0, years: 0, year: state.year, briefing: null };
    }
    try {
      // While a manual job is still running, do not invalidate open
      // clients: the invalidation refetched the whole world and looked
      // like a page refresh mid-advance. The page loop refreshes itself
      // when the job completes; a background completion invalidates so
      // an open page shows the finished notice.
      const tasks: TaskRecord[] = [];
      if (state.advanceJob) {
        tasks.push({
          id: state.advanceJob.id, kind: "manual",
          totalSeasons: state.advanceJob.totalSeasons,
          doneSeasons: state.advanceJob.doneSeasons,
          status: state.advanceJob.status,
          lastToken: state.advanceJob.lastToken,
          startedYear: state.advanceJob.startedYear,
          startedSeasonCount: state.advanceJob.startedSeasonCount ?? null,
        });
      }
      if (autoSeasons > 0) {
        tasks.push({
          id: `auto-${active.id}-${state.seasonCount - autoSeasons}`,
          kind: label.includes("离线") ? "catchup" : "auto",
          totalSeasons: autoSeasons, doneSeasons: autoSeasons,
          status: "done", lastToken: null,
          startedYear: autoFromYear,
          startedSeasonCount: state.seasonCount - autoSeasons,
        });
      }
      await saveState(ctx, active.id, state, active.rev,
        { invalidate: !jobStillRunning, tasks });
      await maybeAutoBackup(ctx, active.id, state);
    } catch (e) {
      // another writer advanced first; the shared watermark means a
      // reload simply finds less (or no) time left to simulate
      if (e instanceof Error && e.message === REV_CONFLICT) continue;
      throw e;
    }
    return {
      advanced: true, seasons, years: seasons / 4,
      year: state.year, briefing: state.briefing,
    };
  }
  throw new Error(REV_CONFLICT);
}

const worldOut = z.object({
  id: z.number(), name: z.string(), seed: z.string(), state: z.string(),
});
const stateResponse = z.object({
  world: worldOut,
  worlds: z.array(z.object({
    id: z.number(), name: z.string(), seed: z.string(), year: z.number(),
    pop: z.number(), active: z.boolean(),
  })),
  snapshots: z.array(z.object({
    id: z.number(), name: z.string(), year: z.number(), createdAt: z.string(),
    kind: z.string(), seasonCount: z.number().nullable(),
  })),
  notice: z.string().nullable(),
});

type StateResponse = z.infer<typeof stateResponse>;

async function loadActive(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  let rows = await db.select().from(schema.worlds).orderBy(asc(schema.worlds.id));
  if (rows.length === 0) {
    const state = createWorld("起源星", `起源星-${Math.floor(Math.random() * 900000 + 100000)}`, 1000, 3);
    await db.insert(schema.worlds).values({
      name: state.name, seed: state.seed, state: JSON.stringify(state), isActive: 1,
    });
    rows = await db.select().from(schema.worlds).orderBy(asc(schema.worlds.id));
  }
  const active = rows.find((r) => r.isActive === 1) ?? rows[0];
  if (!active) throw new Error("世界不存在");
  return { db, rows, active };
}

async function buildResponse(ctx: Ctx, notice: string | null = null): Promise<StateResponse> {
  const { db, rows, active } = await loadActive(ctx);
  const snaps = await db.select().from(schema.snapshots)
    .where(eq(schema.snapshots.worldId, active.id))
    .orderBy(desc(schema.snapshots.id));
  return {
    world: { id: active.id, name: active.name, seed: active.seed, state: active.state },
    // summary columns maintained by every save: listing worlds no
    // longer parses every multi-MB save (fallback parses legacy rows)
    worlds: rows.map((r) => {
      let year = r.year ?? 1, pop = r.pop ?? 0;
      if (r.year == null || r.pop == null) {
        try {
          const s = JSON.parse(r.state) as WorldState;
          year = s.year; pop = totalPop(s);
        } catch { /* keep defaults */ }
      }
      return { id: r.id, name: r.name, seed: r.seed, year, pop, active: r.id === active.id };
    }),
    snapshots: snaps.map((s) => ({
      id: s.id, name: s.name, year: s.year, createdAt: s.createdAt.toISOString(),
      kind: s.kind ?? "manual", seasonCount: s.seasonCount ?? null,
    })),
    notice,
  };
}

function parseStateInfo(active: { state: string }): { state: WorldState; migrated: boolean } {
  const state = JSON.parse(active.state) as WorldState;
  const migrated = ensureResidentLayer(state); // old saves gain layers in place
  return { state, migrated };
}

function parseState(active: { state: string }): WorldState {
  return parseStateInfo(active).state;
}

// Serialize every mutating action in this process: background
// auto-evolution, reopen catch-up and manual play can never interleave
// a load/simulate/save cycle. The `rev` optimistic check below covers
// writers in other processes.
let lockChain: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lockChain.then(fn, fn);
  lockChain = run.then(() => undefined, () => undefined);
  return run;
}

async function ensureBranchRow(ctx: Ctx, worldId: number, branchId: string) {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.historyBranches)
    .values({ worldId, branchId, parentBranchId: null, forkYear: 0 })
    .onConflictDoNothing();
}

/** Save world + pending archive + branch + task record in ONE database
 *  transaction (see persistence.ts). A revision conflict or any failure
 *  rolls everything back — the archive can never contain events from a
 *  save that did not land, and vice versa. */
async function saveState(
  ctx: Ctx, worldId: number, state: WorldState, expectedRev?: number,
  opts?: {
    invalidate?: boolean;
    task?: TaskRecord | null;
    tasks?: TaskRecord[];
    branch?: {
      branchId: string; parentBranchId: string | null; forkYear: number;
      forkSeasonCount: number | null; forkEventSeq: number | null;
    };
    extraArchive?: { branchId: string; entries: WorldState["pendingArchive"] };
  },
) {
  const db = ctx.db<typeof schema>();
  await saveWorldState(db, worldId, state, expectedRev, opts);
  // Intermediate chunks of a longer advance skip invalidation: open clients
  // would otherwise refetch the whole multi-MB world after every chunk and
  // queue behind the very advance they are watching. The final chunk (and
  // every ordinary mutation) still invalidates.
  if (opts?.invalidate !== false) ctx.invalidateQueries();
}

const AUTO_BACKUP_EVERY_YEARS = 50;
const AUTO_BACKUP_KEEP = 3;

/** Rolling auto-backup: every 50 game years (or when none exists) the
 *  current saved state is snapshotted for integrity recovery; only the
 *  newest few are kept. Runs after a successful save, never blocks it. */
async function maybeAutoBackup(
  ctx: Ctx, worldId: number, state: WorldState,
): Promise<boolean> {
  try {
    const db = ctx.db<typeof schema>();
    const autos = await db.select({
      id: schema.snapshots.id, year: schema.snapshots.year,
    }).from(schema.snapshots)
      .where(and(eq(schema.snapshots.worldId, worldId),
        eq(schema.snapshots.kind, "auto")))
      .orderBy(desc(schema.snapshots.id));
    const latest = autos[0];
    if (latest && state.year - latest.year < AUTO_BACKUP_EVERY_YEARS) {
      return false;
    }
    const json = JSON.stringify(state);
    await db.insert(schema.snapshots).values({
      worldId, name: `自动备份 · ${state.year}年`, year: state.year,
      state: json, kind: "auto", seasonCount: state.seasonCount,
      checksum: checksumState(json),
    });
    const stale = autos.slice(AUTO_BACKUP_KEEP - 1);
    for (const old of stale) {
      await db.delete(schema.snapshots)
        .where(eq(schema.snapshots.id, old.id));
    }
    return true;
  } catch {
    return false; // backup failure must never break evolution
  }
}

/** Integrity check of a stored world row: checksum (when present),
 *  JSON parse, and the conservation audit. */
function verifyStoredState(row: {
  state: string; checksum?: string | null;
}): {
  checksumOk: boolean | null; parseOk: boolean;
  state: WorldState | null; error: string | null;
} {
  const checksumOk = row.checksum
    ? checksumState(row.state) === row.checksum
    : null;
  try {
    const state = JSON.parse(row.state) as WorldState;
    ensureResidentLayer(state);
    return { checksumOk, parseOk: true, state, error: null };
  } catch (e) {
    return {
      checksumOk, parseOk: false, state: null,
      error: e instanceof Error ? e.message : "存档解析失败",
    };
  }
}

/** Restore the newest parseable snapshot of this world as a new
 *  history branch. Returns a notice, or null when no snapshot works. */
async function recoverFromSnapshots(
  ctx: Ctx, worldId: number, expectedRev: number,
): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const snaps = await db.select().from(schema.snapshots)
    .where(eq(schema.snapshots.worldId, worldId))
    .orderBy(desc(schema.snapshots.id));
  for (const snap of snaps) {
    const verified = verifyStoredState(snap);
    if (!verified.parseOk || !verified.state) continue;
    const state = verified.state;
    const parentBranch = state.branchId || "main";
    const pending = state.pendingArchive ?? [];
    const newBranch = `b${Date.now().toString(36)}-${snap.id}-r`;
    state.branchId = newBranch;
    state.advanceJob = null;
    state.briefingReport = null;
    markPresent(state);
    await saveState(ctx, worldId, state, expectedRev, {
      branch: {
        branchId: newBranch, parentBranchId: parentBranch,
        forkYear: snap.year,
        forkSeasonCount: snap.seasonCount ?? state.seasonCount,
        forkEventSeq: state.nextId - 1,
      },
      extraArchive: { branchId: parentBranch, entries: pending },
    });
    return `检测到当前存档损坏，已自动从快照「${snap.name}」（${snap.year}年）恢复，历史自此分叉。`;
  }
  return null;
}

const RawActions = {
  getState: defineAction({
    description: "读取当前世界（首次打开时创建起源星：1000人、3个原始文明），并按离开时长补算离线演化（每10分钟1年、每2.5分钟1季，单次最多补算60年）、生成简报。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      // Read-mostly: only persist when this open actually simulated time
      // (first catch-up chunk) or migrated an old save. The old behaviour
      // rewrote the whole save and invalidated queries on every load,
      // which made the client refetch getState, which saved and
      // invalidated again — a self-sustaining request loop that kept the
      // world lock busy and surfaced as "The app is busy right now".
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        // integrity: a corrupt active save recovers from the newest
        // parseable snapshot instead of failing the whole page
        const verified = verifyStoredState(active);
        if (!verified.parseOk || !verified.state) {
          const recovered = await recoverFromSnapshots(ctx, active.id, active.rev);
          if (recovered) return buildResponse(ctx, recovered);
          throw new Error("当前世界存档已损坏且没有可用的快照备份，无法自动恢复。");
        }
        const { state, migrated } = parseStateInfo(active);
        const now = Date.now();
        const awayMin = Math.max(0, Math.round((now - state.lastAdvancedAt) / 60000));
        const awayText = awayMin >= 2880 ? `约${Math.round(awayMin / 1440)}天`
          : awayMin >= 120 ? `约${Math.round(awayMin / 60)}小时`
          : `约${awayMin}分钟`;
        // Reopen catch-up from the shared watermark, one bounded chunk;
        // the client continues with catchUpChunk while time remains.
        // While a persisted manual-advance job is running, leave the
        // backlog untouched: the page resumes the job first, then
        // catch-up runs — interleaving them refreshed the page mid-wait.
        const seasons = state.advanceJob?.status === "running" ? 0
          : autoAdvance(state, now, `离线演化简报（你离开了${awayText}）`);
        if (seasons === 0 && !migrated) {
          await maybeAutoBackup(ctx, active.id, state);
          return buildResponse(ctx);
        }
        state.lastSeenAt = now;
        try {
          await saveState(ctx, active.id, state, active.rev);
          await maybeAutoBackup(ctx, active.id, state);
        } catch (e) {
          // Background evolution won the race; reload and re-read (the
          // watermark it advanced means nothing is simulated twice).
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return buildResponse(ctx);
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  tick: defineAction({
    description: "推进世界时间若干年：居民按季节自主劳动、繁衍、发明，部落与文明随之兴衰。",
    request: z.object({ years: z.number().int().min(1).max(500) }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      advance(state, args.years);
      markPresentPreservingBacklog(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx);
    },
  }),

  step: defineAction({
    description: "按季节推进世界（1季=居民完成一轮自主决策、劳动、生育与学习），支持暂停/正常/加速观察。",
    request: z.object({ seasons: z.number().int().min(1).max(400) }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      advanceSeasons(state, args.seasons);
      markPresentPreservingBacklog(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx);
    },
  }),

  advanceChunk: defineAction({
    description: "分片推进世界（每片最多20季/5年）：长推进由客户端连续调用并显示进度；token幂等，繁忙或超时后用同一token重试不会重复推进；与后台自动演化并发时自动排队重试，不丢推进、不覆盖存档。",
    request: z.object({
      worldId: z.number().int(),
      seasons: z.number().int().min(1).max(CHUNK_MAX_SEASONS),
      token: z.string().trim().min(8).max(80),
      final: z.boolean().default(false),
    }),
    response: z.object({
      year: z.number(), season: z.number(), pop: z.number(),
      applied: z.boolean(), duplicate: z.boolean(),
    }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        if (active.id !== args.worldId) {
          throw new Error("世界已切换，本次推进已停止，已推进的部分已保存。");
        }
        const state = parseState(active);
        if (state.lastAdvanceToken === args.token ||
            (state.recentAdvanceTokens ?? []).includes(args.token)) {
          // This chunk already committed (its response was lost to a
          // busy/timeout): report success without simulating it again.
          return {
            year: state.year, season: state.season, pop: totalPop(state),
            applied: false, duplicate: true,
          };
        }
        advanceSeasons(state, args.seasons);
        state.lastAdvanceToken = args.token;
        state.recentAdvanceTokens =
          [...(state.recentAdvanceTokens ?? []), args.token].slice(-64);
        markPresentPreservingBacklog(state);
        try {
          await saveState(ctx, active.id, state, active.rev,
            { invalidate: args.final });
        } catch (e) {
          // A background/manual writer committed first: reload — if it was
          // this very chunk the token check above dedupes, otherwise the
          // chunk is applied on top of the newer save, never over it.
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return {
          year: state.year, season: state.season, pop: totalPop(state),
          applied: true, duplicate: false,
        };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  startAdvance: defineAction({
    description: "开始（或追加）一个持久化的手动推进任务（+1季/+10年/+100年）：总季数与已推进季数落库保存，页面刷新、退出重进后自动续跑到满额；已有任务运行时追加到同一任务，不重复不丢失。",
    request: z.object({
      worldId: z.number().int(),
      seasons: z.number().int().min(1).max(4000),
    }),
    response: z.object({ job: jobOut }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        if (active.id !== args.worldId) {
          throw new Error("世界已切换，本次推进已停止，已推进的部分已保存。");
        }
        const state = parseState(active);
        const existing = state.advanceJob;
        let job: AdvanceJob;
        if (existing?.status === "running" || existing?.status === "paused") {
          existing.totalSeasons += args.seasons;
          existing.status = "running"; // clicking advance resumes a paused job
          job = existing;
        } else {
          job = {
            id: `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
            totalSeasons: args.seasons, doneSeasons: 0,
            status: "running", lastToken: null, startedYear: state.year,
            startedSeasonCount: state.seasonCount, recentTokens: [],
            kind: "manual",
          };
          state.advanceJob = job;
        }
        markPresentPreservingBacklog(state);
        try {
          await saveState(ctx, active.id, state, active.rev, { invalidate: false });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { job: jobView(state, job) };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  advanceJobChunk: defineAction({
    description: "推进持久化任务一小片（最多20季/5年）：服务端按任务剩余季数封顶，token幂等，刷新或繁忙重试不会重复推进也不会超过目标总季数；任务完成时返回status=done。",
    request: z.object({
      jobId: z.string().trim().min(4).max(80),
      seasons: z.number().int().min(1).max(CHUNK_MAX_SEASONS),
      token: z.string().trim().min(8).max(80),
    }),
    response: z.object({
      job: jobOut.nullable(), appliedSeasons: z.number(), duplicate: z.boolean(),
    }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const job = state.advanceJob;
        if (!job || job.id !== args.jobId) {
          // Job was cancelled/replaced or belongs to another world:
          // report current truth instead of advancing anything.
          return {
            job: job ? jobView(state, job) : null,
            appliedSeasons: 0, duplicate: false,
          };
        }
        if (job.status !== "running") {
          return { job: jobView(state, job), appliedSeasons: 0, duplicate: false };
        }
        const { applied, duplicate } = applyJobChunk(state, args.seasons, args.token);
        if (applied === 0) {
          return { job: jobView(state, job), appliedSeasons: 0, duplicate };
        }
        try {
          await saveState(ctx, active.id, state, active.rev,
            { invalidate: state.advanceJob?.status === "done" });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { job: jobView(state, job), appliedSeasons: applied, duplicate: false };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  cancelAdvance: defineAction({
    description: "取消正在运行的持久化推进任务：已推进的部分保留，剩余季数放弃，刷新页面不会让它复活。",
    request: z.object({ jobId: z.string().trim().min(4).max(80) }),
    response: z.object({ job: jobOut.nullable() }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const job = state.advanceJob;
        if (!job || job.id !== args.jobId ||
            (job.status !== "running" && job.status !== "paused")) {
          return { job: job ? jobView(state, job) : null };
        }
        job.status = "cancelled";
        try {
          await saveState(ctx, active.id, state, active.rev, { invalidate: false });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { job: jobView(state, job) };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  pauseAdvance: defineAction({
    description: "暂停持久化推进任务：已推进部分保留，剩余季数冻结，刷新或后台演化都不会继续推进，直到手动恢复。",
    request: z.object({ jobId: z.string().trim().min(4).max(80) }),
    response: z.object({ job: jobOut.nullable() }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const job = state.advanceJob;
        if (!job || job.id !== args.jobId || job.status !== "running") {
          return { job: job ? jobView(state, job) : null };
        }
        job.status = "paused";
        try {
          await saveState(ctx, active.id, state, active.rev, { invalidate: false });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { job: jobView(state, job) };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  resumeAdvance: defineAction({
    description: "恢复已暂停的持久化推进任务，从冻结的进度继续推进到满额。",
    request: z.object({ jobId: z.string().trim().min(4).max(80) }),
    response: z.object({ job: jobOut.nullable() }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const job = state.advanceJob;
        if (!job || job.id !== args.jobId || job.status !== "paused") {
          return { job: job ? jobView(state, job) : null };
        }
        job.status = "running";
        markPresentPreservingBacklog(state);
        try {
          await saveState(ctx, active.id, state, active.rev, { invalidate: false });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { job: jobView(state, job) };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  ackAdvance: defineAction({
    description: "确认已看到推进任务的完成/取消提示并清除任务记录。",
    request: z.object({ jobId: z.string().trim().min(4).max(80) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const job = state.advanceJob;
        if (!job || job.id !== args.jobId || job.status === "running") {
          return { ok: false };
        }
        state.advanceJob = null;
        try {
          await saveState(ctx, active.id, state, active.rev, { invalidate: false });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return { ok: true };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  catchUpChunk: defineAction({
    description: "继续补算离线/后台演化一小片（最多20季/5年）：按共享水位线推进，重复调用不会重复计算同一段时间；返回还剩多少季待补算，客户端循环调用直至补完。",
    request: z.object({ final: z.boolean().default(false) }),
    response: z.object({
      advancedSeasons: z.number(), remainingSeasons: z.number(),
      year: z.number(), season: z.number(), briefing: z.string().nullable(),
    }),
    async handler(ctx, args) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { active } = await loadActive(ctx);
        const state = parseState(active);
        const now = Date.now();
        // Manual-advance job first; catch-up resumes after it completes.
        const seasons = state.advanceJob?.status === "running" ? 0
          : autoAdvance(state, now, "离线演化简报（你不在时世界继续生长）");
        const remaining = autoRemaining(state, now);
        if (seasons === 0) {
          return {
            advancedSeasons: 0, remainingSeasons: remaining,
            year: state.year, season: state.season, briefing: state.briefing,
          };
        }
        state.lastSeenAt = now;
        try {
          await saveState(ctx, active.id, state, active.rev,
            { invalidate: args.final || remaining === 0 });
        } catch (e) {
          if (e instanceof Error && e.message === REV_CONFLICT) continue;
          throw e;
        }
        return {
          advancedSeasons: seasons, remainingSeasons: remaining,
          year: state.year, season: state.season, briefing: state.briefing,
        };
      }
      throw new Error(REV_CONFLICT);
    },
  }),

  god: defineAction({
    description: "造物主干预：赐福、灾难、赐予科技/资源/人口、神迹、外交影响、创造文明/生物/遗迹、改造地形。",
    request: z.object({
      kind: z.enum(["bless", "plague", "meteor", "quake", "grantTech", "grantWealth",
        "addPop", "miracle", "peace", "war", "createCiv", "creature", "ruin", "terraform"]),
      civId: z.number().int().nullable().default(null),
      x: z.number().int().min(0).max(200).nullable().default(null),
      y: z.number().int().min(0).max(200).nullable().default(null),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      const text = godAction(state, args.kind as GodKind, args.civId, args.x, args.y);
      markPresentPreservingBacklog(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx, text);
    },
  }),

  newWorld: defineAction({
    description: "重新创世：用自定义名称、种子、初始人口与文明数（1–32个原始文明，人口严格按设定分配，之后还会自然分裂出更多）生成一颗新星球并切换过去；人均过低时会明确提示生存风险。",
    request: z.object({
      name: z.string().trim().min(1).max(24),
      seed: z.string().trim().min(1).max(40),
      population: z.number().int().min(100).max(20000),
      civCount: z.number().int().min(1).max(32),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const check = validateCreation(args.population, args.civCount);
      if (!check.ok) throw new Error(check.problem ?? "创世参数不合理");
      const db = ctx.db<typeof schema>();
      const state = createWorld(args.name, args.seed, args.population, args.civCount);
      const pending = state.pendingArchive ?? [];
      state.pendingArchive = [];
      const json = JSON.stringify(state);
      // insert inactive first, then activate + branch + genesis archive
      // in one batch; on failure the half-created world is removed and
      // the previous active world stays active
      const inserted = await db.insert(schema.worlds).values({
        name: state.name, seed: state.seed, state: json, isActive: 0,
        checksum: checksumState(json), year: state.year,
        pop: totalPop(state), stateBytes: json.length,
      }).returning({ id: schema.worlds.id });
      const worldId = inserted[0]?.id;
      if (worldId == null) throw new Error("创世失败，请重试");
      try {
        await db.batch([
          db.update(schema.worlds).set({ isActive: 0 }),
          db.update(schema.worlds).set({ isActive: 1 })
            .where(eq(schema.worlds.id, worldId)),
          db.insert(schema.historyBranches).values({
            worldId, branchId: state.branchId || "main",
            parentBranchId: null, forkYear: 0,
          }).onConflictDoNothing(),
        ]);
        await flushArchiveBatch(db, worldId, state.branchId || "main", pending);
      } catch (e) {
        await db.delete(schema.worlds).where(eq(schema.worlds.id, worldId));
        throw e;
      }
      ctx.invalidateQueries();
      return buildResponse(ctx,
        `新世界「${args.name}」已诞生：${args.population}人精确分配给${args.civCount}个原始文明。${check.warning ? ` ${check.warning}` : ""}`);
    },
  }),

  switchWorld: defineAction({
    description: "切换到另一个已保存的世界，并按它沉睡的时长补算离线演化。",
    request: z.object({ worldId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const db = ctx.db<typeof schema>();
      const target = await db.select({ id: schema.worlds.id })
        .from(schema.worlds).where(eq(schema.worlds.id, args.worldId));
      if (!target.length) throw new Error("要切换的世界不存在，当前世界未受影响。");
      await db.batch([
        db.update(schema.worlds).set({ isActive: 0 }),
        db.update(schema.worlds).set({ isActive: 1 })
          .where(eq(schema.worlds.id, args.worldId)),
      ]);
      ctx.invalidateQueries();
      const { active } = await loadActive(ctx);
      if (active.id === args.worldId) {
        // First catch-up chunk only; the client continues via
        // catchUpChunk while the watermark still lags.
        const { state, migrated } = parseStateInfo(active);
        const now = Date.now();
        const seasons = state.advanceJob?.status === "running" ? 0
          : autoAdvance(state, now, "离线演化简报（这个世界在你不在时继续生长）");
        if (seasons > 0 || migrated) {
          state.lastSeenAt = now;
          await saveState(ctx, active.id, state, active.rev);
        }
      }
      return buildResponse(ctx);
    },
  }),

  deleteWorld: defineAction({
    description: "删除一个世界及其快照（不能删除最后一个）。",
    request: z.object({ worldId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { db, rows, active } = await loadActive(ctx);
      if (rows.length <= 1) throw new Error("至少保留一个世界");
      if (!rows.some((r) => r.id === args.worldId)) {
        throw new Error("要删除的世界不存在。");
      }
      const rest = rows.filter((r) => r.id !== args.worldId);
      const next = rest[0];
      const statements = [
        db.delete(schema.snapshots).where(eq(schema.snapshots.worldId, args.worldId)),
        db.delete(schema.historyArchive).where(eq(schema.historyArchive.worldId, args.worldId)),
        db.delete(schema.historyBranches).where(eq(schema.historyBranches.worldId, args.worldId)),
        db.delete(schema.advanceTasks).where(eq(schema.advanceTasks.worldId, args.worldId)),
        db.delete(schema.worlds).where(eq(schema.worlds.id, args.worldId)),
      ] as const;
      if (active.id === args.worldId && next) {
        await db.batch([...statements,
          db.update(schema.worlds).set({ isActive: 1 })
            .where(eq(schema.worlds.id, next.id))]);
      } else {
        await db.batch([...statements]);
      }
      ctx.invalidateQueries();
      return buildResponse(ctx, "世界已删除。");
    },
  }),

  saveSnapshot: defineAction({
    description: "为当前世界创建手动存档快照，可随时回溯。",
    request: z.object({ name: z.string().trim().min(1).max(40) }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { db, active } = await loadActive(ctx);
      const state = parseState(active);
      if ((state.pendingArchive ?? []).length) {
        await saveState(ctx, active.id, state, active.rev, { invalidate: false });
      }
      const json = JSON.stringify(state);
      await db.insert(schema.snapshots).values({
        worldId: active.id, name: args.name, year: state.year, state: json,
        kind: "manual", seasonCount: state.seasonCount,
        checksum: checksumState(json),
      });
      ctx.invalidateQueries();
      return buildResponse(ctx, `快照「${args.name}」（${state.year}年）已保存。`);
    },
  }),

  restoreSnapshot: defineAction({
    description: "把当前世界回溯到属于本世界的快照（跨世界快照会被拒绝）；历史分支精确到季节与事件序号，旧未来封存归档、不污染新时间线。",
    request: z.object({ snapshotId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { db, active } = await loadActive(ctx);
      const snaps = await db.select().from(schema.snapshots)
        .where(eq(schema.snapshots.id, args.snapshotId));
      const snap = snaps[0];
      if (!snap) throw new Error("快照不存在");
      if (snap.worldId !== active.id) {
        throw new Error("该快照属于另一个世界，不能恢复到当前世界。");
      }
      const verified = verifyStoredState(snap);
      if (!verified.parseOk || !verified.state) {
        throw new Error(`快照「${snap.name}」已损坏，无法恢复。`);
      }
      const state = verified.state;
      const parentBranch = state.branchId || "main";
      const pending = state.pendingArchive ?? [];
      const newBranch =
        `b${Date.now().toString(36)}-${snap.id}-${Math.random().toString(36).slice(2, 7)}`;
      const forkSeasonCount = snap.seasonCount ?? state.seasonCount;
      const forkEventSeq = state.nextId - 1;
      state.branchId = newBranch;
      state.advanceJob = null; // a job from the abandoned future must not run here
      state.briefingReport = null;
      markPresent(state); // restored past is not re-simulated as absence
      await saveState(ctx, active.id, state, active.rev, {
        branch: {
          branchId: newBranch, parentBranchId: parentBranch,
          forkYear: snap.year, forkSeasonCount, forkEventSeq,
        },
        extraArchive: { branchId: parentBranch, entries: pending },
      });
      return buildResponse(ctx, `已回溯到快照「${snap.name}」（${snap.year}年），历史自此分叉，旧未来已归档封存。`);
    },
  }),

  deleteSnapshot: defineAction({
    description: "删除一个快照。",
    request: z.object({ snapshotId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { db, active } = await loadActive(ctx);
      const snaps = await db.select({ worldId: schema.snapshots.worldId })
        .from(schema.snapshots).where(eq(schema.snapshots.id, args.snapshotId));
      if (!snaps.length) throw new Error("快照不存在");
      if (snaps[0]?.worldId !== active.id) {
        throw new Error("该快照属于另一个世界，不能在此删除。");
      }
      await db.delete(schema.snapshots)
        .where(and(eq(schema.snapshots.id, args.snapshotId),
          eq(schema.snapshots.worldId, active.id)));
      ctx.invalidateQueries();
      return buildResponse(ctx, "快照已删除。");
    },
  }),

  setOffline: defineAction({
    description: "开启或暂停离线/后台自动演化（暂停期间的时间不累积，重新开启后从当下开始）。",
    request: z.object({ enabled: z.boolean() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      state.offlineEnabled = args.enabled;
      markPresent(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx, args.enabled
        ? "自动演化已开启：每10分钟后台推进约1年，离开后回来还会按离开时长补算并生成简报（单次最多60年）。"
        : "自动演化已暂停，世界将等你回来。");
    },
  }),

  getArchive: defineAction({
    description: "分页查询永久文明历史档案：可按种类、文明、国家、人物、实体、年份范围与关键词筛选；快照回溯后的旧未来不会混入当前历史分支。",
    request: z.object({
      kind: z.string().trim().max(24).nullable().default(null),
      civId: z.number().int().nullable().default(null),
      nationId: z.number().int().nullable().default(null),
      residentId: z.number().int().nullable().default(null),
      entityKind: z.string().trim().max(24).nullable().default(null),
      entityId: z.number().int().nullable().default(null),
      search: z.string().trim().max(60).nullable().default(null),
      yearFrom: z.number().int().min(0).max(100000).nullable().default(null),
      yearTo: z.number().int().min(0).max(100000).nullable().default(null),
      page: z.number().int().min(0).max(100000).default(0),
      pageSize: z.number().int().min(5).max(80).default(30),
    }),
    response: z.object({
      total: z.number(), page: z.number(), pageSize: z.number(),
      branchId: z.string(),
      kinds: z.array(z.object({ kind: z.string(), count: z.number() })),
      entries: z.array(z.object({
        id: z.number(), year: z.number(),
        season: z.number().nullable(), seasonCount: z.number().nullable(),
        seq: z.number().nullable(), kind: z.string(),
        title: z.string(), body: z.string(),
        civId: z.number().nullable(), nationId: z.number().nullable(),
        tribeId: z.number().nullable(), residentId: z.number().nullable(),
        entityKind: z.string().nullable(), entityId: z.number().nullable(),
        hasPayload: z.boolean(),
      })),
    }),
    async handler(ctx, args) {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      const db = ctx.db<typeof schema>();
      const branchId = state.branchId || "main";
      await ensureBranchRow(ctx, active.id, branchId);
      // Branch chain: current branch in full; each ancestor only up to
      // the exact fork point (season counter + event sequence), so an
      // abandoned future later in the same year never leaks back.
      // Legacy rows without a season counter fall back to the fork year.
      const branchRows = await db.select().from(schema.historyBranches)
        .where(eq(schema.historyBranches.worldId, active.id));
      const byBranch = new Map(branchRows.map((b) => [b.branchId, b]));
      type Cut = {
        branch: string; forkYear: number;
        forkSeasonCount: number | null; forkEventSeq: number | null;
      } | { branch: string; forkYear: null };
      const chain: Cut[] = [];
      let cursor: string | null = branchId;
      let cut: Cut | null = null;
      const guard = new Set<string>();
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        chain.push(cut && cut.branch === cursor ? cut
          : { branch: cursor, forkYear: null });
        const row = byBranch.get(cursor);
        if (!row?.parentBranchId) break;
        cut = {
          branch: row.parentBranchId, forkYear: row.forkYear,
          forkSeasonCount: row.forkSeasonCount ?? null,
          forkEventSeq: row.forkEventSeq ?? null,
        };
        cursor = row.parentBranchId;
      }
      const ha = schema.historyArchive;
      const branchCond = or(...chain.map((c) => {
        if (c.forkYear == null) return eq(ha.branchId, c.branch);
        if (c.forkSeasonCount == null) {
          return and(eq(ha.branchId, c.branch), lte(ha.year, c.forkYear));
        }
        return and(eq(ha.branchId, c.branch), or(
          sql`${ha.seasonCount} < ${c.forkSeasonCount}`,
          and(eq(ha.seasonCount, c.forkSeasonCount),
            c.forkEventSeq == null
              ? sql`1 = 1`
              : sql`coalesce(${ha.seq}, ${ha.entryId}) <= ${c.forkEventSeq}`),
          and(sql`${ha.seasonCount} is null`, lte(ha.year, c.forkYear)),
        ));
      }));
      const conds = [eq(schema.historyArchive.worldId, active.id), branchCond];
      if (args.kind) conds.push(eq(schema.historyArchive.kind, args.kind));
      if (args.civId != null) conds.push(eq(schema.historyArchive.civId, args.civId));
      if (args.nationId != null) conds.push(eq(schema.historyArchive.nationId, args.nationId));
      if (args.residentId != null) conds.push(eq(schema.historyArchive.residentId, args.residentId));
      if (args.entityKind) conds.push(eq(schema.historyArchive.entityKind, args.entityKind));
      if (args.entityId != null) conds.push(eq(schema.historyArchive.entityId, args.entityId));
      if (args.yearFrom != null) conds.push(gte(schema.historyArchive.year, args.yearFrom));
      if (args.yearTo != null) conds.push(lte(schema.historyArchive.year, args.yearTo));
      if (args.search) {
        const pattern = `%${args.search.replace(/[%_]/g, "")}%`;
        conds.push(or(like(schema.historyArchive.title, pattern),
          like(schema.historyArchive.body, pattern)));
      }
      const where = and(...conds);
      const totalRows = await db.select({ n: sql<number>`count(*)` })
        .from(schema.historyArchive).where(where);
      const kindRows = await db
        .select({ kind: schema.historyArchive.kind, n: sql<number>`count(*)` })
        .from(schema.historyArchive)
        .where(and(eq(schema.historyArchive.worldId, active.id), branchCond))
        .groupBy(schema.historyArchive.kind);
      const rows = await db.select().from(schema.historyArchive)
        .where(where)
        .orderBy(desc(schema.historyArchive.year),
          desc(sql`coalesce(${schema.historyArchive.seasonCount}, 0)`),
          desc(sql`coalesce(${schema.historyArchive.seq}, ${schema.historyArchive.entryId})`))
        .limit(args.pageSize)
        .offset(args.page * args.pageSize);
      return {
        total: Number(totalRows[0]?.n ?? 0),
        page: args.page, pageSize: args.pageSize, branchId,
        kinds: kindRows.map((k) => ({ kind: k.kind, count: Number(k.n) }))
          .sort((a, b) => b.count - a.count),
        entries: rows.map((e) => ({
          id: e.entryId, year: e.year, season: e.season ?? null,
          seasonCount: e.seasonCount ?? null, seq: e.seq ?? e.entryId,
          kind: e.kind, title: e.title,
          body: e.body, civId: e.civId, nationId: e.nationId,
          tribeId: e.tribeId, residentId: e.residentId,
          entityKind: e.entityKind, entityId: e.entityId,
          hasPayload: e.payload != null,
        })),
      };
    },
  }),

  getSummary: defineAction({
    description: "轻量世界摘要：年份、人口、文明/国家数、推进任务与存档健康，不传输整份世界存档。",
    request: z.object({}),
    response: z.object({
      worldId: z.number(), name: z.string(), year: z.number(),
      season: z.number(), seasonCount: z.number(), pop: z.number(),
      civs: z.number(), tribes: z.number(), nations: z.number(),
      empires: z.number(), offlineEnabled: z.boolean(),
      autoRemainingSeasons: z.number(),
      advanceJob: jobOut.nullable(),
      rev: z.number(), stateBytes: z.number(),
      checksumOk: z.boolean().nullable(),
      archiveTotal: z.number(),
      snapshots: z.object({ manual: z.number(), auto: z.number() }),
    }),
    async handler(ctx) {
      const { db, active } = await loadActive(ctx);
      const verified = verifyStoredState(active);
      if (!verified.state) throw new Error("当前世界存档已损坏，请用快照恢复。");
      const state = verified.state;
      const archiveRows = await db
        .select({ n: sql<number>`count(*)` }).from(schema.historyArchive)
        .where(eq(schema.historyArchive.worldId, active.id));
      const snapRows = await db.select({ kind: schema.snapshots.kind })
        .from(schema.snapshots)
        .where(eq(schema.snapshots.worldId, active.id));
      return {
        worldId: active.id, name: state.name, year: state.year,
        season: state.season, seasonCount: state.seasonCount,
        pop: totalPop(state),
        civs: state.civs.filter((c) => c.alive).length,
        tribes: state.tribes.filter((t) => t.alive).length,
        nations: (state.states ?? []).filter((n) => n.alive).length,
        empires: (state.states ?? []).filter((n) => n.alive && n.isEmpire).length,
        offlineEnabled: state.offlineEnabled,
        autoRemainingSeasons: autoRemaining(state, Date.now()),
        advanceJob: state.advanceJob ? jobView(state, state.advanceJob) : null,
        rev: active.rev, stateBytes: active.state.length,
        checksumOk: verified.checksumOk,
        archiveTotal: Number(archiveRows[0]?.n ?? 0),
        snapshots: {
          manual: snapRows.filter((r) => r.kind !== "auto").length,
          auto: snapRows.filter((r) => r.kind === "auto").length,
        },
      };
    },
  }),

  getObservatory: defineAction({
    description: "文明观测中心数据：运行状态与模拟耗时、出生/死亡/迁徙率与年龄结构、各文明趋势与下一时代缺失条件、国家兴衰时间线、资源生产消费库存短缺、存档健康与任务/档案统计，全部来自真实模拟状态。",
    request: z.object({}),
    response: z.custom<ObservatoryData>(),
    async handler(ctx): Promise<ObservatoryData> {
      const { db, active } = await loadActive(ctx);
      const verified = verifyStoredState(active);
      if (!verified.state) throw new Error("当前世界存档已损坏，请用快照恢复。");
      const state = verified.state;
      ensureStats(state);
      const archiveRows = await db
        .select({ n: sql<number>`count(*)` }).from(schema.historyArchive)
        .where(eq(schema.historyArchive.worldId, active.id));
      const kindRows = await db
        .select({ kind: schema.historyArchive.kind, n: sql<number>`count(*)` })
        .from(schema.historyArchive)
        .where(eq(schema.historyArchive.worldId, active.id))
        .groupBy(schema.historyArchive.kind);
      const snapRows = await db.select({
        kind: schema.snapshots.kind, year: schema.snapshots.year,
      }).from(schema.snapshots)
        .where(eq(schema.snapshots.worldId, active.id))
        .orderBy(desc(schema.snapshots.id));
      const taskRows = await db.select().from(schema.advanceTasks)
        .where(eq(schema.advanceTasks.worldId, active.id))
        .orderBy(desc(schema.advanceTasks.updatedAt)).limit(12);
      const autos = snapRows.filter((r) => r.kind === "auto");
      return buildObservatory(state, {
        worldId: active.id, rev: active.rev,
        checksum: active.checksum ?? null,
        checksumOk: verified.checksumOk,
        stateBytes: active.state.length,
        archiveTotal: Number(archiveRows[0]?.n ?? 0),
        archiveKinds: kindRows
          .map((k) => ({ kind: k.kind, count: Number(k.n) }))
          .sort((a, b) => b.count - a.count).slice(0, 14),
        branchId: state.branchId || "main",
        snapshots: {
          manual: snapRows.length - autos.length, auto: autos.length,
          latestAutoYear: autos[0]?.year ?? null,
        },
        tasks: taskRows.map((t) => ({
          id: t.id, kind: t.kind, totalSeasons: t.totalSeasons,
          doneSeasons: t.doneSeasons, status: t.status,
          startedYear: t.startedYear,
          updatedAt: t.updatedAt.toISOString(),
        })),
        autoRemainingSeasons: autoRemaining(state, Date.now()),
      });
    },
  }),

  verifySave: defineAction({
    description: "校验当前存档完整性：校验和、解析、人口/物资/货币守恒与实体引用审计，返回逐项结果（只读，不改动存档）。",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(), checksumOk: z.boolean().nullable(),
      parseOk: z.boolean(), rev: z.number(), stateBytes: z.number(),
      residentPop: z.number(), civPop: z.number(), popDiff: z.number(),
      agents: z.number(),
      issues: z.array(z.object({
        level: z.enum(["ok", "warn", "error"]),
        label: z.string(), detail: z.string(),
      })),
      caps: z.array(z.object({
        label: z.string(), count: z.number(), cap: z.number(),
      })),
      snapshots: z.object({ manual: z.number(), auto: z.number() }),
    }),
    async handler(ctx) {
      const { db, active } = await loadActive(ctx);
      const verified = verifyStoredState(active);
      const snapRows = await db.select({ kind: schema.snapshots.kind })
        .from(schema.snapshots)
        .where(eq(schema.snapshots.worldId, active.id));
      const snapshots = {
        manual: snapRows.filter((r) => r.kind !== "auto").length,
        auto: snapRows.filter((r) => r.kind === "auto").length,
      };
      if (!verified.parseOk || !verified.state) {
        return {
          ok: false, checksumOk: verified.checksumOk, parseOk: false,
          rev: active.rev, stateBytes: active.state.length,
          residentPop: 0, civPop: 0, popDiff: 0, agents: 0,
          issues: [{
            level: "error" as const, label: "存档解析",
            detail: `存档无法解析（${verified.error ?? "未知错误"}），可从快照恢复。`,
          }],
          caps: [], snapshots,
        };
      }
      const audit = auditWorld(verified.state);
      return {
        ok: audit.ok && verified.checksumOk !== false,
        checksumOk: verified.checksumOk, parseOk: true,
        rev: active.rev, stateBytes: active.state.length,
        residentPop: audit.residentPop, civPop: audit.civPop,
        popDiff: audit.popDiff, agents: audit.agents,
        issues: audit.issues, caps: audit.caps, snapshots,
      };
    },
  }),

  createBackup: defineAction({
    description: "立即为当前世界创建一份自动备份快照（滚动保留最近3份），用于存档损坏时恢复。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      const { db, active } = await loadActive(ctx);
      const state = parseState(active);
      if ((state.pendingArchive ?? []).length) {
        await saveState(ctx, active.id, state, active.rev, { invalidate: false });
      }
      const json = JSON.stringify(state);
      await db.insert(schema.snapshots).values({
        worldId: active.id, name: `自动备份 · ${state.year}年`,
        year: state.year, state: json, kind: "auto",
        seasonCount: state.seasonCount, checksum: checksumState(json),
      });
      const autos = await db.select({ id: schema.snapshots.id })
        .from(schema.snapshots)
        .where(and(eq(schema.snapshots.worldId, active.id),
          eq(schema.snapshots.kind, "auto")))
        .orderBy(desc(schema.snapshots.id));
      for (const old of autos.slice(AUTO_BACKUP_KEEP)) {
        await db.delete(schema.snapshots).where(eq(schema.snapshots.id, old.id));
      }
      ctx.invalidateQueries();
      return buildResponse(ctx, `自动备份已创建（${state.year}年），滚动保留最近${AUTO_BACKUP_KEEP}份。`);
    },
  }),

  restoreLatestBackup: defineAction({
    description: "从本世界最新一份可用的快照/自动备份恢复（历史分叉，旧未来封存）。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const notice = await recoverFromSnapshots(ctx, active.id, active.rev);
      if (!notice) throw new Error("没有可用的快照备份。");
      return buildResponse(ctx, notice);
    },
  }),

  autoEvolution: defineAction({
    description: "每10分钟后台自动演化：按真实流逝时间比例推进世界（每2.5分钟1季、每10分钟约1年，每次最多推进5年、积压由后续运行或打开页面时分片补完，单次补算上限60年）并记录简报；用户暂停离线演化时不推进；与每日演化共用同一水位线，不重复推进同一段时间；无可推进时不写存档。",
    request: z.object({}),
    response: autoResponse,
    async handler(ctx): Promise<AutoResponse> {
      return runAutoEvolution(ctx, "后台自动演化简报");
    },
  }),

  dailyEvolution: defineAction({
    description: "每日后台演化：与每10分钟自动演化共用同一水位线，按真实流逝时间比例补推进（不重复计算同一段时间），暂停离线演化时不推进。",
    request: z.object({}),
    response: autoResponse,
    async handler(ctx): Promise<AutoResponse> {
      return runAutoEvolution(ctx, "每日演化简报");
    },
  }),
};

// Every action runs under the world lock so background evolution,
// offline catch-up and manual play never simulate/save concurrently.
type AnyAction = { handler: (ctx: Ctx, args: never) => Promise<unknown> };
for (const action of Object.values(RawActions) as AnyAction[]) {
  const original = action.handler.bind(action);
  action.handler = (ctx: Ctx, args: never) => withLock(() => original(ctx, args));
}
export const Actions = RawActions satisfies ActionsModule;
