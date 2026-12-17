-- Existing inline rows remain readable. Never expose these private object keys.
ALTER TABLE transcript ADD COLUMN body_key TEXT;
ALTER TABLE chunk ADD COLUMN body_key TEXT;
CREATE TABLE content_tier (
  id INTEGER PRIMARY KEY CHECK(id=1),
  after_item INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
INSERT INTO content_tier(id) VALUES(1);
