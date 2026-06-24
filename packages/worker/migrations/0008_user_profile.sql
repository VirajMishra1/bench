-- ── user profile fields (bio + social handle) ───────────────────────
ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE users ADD COLUMN x_handle TEXT;
