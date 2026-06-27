-- Separates "reachable via direct link" (is_public) from "shows up in
-- discovery surfaces" (is_listed): leaderboard, /api/recent, sitemap.xml,
-- and a user's /u/:login agent directory. Defaults to 1 so existing public
-- agents keep their current listing behavior; owners can unlist an agent
-- without making its profile/badge/replay/etc unreachable by direct link.
ALTER TABLE agents ADD COLUMN is_listed INTEGER NOT NULL DEFAULT 1;
