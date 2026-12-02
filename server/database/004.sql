ALTER TABLE collections ADD COLUMN featured INTEGER;
CREATE TABLE favorite_history (
  day TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects,
  added INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,project_id)
);
CREATE INDEX favorite_history_project ON favorite_history(project_id,day);
