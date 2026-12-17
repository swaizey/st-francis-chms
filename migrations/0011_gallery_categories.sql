CREATE TABLE gallery_categories (
  category TEXT PRIMARY KEY NOT NULL CHECK (length(category) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

INSERT INTO gallery_categories (category) VALUES
  ('Church Life'),
  ('Liturgical Celebrations'),
  ('Events'),
  ('Community Outreach');
