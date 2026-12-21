CREATE TABLE admin_notification_reads (
  admin_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('announcement', 'appointment')),
  notification_id TEXT NOT NULL,
  read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (admin_id, notification_type, notification_id)
) STRICT;

CREATE INDEX admin_notification_reads_notification_idx
  ON admin_notification_reads (notification_type, notification_id);
