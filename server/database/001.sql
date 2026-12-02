CREATE TABLE users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, display_name TEXT NOT NULL,
  password TEXT, email TEXT UNIQUE COLLATE NOCASE, email_verified INTEGER NOT NULL DEFAULT 0,
  bio TEXT NOT NULL DEFAULT '', avatar TEXT, private INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0, deletion_requested TEXT,
  preferences TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users,
  PRIMARY KEY(provider,subject), UNIQUE(user_id,provider));
CREATE TABLE roles (user_id TEXT NOT NULL REFERENCES users, role TEXT NOT NULL CHECK(role IN ('creator','reviewer','admin','superadmin')),
  PRIMARY KEY(user_id,role));
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, kind TEXT NOT NULL CHECK(kind IN ('web','app')),
  access_hash TEXT UNIQUE NOT NULL, refresh_hash TEXT UNIQUE, csrf TEXT,
  access_expires INTEGER NOT NULL, expires INTEGER NOT NULL, label TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE refresh_history (hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE);
CREATE TABLE recovery_codes (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users);
CREATE TABLE auth_challenges (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE rate_limits(scope TEXT NOT NULL, subject TEXT NOT NULL, window INTEGER NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY(scope,subject,window));

CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_zh TEXT NOT NULL);
INSERT INTO categories VALUES ('utility','Utility','实用工具'),('gameplay','Gameplay','玩法'),('visual','Visual','画面'),('library','Library','工具库');
CREATE TABLE tags (id TEXT PRIMARY KEY, label TEXT NOT NULL);
CREATE TABLE media (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, owner_id TEXT NOT NULL REFERENCES users,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE media_owners (hash TEXT REFERENCES media, user_id TEXT REFERENCES users, PRIMARY KEY(hash,user_id));
CREATE TABLE projects (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, internal_id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users, name TEXT NOT NULL, summary TEXT NOT NULL, description TEXT NOT NULL,
  category TEXT REFERENCES categories, tags TEXT NOT NULL DEFAULT '[]', license TEXT NOT NULL,
  icon TEXT REFERENCES media, screenshots TEXT NOT NULL DEFAULT '[]', source_url TEXT, issues_url TEXT,
  authors TEXT NOT NULL DEFAULT '[]', featured INTEGER,
  status TEXT NOT NULL CHECK(status IN ('draft','pending','published','unlisted','archived','revoked','rejected')),
  published_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX projects_catalog ON projects(status,updated_at DESC,id);
CREATE INDEX projects_owner ON projects(owner_id);
CREATE TABLE members (project_id TEXT REFERENCES projects, user_id TEXT REFERENCES users, PRIMARY KEY(project_id,user_id));
CREATE TABLE uploads (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, idem TEXT NOT NULL,
  filename TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), hash TEXT,
  status TEXT NOT NULL CHECK(status IN ('receiving','received','ready','failed','consumed','cancelled')),
  metadata TEXT, error TEXT, icon TEXT REFERENCES media, created INTEGER NOT NULL, expires INTEGER NOT NULL, UNIQUE(user_id,idem)
);
CREATE INDEX uploads_expiry ON uploads(expires);
CREATE TABLE objects (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE versions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, upload_id TEXT UNIQUE REFERENCES uploads,
  submitter TEXT NOT NULL REFERENCES users, version TEXT NOT NULL, name TEXT NOT NULL, changelog TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('stable','beta','alpha')), api TEXT NOT NULL,
  game_versions TEXT NOT NULL, nclr_versions TEXT NOT NULL, platforms TEXT NOT NULL,
  manifest TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL,
  object_hash TEXT REFERENCES objects, status TEXT NOT NULL CHECK(status IN ('pending','changes','rejected','published','archived','revoked')),
  note TEXT, published_at TEXT, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX versions_immutable ON versions(project_id,version) WHERE status NOT IN ('rejected','changes');
CREATE INDEX versions_lookup ON versions(project_id,status,published_at);
CREATE TABLE revocations (project_id TEXT REFERENCES projects, version TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY(project_id,version));
CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL, lease INTEGER, error TEXT);
CREATE INDEX jobs_claim ON jobs(state,available,lease);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY, actor TEXT REFERENCES users, action TEXT NOT NULL, target TEXT NOT NULL,
  data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TRIGGER audit_immutable_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER audit_immutable_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TABLE favorites (user_id TEXT REFERENCES users, project_id TEXT REFERENCES projects, created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,project_id));
CREATE INDEX favorites_project ON favorites(project_id,created_at);
CREATE TABLE follows (user_id TEXT REFERENCES users, followed_id TEXT REFERENCES users, created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,followed_id), CHECK(user_id<>followed_id));
CREATE INDEX follows_target ON follows(followed_id,user_id);
CREATE TABLE collections (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, name TEXT NOT NULL,
  description TEXT NOT NULL, cover TEXT REFERENCES media, public INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX collections_user ON collections(user_id,created_at);
CREATE TABLE collection_items (collection_id TEXT REFERENCES collections ON DELETE CASCADE, project_id TEXT REFERENCES projects,
  created_at TEXT NOT NULL, PRIMARY KEY(collection_id,project_id));
CREATE TABLE posts (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users, project_id TEXT REFERENCES projects,
  version_id TEXT REFERENCES versions, kind TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'visible', created_at TEXT NOT NULL);
CREATE INDEX posts_latest ON posts(status,created_at DESC);
CREATE TABLE comments (
  id TEXT PRIMARY KEY, author TEXT NOT NULL REFERENCES users, project_id TEXT REFERENCES projects, post_id TEXT REFERENCES posts,
  parent TEXT REFERENCES comments, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'visible',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK((project_id IS NULL)<>(post_id IS NULL))
);
CREATE INDEX comments_project ON comments(project_id,status,created_at);
CREATE INDEX comments_post ON comments(post_id,status,created_at);
CREATE TABLE reactions (user_id TEXT REFERENCES users, kind TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(user_id,kind,target));
CREATE INDEX reactions_target ON reactions(kind,target);
CREATE TABLE feedback (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, author TEXT NOT NULL REFERENCES users,
  category TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL);
CREATE INDEX feedback_project ON feedback(project_id,created_at);
CREATE TABLE feedback_replies (id TEXT PRIMARY KEY, feedback_id TEXT NOT NULL REFERENCES feedback,
  author TEXT NOT NULL REFERENCES users, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE reports (id TEXT PRIMARY KEY, author TEXT NOT NULL REFERENCES users, kind TEXT NOT NULL, target TEXT NOT NULL,
  reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX reports_dedup ON reports(author,kind,target) WHERE status='open';
CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, kind TEXT NOT NULL,
  data TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX notification_user ON notifications(user_id,created_at DESC);
CREATE TABLE announcements (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, active INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE analytics (day TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects, version_id TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, transfers INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,project_id,version_id));
CREATE INDEX analytics_project ON analytics(project_id,day);
CREATE VIRTUAL TABLE project_search USING fts5(id UNINDEXED, body, tokenize='trigram');
CREATE TABLE review_history(id TEXT PRIMARY KEY, version_id TEXT REFERENCES versions, reviewer TEXT REFERENCES users,
  decision TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL);
