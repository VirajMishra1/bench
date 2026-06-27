-- Per-agent ingest keys: lets an owner scope SDK ingest to a single agent
-- instead of the account-wide bk_ token, and revoke that one agent's access
-- without rotating (and breaking) every other agent's ingest.
-- NULL hash = no agent key minted yet; ingest still works via the account
-- token. revoked_at non-NULL = key rejected at ingest even though the hash
-- is still on file (kept for audit, not reused).
ALTER TABLE agents ADD COLUMN ingest_key_hash TEXT;
ALTER TABLE agents ADD COLUMN ingest_key_suffix TEXT;
ALTER TABLE agents ADD COLUMN ingest_key_revoked_at TEXT;
CREATE UNIQUE INDEX idx_agents_ingest_key_hash ON agents(ingest_key_hash) WHERE ingest_key_hash IS NOT NULL;
