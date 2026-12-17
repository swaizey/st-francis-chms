CREATE TABLE mass_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  schedule TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'calendar' CHECK (icon IN ('sun', 'calendar', 'cross', 'star')),
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX mass_schedules_order_idx ON mass_schedules (display_order, created_at);

INSERT INTO mass_schedules (id, title, schedule, icon, display_order) VALUES
  ('mass-sunday', 'Sunday Mass', '7:00 AM, 9:00 AM,' || char(10) || '11:00 AM', 'sun', 0),
  ('mass-weekday', 'Weekday Mass', '6:30 AM, 6:00 PM' || char(10) || '(Mon - Fri)', 'calendar', 1),
  ('mass-saturday', 'Saturday Mass', '6:30 AM, 6:00 PM', 'cross', 2),
  ('mass-holy-days', 'Holy Days', 'As Announced', 'star', 3);

CREATE TABLE contact_messages (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  read_at TEXT
) STRICT;

CREATE INDEX contact_messages_status_created_idx
  ON contact_messages (status, created_at DESC);
