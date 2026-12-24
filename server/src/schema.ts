import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const worlds = sqliteTable("worlds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  seed: text("seed").notNull(),
  state: text("state").notNull(),
  isActive: integer("is_active").notNull().default(0),
  // optimistic-concurrency revision: every save bumps it and writes only
  // if the revision it loaded is still current, so a background job, an
  // offline catch-up and a manual advance can never overwrite each other
  rev: integer("rev").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  worldId: integer("world_id").notNull(),
  name: text("name").notNull(),
  year: integer("year").notNull(),
  state: text("state").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/** Permanent civilization history archive. The living state keeps bounded
 *  recent arrays; everything significant is flushed here and stays
 *  queryable by world / branch / year / civ / nation / person / kind even
 *  after people die and nations fall. */
export const historyArchive = sqliteTable("history_archive", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  worldId: integer("world_id").notNull(),
  branchId: text("branch_id").notNull().default("main"),
  entryId: integer("entry_id").notNull(),
  year: integer("year").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  civId: integer("civ_id"),
  nationId: integer("nation_id"),
  tribeId: integer("tribe_id"),
  residentId: integer("resident_id"),
  entityKind: text("entity_kind"),
  entityId: integer("entity_id"),
  payload: text("payload"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [
  uniqueIndex("history_archive_dedupe").on(t.worldId, t.branchId, t.entryId),
  index("history_archive_world_year").on(t.worldId, t.year),
  index("history_archive_world_kind").on(t.worldId, t.kind),
]);

/** History branches: restoring a snapshot forks a new branch whose parent
 *  is the snapshot's branch, visible only up to the fork year. */
export const historyBranches = sqliteTable("history_branches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  worldId: integer("world_id").notNull(),
  branchId: text("branch_id").notNull(),
  parentBranchId: text("parent_branch_id"),
  forkYear: integer("fork_year").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [
  uniqueIndex("history_branches_world_branch").on(t.worldId, t.branchId),
]);
