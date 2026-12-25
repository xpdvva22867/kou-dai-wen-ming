// Transactional persistence (stability layer).
//
// One save = one database batch (a real transaction on both runtimes):
// the world row (with its optimistic-concurrency revision bump), the
// history-branch row, every pending permanent-archive entry and the
// advance-task record commit together or roll back together.
//
// The revision check needs care inside a batch: if another writer won
// the race, our UPDATE matches zero rows but the following statements
// would still run. So the update stamps a unique save_token, and every
// following statement is guarded by EXISTS(world with that token) —
// they only take effect when our update actually landed.

import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SpaceDb } from "@hatch/space-sdk";
import * as schema from "./schema";
import { totalPop, type WorldState } from "./sim";
import type { ArchiveEntry } from "./archive";

export type Db = SpaceDb<typeof schema>;

export const REV_CONFLICT = "世界刚刚被后台演化推进，请重试";

/** Fast non-cryptographic checksum (cyrb53 pair) for save integrity:
 *  detects truncation/corruption of the multi-MB state JSON. */
export function checksumState(json: string): string {
  let h1 = 0xdeadbeef ^ json.length;
  let h2 = 0x41c6ce57 ^ json.length;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}-${json.length}`;
}

let tokenCounter = 0;
export function newSaveToken(): string {
  tokenCounter = (tokenCounter + 1) % 1_000_000;
  return `sv-${Date.now().toString(36)}-${tokenCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface TaskRecord {
  id: string;
  kind: "manual" | "auto" | "catchup";
  totalSeasons: number;
  doneSeasons: number;
  status: "running" | "paused" | "done" | "cancelled";
  lastToken: string | null;
  startedYear: number | null;
  startedSeasonCount: number | null;
}

function guard(worldId: number, token: string) {
  return sql`EXISTS (SELECT 1 FROM worlds WHERE id = ${worldId} AND save_token = ${token})`;
}

/** Guarded archive insert statements (chunked UNION ALL selects). */
export function archiveStatements(
  db: Db, worldId: number, branchId: string,
  entries: ArchiveEntry[], token: string,
): BatchItem<"sqlite">[] {
  const out: BatchItem<"sqlite">[] = [];
  const now = Date.now();
  for (let i = 0; i < entries.length; i += 80) {
    const chunk = entries.slice(i, i + 80);
    const selects = chunk.map((e) => sql`
      SELECT NULL AS id, ${worldId} AS world_id, ${branchId} AS branch_id,
        ${e.id} AS entry_id, ${e.year} AS year, ${e.season ?? 0} AS season,
        ${e.seasonCount ?? 0} AS season_count, ${e.seq ?? e.id} AS seq,
        ${e.kind} AS kind, ${e.title} AS title, ${e.body} AS body,
        ${e.civId} AS civ_id, ${e.nationId} AS nation_id,
        ${e.tribeId} AS tribe_id, ${e.residentId} AS resident_id,
        ${e.entityKind} AS entity_kind, ${e.entityId} AS entity_id,
        ${e.payload} AS payload, ${now} AS created_at`);
    const union = sql.join(selects, sql` UNION ALL `);
    out.push(db.insert(schema.historyArchive)
      .select(sql`SELECT * FROM (${union}) WHERE ${guard(worldId, token)}`)
      .onConflictDoNothing());
  }
  return out;
}

export function branchStatement(
  db: Db, worldId: number, branchId: string,
  parentBranchId: string | null, forkYear: number,
  forkSeasonCount: number | null, forkEventSeq: number | null,
  token: string,
): BatchItem<"sqlite"> {
  return db.insert(schema.historyBranches).select(sql`
    SELECT NULL AS id, ${worldId} AS world_id, ${branchId} AS branch_id,
      ${parentBranchId} AS parent_branch_id, ${forkYear} AS fork_year,
      ${forkSeasonCount} AS fork_season_count,
      ${forkEventSeq} AS fork_event_seq, ${Date.now()} AS created_at
    WHERE ${guard(worldId, token)}`).onConflictDoNothing();
}

export function taskStatement(
  db: Db, worldId: number, task: TaskRecord, token: string,
): BatchItem<"sqlite"> {
  const now = Date.now();
  const finished = task.status === "done" || task.status === "cancelled" ? now : null;
  return db.insert(schema.advanceTasks).select(sql`
    SELECT ${task.id} AS id, ${worldId} AS world_id, ${task.kind} AS kind,
      ${task.totalSeasons} AS total_seasons,
      ${task.doneSeasons} AS done_seasons, ${task.status} AS status,
      ${task.lastToken} AS last_token, ${task.startedYear} AS started_year,
      ${task.startedSeasonCount} AS started_season_count,
      ${now} AS created_at, ${now} AS updated_at, ${finished} AS finished_at
    WHERE ${guard(worldId, token)}`)
    .onConflictDoUpdate({
      target: schema.advanceTasks.id,
      set: {
        totalSeasons: task.totalSeasons,
        doneSeasons: task.doneSeasons,
        status: task.status,
        lastToken: task.lastToken,
        updatedAt: new Date(now),
        finishedAt: finished ? new Date(finished) : null,
      },
    });
}

export interface SaveResult {
  token: string;
  checksum: string;
  bytes: number;
  archived: number;
}

/** Save the world, its pending archive entries, branch row and task
 *  record in one transaction. Throws REV_CONFLICT when the expected
 *  revision is stale (nothing is written in that case). */
export async function saveWorldState(
  db: Db, worldId: number, state: WorldState,
  expectedRev?: number,
  opts?: {
    task?: TaskRecord | null;
  tasks?: TaskRecord[];
    branch?: {
      branchId: string; parentBranchId: string | null; forkYear: number;
      forkSeasonCount: number | null; forkEventSeq: number | null;
    };
    extraArchive?: { branchId: string; entries: ArchiveEntry[] };
  },
): Promise<SaveResult> {
  const pending = state.pendingArchive ?? [];
  state.pendingArchive = [];
  const branchId = state.branchId || "main";
  const json = JSON.stringify(state);
  const checksum = checksumState(json);
  const token = newSaveToken();
  const statements: BatchItem<"sqlite">[] = [
    db.update(schema.worlds)
      .set({
        state: json, name: state.name, updatedAt: new Date(),
        rev: sql`${schema.worlds.rev} + 1`,
        checksum, saveToken: token,
        year: state.year, pop: totalPop(state), stateBytes: json.length,
      })
      .where(expectedRev == null
        ? eq(schema.worlds.id, worldId)
        : and(eq(schema.worlds.id, worldId), eq(schema.worlds.rev, expectedRev)))
      .returning({ id: schema.worlds.id }),
    branchStatement(db, worldId, branchId, null, 0, null, null, token),
  ];
  if (opts?.branch) {
    statements.push(branchStatement(db, worldId, opts.branch.branchId,
      opts.branch.parentBranchId, opts.branch.forkYear,
      opts.branch.forkSeasonCount, opts.branch.forkEventSeq, token));
  }
  if (opts?.extraArchive?.entries.length) {
    statements.push(...archiveStatements(db, worldId,
      opts.extraArchive.branchId, opts.extraArchive.entries, token));
  }
  statements.push(...archiveStatements(db, worldId, branchId, pending, token));
  const task = opts?.task ?? taskFromJob(state);
  if (task) statements.push(taskStatement(db, worldId, task, token));
  let results: unknown[];
  try {
    const [first, ...rest] = statements;
    results = await db.batch([first as BatchItem<"sqlite">, ...rest]);
  } catch (e) {
    state.pendingArchive = pending;
    throw e;
  }
  const updated = results[0] as { id: number }[];
  if (!updated?.length) {
    state.pendingArchive = pending;
    throw new Error(REV_CONFLICT);
  }
  return { token, checksum, bytes: json.length, archived: pending.length };
}

export function taskFromJob(state: WorldState): TaskRecord | null {
  const job = state.advanceJob;
  if (!job) return null;
  return {
    id: job.id, kind: "manual",
    totalSeasons: job.totalSeasons, doneSeasons: job.doneSeasons,
    status: job.status, lastToken: job.lastToken,
    startedYear: job.startedYear,
    startedSeasonCount: job.startedSeasonCount ?? null,
  };
}

/** Flush archive entries outside a world save (new world creation),
 *  still one batch. */
export async function flushArchiveBatch(
  db: Db, worldId: number, branchId: string, entries: ArchiveEntry[],
): Promise<void> {
  if (!entries.length) return;
  await db.insert(schema.historyBranches)
    .values({ worldId, branchId, parentBranchId: null, forkYear: 0 })
    .onConflictDoNothing();
  for (let i = 0; i < entries.length; i += 200) {
    await db.insert(schema.historyArchive).values(
      entries.slice(i, i + 200).map((e) => ({
        worldId, branchId, entryId: e.id, year: e.year,
        season: e.season ?? 0, seasonCount: e.seasonCount ?? 0,
        seq: e.seq ?? e.id,
        kind: e.kind, title: e.title, body: e.body, civId: e.civId,
        nationId: e.nationId, tribeId: e.tribeId, residentId: e.residentId,
        entityKind: e.entityKind, entityId: e.entityId, payload: e.payload,
      })),
    ).onConflictDoNothing();
  }
}
