CREATE TABLE publish_tokens (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, last_used INTEGER
);
CREATE INDEX publish_tokens_project ON publish_tokens(project_id,expires);
-- Keep the opaque ID on old uploads after revocation, so they cannot change scope.
ALTER TABLE uploads ADD COLUMN publish_token_id TEXT;
CREATE TRIGGER revoke_tokens_on_transfer AFTER UPDATE OF owner_id ON projects
WHEN OLD.owner_id<>NEW.owner_id BEGIN
  DELETE FROM publish_tokens WHERE project_id=OLD.id;
END;
CREATE TRIGGER revoke_tokens_on_disable AFTER UPDATE OF disabled ON users
WHEN NEW.disabled=1 BEGIN
  DELETE FROM publish_tokens WHERE owner_id=NEW.id;
END;
