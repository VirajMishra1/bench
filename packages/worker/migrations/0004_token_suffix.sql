-- Add api_token_suffix to surface a masked key in the dashboard.
-- Stores the last 4 chars of the raw bk_... token (NOT the hash).
-- Populated on next key rotation; NULL = token predates this column.
ALTER TABLE users ADD COLUMN api_token_suffix TEXT;
