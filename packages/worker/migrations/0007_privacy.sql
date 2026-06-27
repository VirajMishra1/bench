-- ── Privacy controls (4.23) ──────────────────────────────────────────
ALTER TABLE agents ADD COLUMN hide_inputs  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN hide_outputs INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users  ADD COLUMN private_by_default INTEGER NOT NULL DEFAULT 0;
