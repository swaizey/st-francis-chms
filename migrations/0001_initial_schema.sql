CREATE TABLE records (
  resource TEXT NOT NULL CHECK (resource IN ('parishioners', 'users', 'societies', 'activities', 'announcements')),
  id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (resource, id)
) STRICT;

CREATE INDEX records_resource_updated_idx ON records (resource, updated_at DESC);

CREATE TABLE media (
  id TEXT PRIMARY KEY NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  category TEXT NOT NULL DEFAULT 'Parish Life',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX media_created_idx ON media (created_at DESC);
