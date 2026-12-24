import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import {
  advance, advanceSeasons, briefingFrom, createWorld, ensureResidentLayer,
  godAction, totalPop, type GodKind, type WorldState,
} from "./sim";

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
    description: "读取当前世界（首次打开时创建起源星：1000人、3个原始文明），并按离线时长补算演化、生成简报。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      const now = Date.now();
      const elapsedMin = (now - (state.lastSeenAt || now)) / 60000;
      let notice: string | null = null;
      if (state.offlineEnabled && elapsedMin >= 10) {
        const years = Math.min(120, Math.floor(elapsedMin / 10));
        if (years >= 1) {
          const from = state.year;
          advance(state, years);
          state.briefing = briefingFrom(state, from, `离线演化简报（你离开了约${Math.round(elapsedMin)}分钟）`);
          notice = state.briefing;
        }
      }
      state.lastSeenAt = now;
      await saveState(ctx, active.id, state);
      return buildResponse(ctx, notice);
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
      state.lastSeenAt = Date.now();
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
      state.lastSeenAt = Date.now();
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
      state.lastSeenAt = Date.now();
      await saveState(ctx, active.id, state);
      return buildResponse(ctx, text);
    },
  }),

  newWorld: defineAction({
    description: "重新创世：用自定义名称、种子、初始人口与文明数生成一颗新星球并切换过去。",
    request: z.object({
      name: z.string().trim().min(1).max(24),
      seed: z.string().trim().min(1).max(40),
      population: z.number().int().min(100).max(20000),
      civCount: z.number().int().min(1).max(8),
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
    description: "切换到另一个已保存的世界。",
    request: z.object({ worldId: z.number().int() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.worlds).set({ isActive: 0 });
      await db.update(schema.worlds).set({ isActive: 1 }).where(eq(schema.worlds.id, args.worldId));
      ctx.invalidateQueries();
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
      state.lastSeenAt = Date.now();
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
    description: "开启或暂停离线/后台演化。",
    request: z.object({ enabled: z.boolean() }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      state.offlineEnabled = args.enabled;
      state.lastSeenAt = Date.now();
      await saveState(ctx, active.id, state);
      return buildResponse(ctx, args.enabled ? "离线演化已开启。" : "离线演化已暂停，世界将等你回来。");
    },
  }),

  dailyEvolution: defineAction({
    description: "每日后台演化：若未暂停离线演化，按同一套居民模拟推进世界25年并记录发展简报。",
    request: z.object({}),
    response: z.object({ advanced: z.boolean(), year: z.number(), briefing: z.string().nullable() }),
    async handler(ctx) {
      const { active } = await loadActive(ctx);
      const state = parseState(active);
      if (!state.offlineEnabled) {
        return { advanced: false, year: state.year, briefing: null };
      }
      const from = state.year;
      advance(state, 25);
      state.briefing = briefingFrom(state, from, "每日演化简报");
      await saveState(ctx, active.id, state);
      return { advanced: true, year: state.year, briefing: state.briefing };
    },
  }),
} satisfies ActionsModule;
