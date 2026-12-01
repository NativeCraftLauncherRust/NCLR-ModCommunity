ALTER TABLE webhook_deliveries ADD COLUMN body_sha256 TEXT;
ALTER TABLE webhook_deliveries ADD COLUMN nonce TEXT;
CREATE UNIQUE INDEX webhook_body_dedup ON webhook_deliveries(body_sha256) WHERE body_sha256 IS NOT NULL;
