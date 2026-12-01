PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, display_name TEXT NOT NULL,
  avatar_url TEXT, bio TEXT NOT NULL DEFAULT '', disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE user_identities (
  provider TEXT NOT NULL, provider_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(provider,provider_id), UNIQUE(user_id,provider)
);
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL CHECK(role IN ('developer','reviewer','admin','superadmin')),
  PRIMARY KEY(user_id,role)
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX session_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE oauth_flows (
  state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, return_path TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_expiry ON oauth_flows(expires_at);

-- Community edit workspace. Published fields are only served from registry_*.
CREATE TABLE projects (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), internal_id TEXT NOT NULL UNIQUE,
  draft TEXT NOT NULL CHECK(json_valid(draft)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX projects_owner ON projects(owner_id);
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id), user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK(role IN ('owner','maintainer','invited')), PRIMARY KEY(project_id,user_id)
);
CREATE INDEX project_members_user ON project_members(user_id,role);

CREATE TABLE staged_uploads (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), user_id TEXT NOT NULL REFERENCES users(id),
  object_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('package','icon','screenshot')),
  content_type TEXT NOT NULL, size INTEGER NOT NULL CHECK(size > 0), sha256 TEXT,
  status TEXT NOT NULL CHECK(status IN ('created','receiving','received','ready','expired','published')),
  expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX staged_expiry ON staged_uploads(status,expires_at);
CREATE INDEX staged_user ON staged_uploads(user_id,created_at);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('project','version','transfer','revocation')), version TEXT, upload_id TEXT REFERENCES staged_uploads(id),
  data TEXT NOT NULL CHECK(json_valid(data)), checks TEXT CHECK(checks IS NULL OR json_valid(checks)), scan_run_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending_scan','scanning','checks_failed','pending_review','publishing','publish_failed','pr_open','merged','published','rejected')),
  public_note TEXT, internal_error TEXT, pr_number INTEGER UNIQUE, pr_url TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX unique_open_package ON submissions(upload_id) WHERE upload_id IS NOT NULL AND status NOT IN ('rejected','checks_failed');
CREATE UNIQUE INDEX unique_pending_version ON submissions(project_id,version) WHERE version IS NOT NULL AND kind='version' AND status NOT IN ('rejected','checks_failed');
CREATE INDEX submissions_queue ON submissions(status,created_at);
CREATE INDEX submissions_project ON submissions(project_id,created_at);
CREATE TABLE submission_reviews (
  id TEXT PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES submissions(id), reviewer_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')), note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE registry_sync_state (
  id INTEGER PRIMARY KEY CHECK(id=1), active_revision INTEGER NOT NULL DEFAULT 0, root_hash TEXT, root_etag TEXT,
  checked_at TEXT, synced_at TEXT, last_error TEXT
);
INSERT INTO registry_sync_state(id) VALUES(1);
CREATE TABLE registry_revisions (
  revision INTEGER PRIMARY KEY CHECK(revision > 0), root_hash TEXT NOT NULL, loaded_at TEXT
);
CREATE TABLE registry_projects (
  revision INTEGER NOT NULL REFERENCES registry_revisions(revision) ON DELETE CASCADE, id TEXT NOT NULL, internal_id TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)), project_type TEXT NOT NULL, status TEXT NOT NULL,
  name TEXT NOT NULL, search_text TEXT NOT NULL, license TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(revision,id), UNIQUE(revision,internal_id)
);
CREATE INDEX registry_search_updated ON registry_projects(revision,status,updated_at DESC,id);
CREATE INDEX registry_search_created ON registry_projects(revision,status,created_at DESC,id);
CREATE TABLE registry_categories (
  revision INTEGER NOT NULL REFERENCES registry_revisions(revision) ON DELETE CASCADE,
  id TEXT NOT NULL, name TEXT NOT NULL, name_zh TEXT, PRIMARY KEY(revision,id)
);
CREATE TABLE project_categories (
  revision INTEGER NOT NULL, project_id TEXT NOT NULL, category_id TEXT NOT NULL,
  PRIMARY KEY(revision,project_id,category_id), FOREIGN KEY(revision,project_id) REFERENCES registry_projects(revision,id) ON DELETE CASCADE,
  FOREIGN KEY(revision,category_id) REFERENCES registry_categories(revision,id) ON DELETE CASCADE
);
CREATE INDEX index_category_filter ON project_categories(revision,category_id,project_id);
CREATE TABLE project_tags (
  revision INTEGER NOT NULL, project_id TEXT NOT NULL, tag TEXT NOT NULL,
  PRIMARY KEY(revision,project_id,tag), FOREIGN KEY(revision,project_id) REFERENCES registry_projects(revision,id) ON DELETE CASCADE
);
CREATE INDEX index_tag_filter ON project_tags(revision,tag,project_id);
CREATE TABLE project_versions (
  revision INTEGER NOT NULL, project_id TEXT NOT NULL, version TEXT NOT NULL, file_id TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)), api_version TEXT NOT NULL, channel TEXT NOT NULL,
  published_at TEXT NOT NULL, revoked_reason TEXT,
  PRIMARY KEY(revision,project_id,version), UNIQUE(revision,file_id),
  FOREIGN KEY(revision,project_id) REFERENCES registry_projects(revision,id) ON DELETE CASCADE
);
CREATE INDEX project_version_order ON project_versions(revision,project_id,published_at DESC);
CREATE TABLE registry_revocations (
  revision INTEGER NOT NULL REFERENCES registry_revisions(revision) ON DELETE CASCADE, project_id TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL, revoked_at TEXT NOT NULL, PRIMARY KEY(revision,project_id,version)
);

CREATE TABLE favorites (
  user_id TEXT NOT NULL REFERENCES users(id), project_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,project_id)
);
CREATE INDEX favorites_project ON favorites(project_id);
CREATE TABLE collections (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  is_public INTEGER NOT NULL CHECK(is_public IN(0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX collections_user ON collections(user_id,is_public,created_at);
CREATE TABLE collection_items (
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(collection_id,project_id)
);
CREATE TABLE follows (
  user_id TEXT NOT NULL REFERENCES users(id), followed_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(user_id,followed_id), CHECK(user_id <> followed_id)
);
CREATE INDEX followers_target ON follows(followed_id);
CREATE TABLE comments (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK(status IN ('visible','deleted','hidden')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX comments_project ON comments(project_id,status,created_at DESC);
CREATE TABLE reports (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), target_type TEXT NOT NULL CHECK(target_type IN ('project','version','comment','user')),
  target_id TEXT NOT NULL, category TEXT NOT NULL, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
  resolution TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT
);
CREATE INDEX reports_queue ON reports(status,created_at);
CREATE UNIQUE INDEX report_once ON reports(user_id,target_type,target_id) WHERE status='open';
CREATE TABLE notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), type TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)),
  read_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX notifications_inbox ON notifications(user_id,created_at DESC);
CREATE TABLE featured_projects (project_id TEXT PRIMARY KEY, position INTEGER NOT NULL);
CREATE TABLE download_events (
  file_id TEXT NOT NULL, project_id TEXT NOT NULL, day TEXT NOT NULL, fingerprint TEXT NOT NULL,
  PRIMARY KEY(file_id,day,fingerprint)
);
CREATE INDEX download_event_expiry ON download_events(day);
CREATE TABLE download_daily_stats (
  day TEXT NOT NULL, project_id TEXT NOT NULL, file_id TEXT NOT NULL, link_requests INTEGER NOT NULL DEFAULT 0,
  github_release_downloads INTEGER, confirmed_transfers INTEGER, PRIMARY KEY(day,file_id)
);
CREATE INDEX download_stats_project ON download_daily_stats(project_id,day);
CREATE TRIGGER aggregate_download AFTER INSERT ON download_events BEGIN
  INSERT INTO download_daily_stats(day,project_id,file_id,link_requests)
  VALUES(new.day,new.project_id,new.file_id,1)
  ON CONFLICT(day,file_id) DO UPDATE SET link_requests=link_requests+1;
END;
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id), action TEXT NOT NULL,
  target_id TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(data)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX audit_recent ON audit_logs(created_at DESC);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY, event TEXT NOT NULL, processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE rate_limits (
  scope TEXT NOT NULL, subject TEXT NOT NULL, window INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(scope,subject,window)
);
CREATE INDEX rate_expiry ON rate_limits(window);
CREATE TABLE category_requests (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, name_zh TEXT, changed_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
