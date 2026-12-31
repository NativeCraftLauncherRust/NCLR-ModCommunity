-- Creator profile cover. NULL keeps the built-in gradient; a hash points at
-- an uploaded image the user owns. Older clients omit the field and keep it.
ALTER TABLE users ADD COLUMN profile_background TEXT;
