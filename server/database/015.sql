-- A seat identifies one admission, even if the same user leaves and rejoins.
ALTER TABLE launcher_rooms ADD COLUMN lobby INTEGER NOT NULL DEFAULT 0 CHECK(lobby IN (0,1));
ALTER TABLE launcher_room_members ADD COLUMN seat TEXT;
ALTER TABLE launcher_room_members ADD COLUMN ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1));
ALTER TABLE launcher_room_members ADD COLUMN lease_until INTEGER;
ALTER TABLE launcher_room_members ADD COLUMN ticket_hash TEXT;
UPDATE launcher_room_members SET seat=lower(hex(randomblob(16)));
CREATE UNIQUE INDEX launcher_seat ON launcher_room_members(seat);
CREATE INDEX launcher_lease ON launcher_room_members(lease_until) WHERE lease_until IS NOT NULL;

CREATE TABLE launcher_room_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES launcher_rooms ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 300),
  sent_at INTEGER NOT NULL
);
CREATE INDEX launcher_chat_window ON launcher_room_chat(room_id,id);
CREATE TABLE launcher_room_kicks (
  room_id TEXT NOT NULL REFERENCES launcher_rooms ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY(room_id,user_id)
);
CREATE TRIGGER launcher_end_lobby AFTER UPDATE OF status ON launcher_rooms
WHEN NEW.status IN ('failed','closed')
BEGIN
  DELETE FROM launcher_room_chat WHERE room_id=NEW.id;
  DELETE FROM launcher_room_kicks WHERE room_id=NEW.id;
  DELETE FROM launcher_room_members WHERE room_id=NEW.id;
END;
