CREATE TABLE auth_users (
  id TEXT PRIMARY KEY NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT,
  password_salt TEXT,
  google_sub TEXT UNIQUE,
  role TEXT NOT NULL DEFAULT 'parishioner'
    CHECK (role IN ('parishioner', 'admin', 'super_admin')),
  must_change_password INTEGER NOT NULL DEFAULT 0
    CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((password_hash IS NULL) = (password_salt IS NULL)),
  CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX auth_users_one_admin_idx
  ON auth_users (role) WHERE role = 'admin';
CREATE UNIQUE INDEX auth_users_one_super_admin_idx
  ON auth_users (role) WHERE role = 'super_admin';
CREATE INDEX auth_users_role_created_idx ON auth_users (role, created_at DESC);
