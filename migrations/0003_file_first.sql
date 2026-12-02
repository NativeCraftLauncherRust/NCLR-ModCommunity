-- Files selected before a project exists move into staged_uploads in the submission batch.
CREATE TABLE intake_uploads (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), object_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('package','icon','screenshot')),
  content_type TEXT NOT NULL, size INTEGER NOT NULL CHECK(size > 0), sha256 TEXT,
  status TEXT NOT NULL CHECK(status IN ('created','receiving','received','ready','expired')),
  expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  receiving_at INTEGER, package_metadata TEXT CHECK(package_metadata IS NULL OR json_valid(package_metadata))
);
CREATE INDEX intake_user ON intake_uploads(user_id,status);
CREATE INDEX intake_expiry ON intake_uploads(expires_at) WHERE status<>'expired';
ALTER TABLE staged_uploads ADD COLUMN receiving_at INTEGER;
ALTER TABLE staged_uploads ADD COLUMN package_metadata TEXT CHECK(package_metadata IS NULL OR json_valid(package_metadata));
ALTER TABLE staged_uploads ADD COLUMN published_media TEXT CHECK(published_media IS NULL OR json_valid(published_media));
ALTER TABLE submissions ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX submission_request ON submissions(user_id,request_id) WHERE request_id IS NOT NULL;

-- Registry treats SemVer build metadata as the same release.
CREATE INDEX submission_version_lookup ON submissions(project_id,kind,version);
CREATE TRIGGER submission_semver_insert BEFORE INSERT ON submissions
WHEN NEW.kind='version' AND NEW.version IS NOT NULL AND NEW.status NOT IN ('rejected','checks_failed')
BEGIN
  SELECT RAISE(ABORT,'duplicate_version_precedence') WHERE EXISTS (
    SELECT 1 FROM submissions s WHERE s.project_id=NEW.project_id AND s.kind='version'
      AND s.status NOT IN ('rejected','checks_failed')
      AND (s.version=substr(NEW.version,1,instr(NEW.version||'+','+')-1)
        OR s.version GLOB substr(NEW.version,1,instr(NEW.version||'+','+')-1)||'+*'));
END;
CREATE TRIGGER submission_semver_update BEFORE UPDATE OF version ON submissions
WHEN NEW.kind='version' AND NEW.version IS NOT NULL AND NEW.status NOT IN ('rejected','checks_failed')
BEGIN
  SELECT RAISE(ABORT,'duplicate_version_precedence') WHERE EXISTS (
    SELECT 1 FROM submissions s WHERE s.project_id=NEW.project_id AND s.kind='version' AND s.id<>NEW.id
      AND s.status NOT IN ('rejected','checks_failed')
      AND (s.version=substr(NEW.version,1,instr(NEW.version||'+','+')-1)
        OR s.version GLOB substr(NEW.version,1,instr(NEW.version||'+','+')-1)||'+*'));
END;
