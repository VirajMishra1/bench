import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";
import { baseUrl } from "./lib";

/**
 * GET /embed/:login/:slug — iframe-friendly mini-dashboard.
 *
 * Sized via ?size=sm|md|lg, themed via ?theme=dark|light (default: dark).
 * No X-Frame-Options header → embeddable in any Substack/Notion/blog.
 * Auto-refreshes every 30 seconds.
 */
export async function embedHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");
  const size = (c.req.query("size") ?? "md") as "sm" | "md" | "lg";
  const theme = (c.req.query("theme") ?? "dark") as "dark" | "light";

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.html(renderError("user not found", theme), 404);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.html(renderError("agent not found", theme), 404);

  const profileUrl = `${baseUrl(c.env)}/u/${user.github_login}/${agent.slug}`;
  const successRate = agent.total_runs ? agent.success_runs / agent.total_runs : 0;
  const isActive = agent.last_event_at &&
    Date.now() - new Date(agent.last_event_at).getTime() < 60_000;

  const html = renderEmbed({
    agent,
    user,
    profileUrl,
    successRate,
    isActive: !!isActive,
    size,
    theme,
  });

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=30, s-maxage=30",
      // Explicitly allow framing — overrides any global frame-deny.
      "X-Frame-Options": "ALLOWALL",
      "Content-Security-Policy": "frame-ancestors *",
    },
  });
}

function renderEmbed(p: {
  agent: AgentRow;
  user: UserRow;
  profileUrl: string;
  successRate: number;
  isActive: boolean;
  size: "sm" | "md" | "lg";
  theme: "dark" | "light";
}): string {
  const { agent, user, profileUrl, successRate, isActive, size, theme } = p;

  const tokens = theme === "light"
    ? { bg: "#ffffff", elev: "#f4f4f5", border: "#e4e4e7", text: "#18181b", muted: "#71717a", accent: "#ea580c", green: "#10b981", faint: "#a1a1aa" }
    : { bg: "#0a0a0c", elev: "#111114", border: "rgba(255,255,255,.08)", text: "#f4f4f5", muted: "#a1a1aa", accent: "#fb923c", green: "#10b981", faint: "#52525b" };

  const cost = agent.total_cost_usd;
  const costStr = cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
  const successPct = `${Math.round(successRate * 100)}%`;
  const scoreStr = agent.avg_eval_score ? agent.avg_eval_score.toFixed(2) : "—";

  const small = size === "sm";
  const large = size === "lg";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="refresh" content="30" />
<title>${escape(agent.slug)} · bench</title>
<style>
  :root { color-scheme: ${theme}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: ${tokens.bg}; color: ${tokens.text}; font-family: 'Inter', ui-sans-serif, system-ui, sans-serif; font-size: ${small ? "12px" : "13px"}; }
  a { color: inherit; text-decoration: none; }
  .embed-card { padding: ${small ? "10px 12px" : large ? "18px 22px" : "14px 16px"}; height: 100vh; display: flex; flex-direction: column; gap: ${small ? "6px" : "10px"}; }
  .embed-head { display: flex; align-items: center; gap: 8px; }
  .embed-head .dot { width: 7px; height: 7px; border-radius: 50%; background: ${isActive ? tokens.green : tokens.faint}; flex-shrink: 0; ${isActive ? "animation: pulse 2s infinite;" : ""} }
  @keyframes pulse { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:0.4; transform:scale(0.8); } }
  .embed-head .handle { color: ${tokens.muted}; font-size: ${small ? "10.5px" : "11.5px"}; font-family: ui-monospace, monospace; }
  .embed-head .slug { color: ${tokens.text}; font-weight: 600; font-family: ui-monospace, monospace; font-size: ${small ? "12px" : "13px"}; }
  .embed-head .brand { margin-left: auto; color: ${tokens.muted}; font-size: ${small ? "10.5px" : "11px"}; }
  .embed-head .brand strong { color: ${tokens.accent}; font-weight: 600; }
  .stats { display: grid; grid-template-columns: repeat(${small ? "2" : "4"}, 1fr); gap: ${small ? "6px" : "10px"}; }
  .stat { background: ${tokens.elev}; border: 1px solid ${tokens.border}; border-radius: 10px; padding: ${small ? "8px 10px" : "10px 12px"}; }
  .stat .l { font-size: ${small ? "9px" : "9.5px"}; text-transform: uppercase; letter-spacing: 0.12em; color: ${tokens.muted}; margin-bottom: 4px; }
  .stat .v { font-size: ${small ? "16px" : large ? "22px" : "19px"}; font-family: ui-monospace, monospace; font-weight: 600; }
  .events-row { display: flex; gap: 3px; flex-wrap: wrap; align-items: center; min-height: ${small ? "14px" : "18px"}; }
  .event-dot { width: 10px; height: 10px; border-radius: 3px; }
  .footer { display: flex; justify-content: space-between; align-items: center; font-size: ${small ? "9.5px" : "10.5px"}; color: ${tokens.muted}; margin-top: auto; padding-top: 4px; border-top: 1px solid ${tokens.border}; }
</style>
</head>
<body>
  <a href="${profileUrl}" target="_top" class="embed-card">
    <div class="embed-head">
      <span class="dot"></span>
      <span class="handle">@${escape(user.github_login)} /</span>
      <span class="slug">${escape(agent.slug)}</span>
      <span class="brand"><strong>🎯</strong> bench</span>
    </div>

    <div class="stats">
      <div class="stat">
        <div class="l">runs</div>
        <div class="v">${formatNumber(agent.total_runs)}</div>
      </div>
      <div class="stat">
        <div class="l">success</div>
        <div class="v">${successPct}</div>
      </div>
      ${small ? "" : `
      <div class="stat">
        <div class="l">avg score</div>
        <div class="v">${scoreStr}</div>
      </div>
      <div class="stat">
        <div class="l">cost</div>
        <div class="v">${costStr}</div>
      </div>`}
    </div>

    <div class="footer">
      <span>${isActive ? "<strong style=\"color:" + tokens.green + "\">● Live</strong>" : (agent.last_event_at ? "Last event " + timeAgo(agent.last_event_at) + " ago" : "Idle")}</span>
      <span>${escape(agent.display_name)}</span>
    </div>
  </a>
</body>
</html>`;
}

function renderError(msg: string, theme: "dark" | "light"): string {
  const bg = theme === "light" ? "#ffffff" : "#0a0a0c";
  const fg = theme === "light" ? "#18181b" : "#f4f4f5";
  return `<!DOCTYPE html><html><head><style>html,body{margin:0;padding:20px;background:${bg};color:${fg};font-family:ui-sans-serif,system-ui}</style></head><body>🎯 <strong>${escape(msg)}</strong></body></html>`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}

function timeAgo(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  const s = Math.floor(d / 1000);
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
