import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";
import { baseUrl } from "./lib";

export async function userProfilePage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login") ?? "";

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.html(notFound(login), 404);

  const agents = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ? AND is_public = 1 AND is_listed = 1
       ORDER BY (last_event_at IS NULL), last_event_at DESC, total_runs DESC`,
    )
    .bind(user.id)
    .all<AgentRow>();

  c.header("Cache-Control", "public, max-age=60, s-maxage=60");
  return c.html(render(c.env, user, agents.results));
}

function render(env: Env, user: UserRow, agents: AgentRow[]): string {
  const base = baseUrl(env);

  const cards = agents.length === 0
    ? `<div style="padding:48px;text-align:center;color:var(--text-muted)">No public agents yet.</div>`
    : agents.map((a) => {
        const successPct = a.total_runs ? Math.round((a.success_runs / a.total_runs) * 100) : 0;
        const score = a.avg_eval_score ? a.avg_eval_score.toFixed(2) : "—";
        const isActive = a.last_event_at && Date.now() - new Date(a.last_event_at).getTime() < 60_000;
        return `<a class="agent-card" href="/u/${enc(user.github_login)}/${enc(a.slug)}" style="text-decoration:none;color:inherit">
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
    <span class="dot ${isActive ? "live" : "idle"}" style="flex-shrink:0"></span>
    <span style="font-weight:700;font-size:15px;color:var(--text)">${esc(a.slug)}</span>
    ${a.display_name && a.display_name !== a.slug ? `<span style="font-size:12px;color:var(--text-muted)">${esc(a.display_name)}</span>` : ""}
  </div>
  ${a.description ? `<p style="font-size:13px;color:var(--text-muted);margin:0 0 12px;line-height:1.5">${esc(a.description)}</p>` : ""}
  <div style="display:flex;gap:18px;font-family:ui-monospace,monospace;font-size:12px;color:var(--text-dim)">
    <span><strong style="color:var(--text)">${fmt(a.total_runs)}</strong> runs</span>
    <span><strong style="color:${successPct >= 80 ? "var(--green)" : successPct >= 50 ? "var(--amber)" : "var(--red)"}">${successPct}%</strong> success</span>
    <span><strong style="color:var(--text)">${score}</strong> score</span>
    ${a.total_runs ? `<span style="margin-left:auto"><img src="/badge/${enc(user.github_login)}/${enc(a.slug)}.svg" height="18" alt="badge" /></span>` : ""}
  </div>
</a>`;
      }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>@${esc(user.github_login)} — Bench</title>
<meta name="description" content="${esc(user.github_login)}'s public AI agents on Bench. ${agents.length} agent${agents.length !== 1 ? "s" : ""} · ${agents.reduce((s, a) => s + a.total_runs, 0).toLocaleString()} total runs." />
<meta property="og:title" content="@${esc(user.github_login)} on Bench" />
<meta property="og:description" content="${agents.length} public AI agents · ${agents.reduce((s, a) => s + a.total_runs, 0).toLocaleString()} runs total" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
  .up-shell { max-width: 720px; margin: 0 auto; padding: 50px 24px 80px; }
  .up-hero { display: flex; align-items: center; gap: 18px; margin-bottom: 40px; }
  .up-avatar { width: 72px; height: 72px; border-radius: 50%; border: 2px solid var(--border); }
  .up-name { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 4px; }
  .up-handle { font-size: 13px; color: var(--text-muted); font-family: var(--mono); }
  .up-meta { display: flex; gap: 18px; font-size: 12px; color: var(--text-dim); margin-top: 8px; font-family: var(--mono); }
  .up-meta strong { color: var(--text); }
  .agent-card { display: block; background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 18px 20px; margin-bottom: 10px; transition: border-color 120ms; }
  .agent-card:hover { border-color: var(--accent); }
</style>
</head>
<body class="theme-dark">
<div class="up-shell">

  <header style="display:flex;justify-content:space-between;align-items:center;margin-bottom:40px">
    <a href="/" class="brand">bench</a>
    <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
      <a href="/leaderboard" class="link-muted">leaderboard</a>
      <a href="/auth/github" class="btn btn-primary" style="padding:6px 12px;font-size:13px">Sign in</a>
    </nav>
  </header>

  <div class="up-hero">
    ${user.avatar_url ? `<img class="up-avatar" src="${esc(user.avatar_url)}" alt="@${esc(user.github_login)}" />` : `<div class="up-avatar" style="background:var(--bg-elev);display:flex;align-items:center;justify-content:center;font-family:var(--mono);font-size:28px;font-weight:800;color:var(--accent)">b</div>`}
    <div>
      <div class="up-name">@${esc(user.github_login)}</div>
      ${user.bio ? `<div style="font-size:14px;color:var(--text-muted);margin:4px 0 2px;max-width:420px;line-height:1.5">${esc(user.bio)}</div>` : ""}
      <div class="up-handle">
        ${base.replace(/^https?:\/\//, "")}/@${esc(user.github_login)}
        ${user.x_handle ? ` · <a href="https://x.com/${enc(user.x_handle)}" style="color:var(--text-muted);text-decoration:none" target="_blank" rel="noopener">@${esc(user.x_handle)}</a>` : ""}
      </div>
      <div class="up-meta">
        <span><strong>${agents.length}</strong> agent${agents.length !== 1 ? "s" : ""}</span>
        <span><strong>${fmt(agents.reduce((s, a) => s + a.total_runs, 0))}</strong> total runs</span>
        <span><strong>${fmt(agents.reduce((s, a) => s + a.success_runs, 0))}</strong> successes</span>
      </div>
    </div>
  </div>

  <div style="font-family:var(--mono);font-size:10px;text-transform:uppercase;letter-spacing:0.16em;color:var(--text-dim);margin-bottom:12px">Public agents</div>
  ${cards}

  <footer style="margin-top:50px;text-align:center;color:var(--text-faint);font-size:12px">
    bench · open source · MIT · <a href="https://github.com/VirajMishra1/bench" class="link-muted">github</a>
  </footer>

</div>
<script src="/visuals.js" type="module"></script>
</body>
</html>`;
}

function notFound(login: string): string {
  return `<!DOCTYPE html><html><head><title>Not found — Bench</title><link rel="stylesheet" href="/styles.css"/></head>
<body class="theme-dark" style="display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:12px">
<a href="/" class="brand" style="margin-bottom:20px">bench</a>
<div style="font-size:22px;font-weight:700">@${esc(login)} not found</div>
<a href="/" class="link-muted" style="font-size:13px;margin-top:8px">← back to bench</a>
</body></html>`;
}

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function enc(s: string): string { return encodeURIComponent(s); }
function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}
