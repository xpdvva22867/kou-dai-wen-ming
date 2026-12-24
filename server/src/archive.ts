// Permanent civilization history archive.
//
// The living world state keeps only bounded recent arrays (events,
// chronicle, figures, works...) so a thousand-year save stays loadable.
// Nothing important is silently dropped when those arrays trim: every
// significant happening is first appended to `state.pendingArchive`, and
// the action layer flushes the queue into the `history_archive` database
// table (see actions.ts) where it can be paged, searched and filtered by
// world / branch / year / civilization / nation / person / kind forever.
//
// Snapshot restore forks a new branch: entries carry the branch they were
// written on, and queries merge ancestor branches only up to the fork
// year, so a restored past is never polluted by its abandoned future.

export interface ArchiveEntry {
  /** unique within the world (drawn from the world id counter) */
  id: number;
  year: number;
  /** 国家 / 宗教 / 科技 / 文化 / 家族 / 人物 / 语言 / 教育 / 作品 / 奇观 /
   *  遗迹 / 思想 / 时代 / 冲突 / 外交 / 经济 / 建设 / 城市 / 部落 / 创世 … */
  kind: string;
  title: string;
  body: string;
  civId: number | null;
  nationId: number | null;
  tribeId: number | null;
  residentId: number | null;
  /** entity the entry is about, e.g. ("religion", 123) for encyclopedia jumps */
  entityKind: string | null;
  entityId: number | null;
  /** optional JSON payload (full record of an archived work/figure/…) */
  payload: string | null;
}

export interface ArchiveIds {
  civId?: number | null;
  nationId?: number | null;
  tribeId?: number | null;
  residentId?: number | null;
  entityKind?: string | null;
  entityId?: number | null;
  payload?: string | null;
}

/** Structural view of the world state the archive needs (avoids a cycle). */
export interface ArchiveHost {
  year: number;
  nextId: number;
  pendingArchive?: ArchiveEntry[];
}

/** Hard bound on the in-state queue between flushes. A single advance is
 *  capped at 500 years by the action layer; even a busy world writes far
 *  fewer than this many archive entries in 500 years, and the queue is
 *  flushed to the database after every action. */
export const MAX_PENDING_ARCHIVE = 20000;

export function pushArchive(
  s: ArchiveHost, kind: string, title: string, body: string, ids: ArchiveIds = {},
): ArchiveEntry {
  if (!Array.isArray(s.pendingArchive)) s.pendingArchive = [];
  const entry: ArchiveEntry = {
    id: s.nextId++,
    year: s.year,
    kind,
    title,
    body,
    civId: ids.civId ?? null,
    nationId: ids.nationId ?? null,
    tribeId: ids.tribeId ?? null,
    residentId: ids.residentId ?? null,
    entityKind: ids.entityKind ?? null,
    entityId: ids.entityId ?? null,
    payload: ids.payload ?? null,
  };
  s.pendingArchive.push(entry);
  if (s.pendingArchive.length > MAX_PENDING_ARCHIVE) {
    // Should never happen between flushes; keep the newest entries rather
    // than growing the save without bound.
    s.pendingArchive.splice(0, s.pendingArchive.length - MAX_PENDING_ARCHIVE);
  }
  return entry;
}
