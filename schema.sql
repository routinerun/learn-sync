-- One row per sync code and section. key is the SHA-256 of the code, never the code itself.
CREATE TABLE IF NOT EXISTS progress (
  key TEXT NOT NULL,
  section TEXT NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (key, section)
);
CREATE INDEX IF NOT EXISTS progress_updated ON progress (updated);
