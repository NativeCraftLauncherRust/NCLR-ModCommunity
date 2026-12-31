-- Profile images are staged for administrator review before they become public.
-- users.avatar / users.profile_background remain the last approved images.
CREATE TABLE profile_image_submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('avatar','background')),
  hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  decision_note TEXT,
  reviewed_by TEXT REFERENCES users,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE UNIQUE INDEX profile_image_submissions_one_pending ON profile_image_submissions(user_id,kind) WHERE status='pending';
CREATE INDEX profile_image_submissions_review ON profile_image_submissions(status,created_at);
