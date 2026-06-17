import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./types";

export { AgentDO } from "./do/agent";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", cors());
app.use("/ingest", cors());

// ── Health ───────────────────────────────────────────────────────────
app.get("/api/health", (c) => c.json({ ok: true, service: "bench", ts: new Date().toISOString() }));

// ── Ingest (SDK posts events here) ───────────────────────────────────
// app.post("/ingest", ingestHandler);  // wired Day 2

// ── Agents CRUD ──────────────────────────────────────────────────────
// app.get("/api/agents", ...);          // wired Day 2

// ── Realtime (SSE) ───────────────────────────────────────────────────
// app.get("/api/agents/:id/stream", ...);  // wired Day 3

// ── GitHub OAuth ─────────────────────────────────────────────────────
// app.get("/auth/github", ...);         // wired Day 3
// app.get("/auth/github/callback", ...); // wired Day 3

// ── Public profile (server-rendered HTML) ────────────────────────────
// app.get("/@:login/:slug", profileHandler);  // wired Day 4

// ── Badge SVG ────────────────────────────────────────────────────────
// app.get("/badge/@:login/:slug.svg", badgeHandler);  // wired Day 4

// ── Static fallback ──────────────────────────────────────────────────
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default { fetch: app.fetch };
