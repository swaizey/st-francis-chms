CREATE TABLE web_push_subscriptions (
  endpoint TEXT PRIMARY KEY NOT NULL,
  admin_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX web_push_subscriptions_admin_idx
  ON web_push_subscriptions (admin_id);
