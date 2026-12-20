CREATE TABLE appointment_requests (
  id TEXT PRIMARY KEY NOT NULL,
  service TEXT NOT NULL CHECK (
    service IN (
      'Sacrament of Baptism',
      'Sacrament of Marriage',
      'Sacrament of Reconciliation',
      'Anointing of the Sick',
      'Mass Intention'
    )
  ),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  requested_date TEXT NOT NULL CHECK (length(requested_date) = 10),
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Approved', 'Declined')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX appointment_requests_status_created_idx
  ON appointment_requests (status, created_at ASC);
