-- Horizon official mods are a curated subset of published projects.
-- Only administrators can grant or revoke this flag (see /admin/projects/:id).
ALTER TABLE projects ADD COLUMN official INTEGER NOT NULL DEFAULT 0;
CREATE INDEX projects_official ON projects(official,published_at DESC);
