CREATE TABLE families (
  id TEXT PRIMARY KEY NOT NULL,
  family_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX families_name_idx ON families (family_name COLLATE NOCASE);

CREATE TABLE parishioner_registrations (
  id TEXT PRIMARY KEY NOT NULL,
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  house_address TEXT NOT NULL,
  state_of_origin TEXT NOT NULL,
  local_government_area TEXT NOT NULL,
  date_of_birth TEXT NOT NULL CHECK (length(date_of_birth) = 10),
  marital_status TEXT NOT NULL CHECK (marital_status IN ('Single', 'Married')),
  role_in_family TEXT,
  mother_name TEXT,
  father_name TEXT,
  profile_image_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX parishioner_registrations_family_idx
  ON parishioner_registrations (family_id, created_at DESC);

CREATE TABLE family_members (
  id TEXT PRIMARY KEY NOT NULL,
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  parishioner_id TEXT REFERENCES parishioner_registrations(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  gender TEXT CHECK (gender IN ('Female', 'Male', 'Prefer not to say') OR gender IS NULL),
  relationship TEXT NOT NULL,
  is_registrant INTEGER NOT NULL DEFAULT 0 CHECK (is_registrant IN (0, 1)),
  CHECK (
    (is_registrant = 1 AND parishioner_id IS NOT NULL)
    OR (is_registrant = 0 AND parishioner_id IS NULL)
  ),
  UNIQUE (parishioner_id)
) STRICT;

CREATE INDEX family_members_family_idx ON family_members (family_id, full_name);

CREATE TABLE parishioner_sacraments (
  parishioner_id TEXT NOT NULL REFERENCES parishioner_registrations(id) ON DELETE CASCADE,
  sacrament TEXT NOT NULL,
  certificate_media_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  PRIMARY KEY (parishioner_id, sacrament)
) STRICT;

CREATE TABLE parishioner_societies (
  parishioner_id TEXT NOT NULL REFERENCES parishioner_registrations(id) ON DELETE CASCADE,
  society_name TEXT NOT NULL,
  PRIMARY KEY (parishioner_id, society_name)
) STRICT;
