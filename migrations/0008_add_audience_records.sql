CREATE TABLE records_new (
  resource TEXT NOT NULL CHECK (resource IN ('parishioners', 'users', 'societies', 'activities', 'announcements', 'audiences')),
  id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (resource, id)
) STRICT;

INSERT INTO records_new (resource, id, payload, created_at, updated_at)
SELECT resource, id, payload, created_at, updated_at FROM records;

DROP TABLE records;
ALTER TABLE records_new RENAME TO records;

CREATE INDEX records_resource_updated_idx ON records (resource, updated_at DESC);
