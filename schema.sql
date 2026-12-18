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

-- "Not clear" from the readers: which part of a page, in which language, and their words. No code, no address.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  section TEXT NOT NULL,
  block TEXT NOT NULL,
  lang TEXT NOT NULL,
  page TEXT NOT NULL,
  text TEXT NOT NULL,
  made INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_made ON feedback (made);
