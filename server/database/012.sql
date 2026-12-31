-- In-launcher announcements managed from the administration console.
-- Draft/withdrawn/expired notices are never returned by the public API.
CREATE TABLE launcher_notices (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'normal' CHECK(level IN ('normal','important')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 0,
  action_label TEXT,
  action_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','withdrawn')),
  starts_at TEXT,
  expires_at TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  published_by TEXT
);
CREATE INDEX launcher_notices_delivery ON launcher_notices(status,starts_at,expires_at);
CREATE INDEX launcher_notices_updated ON launcher_notices(updated_at);
CREATE TABLE launcher_notice_images (
  id TEXT PRIMARY KEY,
  notice_id TEXT NOT NULL REFERENCES launcher_notices(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  position INTEGER NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(notice_id,position)
);
CREATE INDEX launcher_notice_images_notice ON launcher_notice_images(notice_id,position);
CREATE INDEX launcher_notice_images_hash ON launcher_notice_images(hash);
