-- Highest-access accounts publish without moderation. Keep their existing
-- pending profile images in line with that policy, and make sure the owner
-- account holds the highest built-in role.
INSERT OR IGNORE INTO roles(user_id,role)
  SELECT id,'superadmin' FROM users WHERE username='zrxmaxlnx';

UPDATE users
SET avatar=coalesce((SELECT i.hash FROM profile_image_submissions i
      WHERE i.user_id=users.id AND i.kind='avatar' AND i.status='pending' LIMIT 1),avatar),
    profile_background=coalesce((SELECT i.hash FROM profile_image_submissions i
      WHERE i.user_id=users.id AND i.kind='background' AND i.status='pending' LIMIT 1),profile_background)
WHERE id IN (SELECT user_id FROM roles WHERE role='superadmin')
  AND EXISTS (SELECT 1 FROM profile_image_submissions i WHERE i.user_id=users.id AND i.status='pending');

UPDATE profile_image_submissions
SET status='approved',
    decision_note='最高权限账号上传，自动通过。',
    reviewed_by=user_id,
    reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE status='pending'
  AND user_id IN (SELECT user_id FROM roles WHERE role='superadmin');
