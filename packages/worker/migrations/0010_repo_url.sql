-- agents.repo_url has been read/written by application code since before
-- this migration existed. Production already has the column from a manual
-- ALTER; this file makes fresh databases match and gives the column a
-- migration-ledger entry. See RELEASING.md "Migration ledger reconciliation"
-- before running this against the remote database.
ALTER TABLE agents ADD COLUMN repo_url TEXT;
