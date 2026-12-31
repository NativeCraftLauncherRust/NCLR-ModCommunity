-- Distinguish an icon shipped inside an .hmod from the generated letter fallback.
-- The project icon follows the newest published package with its own artwork;
-- packages without an embedded icon keep the existing project icon.
ALTER TABLE uploads ADD COLUMN embedded_icon TEXT REFERENCES media;

-- Every non-null icon stored before this migration came from an older package.
UPDATE uploads SET embedded_icon=icon WHERE icon IS NOT NULL;

-- Bring existing projects in line with their newest published icon-bearing release.
UPDATE projects
SET icon=(
  SELECT u.embedded_icon
  FROM versions v JOIN uploads u ON u.id=v.upload_id
  WHERE v.project_id=projects.id AND v.status='published' AND u.embedded_icon IS NOT NULL
  ORDER BY v.published_at DESC,v.id DESC LIMIT 1
)
WHERE EXISTS(
  SELECT 1
  FROM versions v JOIN uploads u ON u.id=v.upload_id
  WHERE v.project_id=projects.id AND v.status='published' AND u.embedded_icon IS NOT NULL
);
