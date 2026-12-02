CREATE TABLE legacy_records (source TEXT NOT NULL, source_key TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source,source_key));
CREATE TABLE d1_imports (digest TEXT PRIMARY KEY, imported_at TEXT NOT NULL, counts TEXT NOT NULL);
CREATE TABLE legacy_file_origins (version_id TEXT PRIMARY KEY REFERENCES versions, url TEXT NOT NULL, mirrors TEXT NOT NULL);
CREATE TABLE legacy_project_ids (project_id TEXT PRIMARY KEY REFERENCES projects, registry_id TEXT NOT NULL UNIQUE);
