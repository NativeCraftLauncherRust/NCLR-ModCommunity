-- Durable outbox for account and moderation email. The plaintext body (and
-- verification codes in particular) is never stored here: workers rebuild the
-- fixed NCLR template from the event and its structured data at delivery time.
CREATE TABLE email_outbox (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  recipient TEXT NOT NULL,
  user_id TEXT REFERENCES users ON DELETE SET NULL,
  data TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX email_outbox_pending ON email_outbox(status,created_at);
CREATE INDEX email_outbox_user ON email_outbox(user_id,created_at);
