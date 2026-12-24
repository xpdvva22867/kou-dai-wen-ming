import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gte, like, lte, or, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  advance, advanceSeasons, briefingFrom, createWorld, ensureResidentLayer,
  godAction, totalPop, type GodKind, type WorldState,
} from "./sim";

// Auto-evolution rate: one game season per 2.5 real minutes (1 year per
// 10 minutes, 144 years/day). The 10-minute background job, the legacy
// daily job and the reopen catch-up all advance from the same `lastAdvancedAt` watermark in
// the world state, so each stretch of real time is simulated exactly once.
// A single catch-up is capped at 60 years so a long absence stays readable
// (and bounded in compute); the watermark then jumps to now.
const AUTO_SEASON_MS = 2.5 * 60 * 1000; // 1 year per 10 real minutes
const AUTO_MAX_SEASONS = 240; // 60 years
const REV_CONFLICT = "世界刚刚被后台演化推进，请重试";

function fmtSeasons(seasons: number): string {
  if (seasons < 4) return `${seasons}个季节`;
  const years = seasons / 4;
  return `${Number.isInteger(years) ? years : years.toFixed(1)}年`;
}

/** Advance the world for real time elapsed since the watermark.
 *  Returns seasons advanced (0 when paused or <15 minutes elapsed). */
export function autoAdvance(state: WorldState, now: number, label: string): number {
  if (!state.offlineEnabled) {
    state.lastAdvancedAt = now; // paused time never accumulates
    return 0;
  }
  const elapsed = Math.floor((now - state.lastAdvancedAt) / AUTO_SEASON_MS);
  if (elapsed < 1) return 0;
  const seasons = Math.min(elapsed, AUTO_MAX_SEASONS);
  const fromYear = state.year;
  advanceSeasons(state, seasons);
  state.lastAdvancedAt = seasons < elapsed
    ? now
    : state.lastAdvancedAt + seasons * AUTO_SEASON_MS;
  state.lastAutoAt = now;
  state.lastAutoSeasons = seasons;
  state.lastAutoLabel = label;
  state.briefing = briefingFrom(state, fromYear,
    `${label}（自动推进${fmtSeasons(seasons)}${seasons < elapsed ? `，已达单次补算上限${AUTO_MAX_SEASONS / 4}年` : ""}）`);
  return seasons;
}

/** Manual play / intervention counts as "caught up to now", so the
 *  background job never re-simulates time the creator spent in-world. */
function markPresent(state: WorldState) {
  const now = Date.now();
  state.lastSeenAt = now;
  state.lastAdvancedAt = now;
}

const autoResponse = z.object({
  advanced: z.boolean(), seasons: z.number(), years: z.number(),
  year: z.number(), briefing: z.string().nullable(),
});
type AutoResponse = z.infer<typeof autoResponse>;

async function runAutoEvolution(ctx: Ctx, label: string): Promise<AutoResponse> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { active } = await loadActive(ctx);
    const state = parseState(active);
    const seasons = autoAdvance(state, Date.now(), label);
    try {
      await saveState(ctx, active.id, state, active.rev);
    } catch (e) {
      // another writer advanced first; the shared watermark means a
      // reload simply finds less (or no) time left to simulate
      if (attempt === 0 && e instanceof Error && e.message === REV_CONFLICT) continue;
      throw e;
    }
    return {
      advanced: seasons > 0, seasons, years: seasons / 4,
      year: state.year, briefing: seasons > 0 ? state.briefing : null,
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
    worlds: rows.map((r) => {
      let year = 1, pop = 0;
      try {
        const s = JSON.parse(r.state) as WorldState;
        year = s.year; pop = totalPop(s);
      } catch { /* keep defaults */ }
      return { id: r.id, name: r.name, seed: r.seed, year, pop, active: r.id === active.id };
    }),
    snapshots: snaps.map((s) => ({
      id: s.id, name: s.name, year: s.year, createdAt: s.createdAt.toISOString(),
    })),
    notice,
  };
}

function parseState(active: { state: string }): WorldState {
  const state = JSON.parse(active.state) as WorldState;
  ensureResidentLayer(state); // old saves gain tribes/residents in place
  return state;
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

/** Flush the state's pending history entries into the permanent archive
 *  table (dedupe by world+branch+entry id makes retries safe). */
async function flushArchive(
  ctx: Ctx, worldId: number, branchId: string,
  entries: WorldState["pendingArchive"],
) {
  if (!entries?.length) return;
  const db = ctx.db<typeof schema>();
  await ensureBranchRow(ctx, worldId, branchId);
  for (let i = 0; i < entries.length; i += 200) {
    await db.insert(schema.historyArchive).values(
      entries.slice(i, i + 200).map((e) => ({
        worldId, branchId, entryId: e.id, year: e.year, kind: e.kind,
        title: e.title, body: e.body, civId: e.civId, nationId: e.nationId,
        tribeId: e.tribeId, residentId: e.residentId,
        entityKind: e.entityKind, entityId: e.entityId, payload: e.payload,
      })),
    ).onConflictDoNothing();
  }
}

async function saveState(
  ctx: Ctx, worldId: number, state: WorldState, expectedRev?: number,
) {
  const db = ctx.db<typeof schema>();
  const pending = state.pendingArchive ?? [];
  state.pendingArchive = [];
  const branchId = state.branchId || "main";
  const updated = await db.update(schema.worlds)
    .set({
      state: JSON.stringify(state), name: state.name, updatedAt: new Date(),
      rev: sql`${schema.worlds.rev} + 1`,
    })
    .where(expectedRev == null
      ? eq(schema.worlds.id, worldId)
      : and(eq(schema.worlds.id, worldId), eq(schema.worlds.rev, expectedRev)))
    .returning({ id: schema.worlds.id });
  if (!updated.length) {
    state.pendingArchive = pending;
    throw new Error(REV_CONFLICT);
  }
  await flushArchive(ctx, worldId, branchId, pending);
  ctx.invalidateQueries();
}

const RawActions = {
  getState: defineAction({
    description: "读取当前世界（首次打开时创建起源星：1000人、3个原始文明），并按离开时长补算离线演化（每10分钟1年、每2.5分钟1季，单次最多补算60年）、生成简报。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      const now = Date.now();
      const awayMin = Math.max(0, Math.round((now - state.lastAdvancedAt) / 60000));
      const awayText = awayMin >= 2880 ? `约${Math.round(awayMin / 1440)}天`
        : awayMin >= 120 ? `约${Math.round(awayMin / 60)}小时`
        : `约${awayMin}分钟`;
      // Reopen catch-up from the shared watermark: even a 15-minute
      // absence visibly moves the world by one season. The briefing
      // banner in the UI shows the result, so no duplicate notice.
      autoAdvance(state, now, `离线演化简报（你离开了${awayText}）`);
      state.lastSeenAt = now;
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx);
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
      markPresent(state);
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
      markPresent(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx);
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
      markPresent(state);
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx, text);
    },
  }),

  newWorld: defineAction({
    description: "重新创世：用自定义名称、种子、初始人口与文明数（1–32个原始文明，之后还会自然分裂出更多）生成一颗新星球并切换过去。",
    request: z.object({
      name: z.string().trim().min(1).max(24),
      seed: z.string().trim().min(1).max(40),
      population: z.number().int().min(100).max(20000),
      civCount: z.number().int().min(1).max(32),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const db = ctx.db<typeof schema>();
      const state = createWorld(args.name, args.seed, args.population, args.civCount);
      const pending = state.pendingArchive ?? [];
      state.pendingArchive = [];
      await db.update(schema.worlds).set({ isActive: 0 });
      const inserted = await db.insert(schema.worlds).values({
        name: state.name, seed: state.seed, state: JSON.stringify(state), isActive: 1,
      }).returning({ id: schema.worlds.id });
      const worldId = inserted[0]?.id;
      if (worldId != null) {
        await ensureBranchRow(ctx, worldId, state.branchId || "main");
        await flushArchive(ctx, worldId, state.branchId || "main", pending);
      }
      ctx.invalidateQueries();
      return buildResponse(ctx, `新世界「${args.name}」已诞生：${args.population}人，${args.civCount}个原始文明。`);
    },
  }),

  switchWorld: defineAction({
    description: "切换到另一个已保存的世界，并按它沉睡的时长补算离线演化。",
    request: z.object({ worldId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.worlds).set({ isActive: 0 });
      await db.update(schema.worlds).set({ isActive: 1 }).where(eq(schema.worlds.id, args.worldId));
      ctx.invalidateQueries();
      const { active } = await loadActive(ctx);
      if (active.id === args.worldId) {
        const state = parseState(active);
        const now = Date.now();
        autoAdvance(state, now, "离线演化简报（这个世界在你不在时继续生长）");
        state.lastSeenAt = now;
        await saveState(ctx, active.id, state, active.rev);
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
      await db.delete(schema.snapshots).where(eq(schema.snapshots.worldId, args.worldId));
      await db.delete(schema.historyArchive).where(eq(schema.historyArchive.worldId, args.worldId));
      await db.delete(schema.historyBranches).where(eq(schema.historyBranches.worldId, args.worldId));
      await db.delete(schema.worlds).where(eq(schema.worlds.id, args.worldId));
      if (active.id === args.worldId) {
        const rest = rows.filter((r) => r.id !== args.worldId);
        const next = rest[0];
        if (next) await db.update(schema.worlds).set({ isActive: 1 }).where(eq(schema.worlds.id, next.id));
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
      await db.insert(schema.snapshots).values({
        worldId: active.id, name: args.name, year: state.year, state: JSON.stringify(state),
      });
      ctx.invalidateQueries();
      return buildResponse(ctx, `快照「${args.name}」（${state.year}年）已保存。`);
    },
  }),

  restoreSnapshot: defineAction({
    description: "把当前世界回溯到某个快照。",
    request: z.object({ snapshotId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { db, active } = await loadActive(ctx);
      const snaps = await db.select().from(schema.snapshots).where(eq(schema.snapshots.id, args.snapshotId));
      const snap = snaps[0];
      if (!snap) throw new Error("快照不存在");
      const state = JSON.parse(snap.state) as WorldState;
      ensureResidentLayer(state);
      // fork a new history branch: the abandoned future stays archived on
      // the old branch and never pollutes queries on the restored line
      const parentBranch = state.branchId || "main";
      const pending = state.pendingArchive ?? [];
      state.pendingArchive = [];
      await flushArchive(ctx, active.id, parentBranch, pending);
      const newBranch = `b${Date.now().toString(36)}-${snap.id}`;
      const db2 = ctx.db<typeof schema>();
      await ensureBranchRow(ctx, active.id, parentBranch);
      await db2.insert(schema.historyBranches).values({
        worldId: active.id, branchId: newBranch,
        parentBranchId: parentBranch, forkYear: snap.year,
      }).onConflictDoNothing();
      state.branchId = newBranch;
      markPresent(state); // restored past is not re-simulated as absence
      await saveState(ctx, active.id, state, active.rev);
      return buildResponse(ctx, `已回溯到快照「${snap.name}」（${snap.year}年），历史自此分叉，旧未来已归档封存。`);
    },
  }),

  deleteSnapshot: defineAction({
    description: "删除一个快照。",
    request: z.object({ snapshotId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.snapshots).where(eq(schema.snapshots.id, args.snapshotId));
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
        id: z.number(), year: z.number(), kind: z.string(),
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
      // branch chain: current branch in full, ancestors only to fork year
      const branchRows = await db.select().from(schema.historyBranches)
        .where(eq(schema.historyBranches.worldId, active.id));
      const byBranch = new Map(branchRows.map((b) => [b.branchId, b]));
      const chain: { branch: string; maxYear: number | null }[] = [];
      let cursor: string | null = branchId;
      let maxYear: number | null = null;
      const guard = new Set<string>();
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        chain.push({ branch: cursor, maxYear });
        const row = byBranch.get(cursor);
        if (!row?.parentBranchId) break;
        maxYear = maxYear == null ? row.forkYear : Math.min(maxYear, row.forkYear);
        cursor = row.parentBranchId;
      }
      const branchCond = or(...chain.map((c) => c.maxYear == null
        ? eq(schema.historyArchive.branchId, c.branch)
        : and(eq(schema.historyArchive.branchId, c.branch),
            lte(schema.historyArchive.year, c.maxYear))));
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
        .orderBy(desc(schema.historyArchive.year), desc(schema.historyArchive.entryId))
        .limit(args.pageSize)
        .offset(args.page * args.pageSize);
      return {
        total: Number(totalRows[0]?.n ?? 0),
        page: args.page, pageSize: args.pageSize, branchId,
        kinds: kindRows.map((k) => ({ kind: k.kind, count: Number(k.n) }))
          .sort((a, b) => b.count - a.count),
        entries: rows.map((e) => ({
          id: e.entryId, year: e.year, kind: e.kind, title: e.title,
          body: e.body, civId: e.civId, nationId: e.nationId,
          tribeId: e.tribeId, residentId: e.residentId,
          entityKind: e.entityKind, entityId: e.entityId,
          hasPayload: e.payload != null,
        })),
      };
    },
  }),

  autoEvolution: defineAction({
    description: "每10分钟后台自动演化：按真实流逝时间比例推进世界（每2.5分钟1季、每10分钟约1年，单次最多补算60年）并记录简报；用户暂停离线演化时不推进；与每日演化共用同一水位线，不重复推进同一段时间。",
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
