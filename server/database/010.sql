-- Developer applications: an ordinary account can apply; an administrator
-- reviews the request. The existing `creator` role is the developer role.
CREATE TABLE developer_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  motivation TEXT NOT NULL,
  experience TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  decision_note TEXT,
  reviewed_by TEXT REFERENCES users,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE UNIQUE INDEX developer_applications_one_pending ON developer_applications(user_id) WHERE status='pending';
CREATE INDEX developer_applications_review ON developer_applications(status,created_at);

-- Only accounts that have actually published a mod qualify at launch. Future
-- publishing access is granted by an approved application or a superadmin.
INSERT OR IGNORE INTO roles(user_id,role)
  SELECT DISTINCT owner_id,'creator' FROM projects WHERE published_at IS NOT NULL;
DELETE FROM roles WHERE role='creator' AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.owner_id=roles.user_id AND p.published_at IS NOT NULL);
