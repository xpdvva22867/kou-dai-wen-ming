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
  // stability layer: integrity checksum of the state JSON, the token of
  // the save transaction that wrote it (archive/task writes in the same
  // batch are guarded by this token), and a lightweight summary so world
  // lists never parse every multi-MB save
  checksum: text("checksum"),
  saveToken: text("save_token"),
  year: integer("year"),
  pop: integer("pop"),
  stateBytes: integer("state_bytes"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  worldId: integer("world_id").notNull(),
  name: text("name").notNull(),
  year: integer("year").notNull(),
  state: text("state").notNull(),
  // manual snapshots are the creator's; auto snapshots are rolling
  // backups kept for integrity recovery (pruned to the newest few)
  kind: text("kind").notNull().default("manual"),
  seasonCount: integer("season_count"),
  checksum: text("checksum"),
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
  // precise timeline position: season, cumulative season counter and
  // event sequence, so branch isolation cuts at a season/event rather
  // than a whole year (null on rows written before this layer)
  season: integer("season"),
  seasonCount: integer("season_count"),
  seq: integer("seq"),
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
  index("history_archive_branch_season").on(t.worldId, t.branchId, t.seasonCount, t.seq),
]);

/** History branches: restoring a snapshot forks a new branch whose parent
 *  is the snapshot's branch, visible only up to the fork point — precise
 *  to the season and event sequence when known. */
export const historyBranches = sqliteTable("history_branches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  worldId: integer("world_id").notNull(),
  branchId: text("branch_id").notNull(),
  parentBranchId: text("parent_branch_id"),
  forkYear: integer("fork_year").notNull().default(0),
  forkSeasonCount: integer("fork_season_count"),
  forkEventSeq: integer("fork_event_seq"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [
  uniqueIndex("history_branches_world_branch").on(t.worldId, t.branchId),
]);

/** Persistent time-advance task records: manual +10年/+100年 jobs and
 *  background/offline catch-up runs share one ledger, written in the
 *  same transaction as the world save they belong to. The live job also
 *  lives in the world state (so refresh/resume works from the save);
 *  this table is the durable audit trail the observatory reads. */
export const advanceTasks = sqliteTable("advance_tasks", {
  id: text("id").primaryKey(),
  worldId: integer("world_id").notNull(),
  kind: text("kind").notNull().default("manual"), // manual | auto | catchup
  totalSeasons: integer("total_seasons").notNull().default(0),
  doneSeasons: integer("done_seasons").notNull().default(0),
  status: text("status").notNull().default("running"), // running|paused|done|cancelled
  lastToken: text("last_token"),
  startedYear: integer("started_year"),
  startedSeasonCount: integer("started_season_count"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
}, (t) => [
  index("advance_tasks_world").on(t.worldId, t.updatedAt),
]);
