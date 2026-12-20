CREATE TABLE IF NOT EXISTS playlist_import_state (
 source_id TEXT PRIMARY KEY,
 last_success_at INTEGER,
 last_attempt_at INTEGER
);
CREATE TABLE IF NOT EXISTS playlist_import_items (
 source_id TEXT NOT NULL,
 external_id TEXT NOT NULL,
 title TEXT NOT NULL,
 artist TEXT NOT NULL,
 genre TEXT,
 discovered_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'awaiting_audio' CHECK(status IN ('awaiting_audio','imported','skipped')),
 PRIMARY KEY(source_id, external_id)
);
