ALTER TABLE worlds ADD COLUMN checksum TEXT;
--> statement-breakpoint
ALTER TABLE worlds ADD COLUMN save_token TEXT;
--> statement-breakpoint
ALTER TABLE worlds ADD COLUMN year INTEGER;
--> statement-breakpoint
ALTER TABLE worlds ADD COLUMN pop INTEGER;
--> statement-breakpoint
ALTER TABLE worlds ADD COLUMN state_bytes INTEGER;
--> statement-breakpoint
ALTER TABLE snapshots ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';
--> statement-breakpoint
ALTER TABLE snapshots ADD COLUMN season_count INTEGER;
--> statement-breakpoint
ALTER TABLE snapshots ADD COLUMN checksum TEXT;
--> statement-breakpoint
ALTER TABLE history_archive ADD COLUMN season INTEGER;
--> statement-breakpoint
ALTER TABLE history_archive ADD COLUMN season_count INTEGER;
--> statement-breakpoint
ALTER TABLE history_archive ADD COLUMN seq INTEGER;
--> statement-breakpoint
UPDATE history_archive SET seq = entry_id WHERE seq IS NULL;
--> statement-breakpoint
CREATE INDEX history_archive_branch_season ON history_archive (world_id, branch_id, season_count, seq);
--> statement-breakpoint
ALTER TABLE history_branches ADD COLUMN fork_season_count INTEGER;
--> statement-breakpoint
ALTER TABLE history_branches ADD COLUMN fork_event_seq INTEGER;
--> statement-breakpoint
CREATE TABLE advance_tasks (
  id TEXT PRIMARY KEY,
  world_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',
  total_seasons INTEGER NOT NULL DEFAULT 0,
  done_seasons INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  last_token TEXT,
  started_year INTEGER,
  started_season_count INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
--> statement-breakpoint
CREATE INDEX advance_tasks_world ON advance_tasks (world_id, updated_at);
