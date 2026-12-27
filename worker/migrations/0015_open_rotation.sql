-- OPEN ROTATION is an editorial folder, not a scheduled show.
INSERT OR IGNORE INTO folders (id,name,kind,position) VALUES ('open-rotation','Предложка','mood',40);
CREATE TABLE IF NOT EXISTS open_submissions (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, file_path TEXT NOT NULL UNIQUE,
  telegram_file_id TEXT NOT NULL, telegram_unique_id TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL UNIQUE,
  duration_seconds REAL NOT NULL, file_size_bytes INTEGER NOT NULL, tg_user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS open_submissions_sender ON open_submissions(tg_user_id,created_at);
CREATE INDEX IF NOT EXISTS open_submissions_pending ON open_submissions(status,created_at);
