ALTER TABLE worlds ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE history_archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  world_id INTEGER NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main',
  entry_id INTEGER NOT NULL,
  year INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  civ_id INTEGER,
  nation_id INTEGER,
  tribe_id INTEGER,
  resident_id INTEGER,
  entity_kind TEXT,
  entity_id INTEGER,
  payload TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX history_archive_dedupe ON history_archive (world_id, branch_id, entry_id);
--> statement-breakpoint
CREATE INDEX history_archive_world_year ON history_archive (world_id, year);
--> statement-breakpoint
CREATE INDEX history_archive_world_kind ON history_archive (world_id, kind);
--> statement-breakpoint
CREATE TABLE history_branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  world_id INTEGER NOT NULL,
  branch_id TEXT NOT NULL,
  parent_branch_id TEXT,
  fork_year INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX history_branches_world_branch ON history_branches (world_id, branch_id);
