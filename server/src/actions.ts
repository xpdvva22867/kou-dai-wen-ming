import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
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
  const { active } = await loadActive(ctx);
  const state = parseState(active);
  const seasons = autoAdvance(state, Date.now(), label);
  await saveState(ctx, active.id, state);
  return {
    advanced: seasons > 0, seasons, years: seasons / 4,
    year: state.year, briefing: seasons > 0 ? state.briefing : null,
  };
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

async function saveState(ctx: Ctx, worldId: number, state: WorldState) {
  const db = ctx.db<typeof schema>();
  await db.update(schema.worlds)
    .set({ state: JSON.stringify(state), name: state.name, updatedAt: new Date() })
    .where(eq(schema.worlds.id, worldId));
  ctx.invalidateQueries();
}

export const Actions = {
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
      await saveState(ctx, active.id, state);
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
      await saveState(ctx, active.id, state);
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
      await saveState(ctx, active.id, state);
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
      await saveState(ctx, active.id, state);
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
      await db.update(schema.worlds).set({ isActive: 0 });
      await db.insert(schema.worlds).values({
        name: state.name, seed: state.seed, state: JSON.stringify(state), isActive: 1,
      });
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
        await saveState(ctx, active.id, state);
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
      markPresent(state); // restored past is not re-simulated as absence
      await saveState(ctx, active.id, state);
      return buildResponse(ctx, `已回溯到快照「${snap.name}」（${snap.year}年）。`);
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
      await saveState(ctx, active.id, state);
      return buildResponse(ctx, args.enabled
        ? "自动演化已开启：每10分钟后台推进约1年，离开后回来还会按离开时长补算并生成简报（单次最多60年）。"
        : "自动演化已暂停，世界将等你回来。");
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
} satisfies ActionsModule;
