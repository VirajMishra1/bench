import type { Context } from "hono";
import type { Env, AgentRow, UserRow } from "./types";
import { baseUrl } from "./lib";

type SortBy = "runs" | "success" | "score" | "cost" | "active";

const SORTS: Record<SortBy, { label: string; sql: string }> = {
  runs:    { label: "most runs",          sql: "ORDER BY a.total_runs DESC" },
  success: { label: "highest success",    sql: "ORDER BY (CASE WHEN a.total_runs > 0 THEN CAST(a.success_runs AS REAL) / a.total_runs ELSE 0 END) DESC, a.total_runs DESC" },
  score:   { label: "highest avg score",  sql: "ORDER BY a.avg_eval_score DESC, a.total_runs DESC" },
  cost:    { label: "lowest cost / run",  sql: "ORDER BY (CASE WHEN a.total_runs > 0 THEN a.total_cost_usd / a.total_runs ELSE 999 END) ASC" },
  active:  { label: "most recently active", sql: "ORDER BY a.last_event_at DESC NULLS LAST" },
};

export const CATEGORIES = ["coding", "research", "writing", "data", "travel", "finance", "other"] as const;
type Category = typeof CATEGORIES[number];

export async function leaderboardPage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const sort = (c.req.query("sort") ?? "runs") as SortBy;
  const pathCat = c.req.param("category");
  const cat = (pathCat ?? c.req.query("cat")) as Category | undefined;
  const query = (c.req.query("q") ?? "").trim().slice(0, 100);
  const cfg = SORTS[sort] ?? SORTS.runs;

  const catFilter = cat && CATEGORIES.includes(cat as Category) ? `AND a.category = '${cat}'` : "";
  const modelFilter = c.req.query("model");
  const fwFilter = c.req.query("framework");
  let extraWhere = "";
  const extraBinds: string[] = [];
  if (modelFilter) { extraWhere += " AND a.model = ?"; extraBinds.push(modelFilter); }
  if (fwFilter) { extraWhere += " AND a.framework = ?"; extraBinds.push(fwFilter); }
  if (query) {
    const pattern = `%${query.toLowerCase()}%`;
    extraWhere += ` AND (
      LOWER(a.slug) LIKE ? OR LOWER(a.display_name) LIKE ?
      OR LOWER(COALESCE(a.description, '')) LIKE ?
      OR LOWER(COALESCE(a.category, '')) LIKE ?
      OR LOWER(COALESCE(a.model, '')) LIKE ?
      OR LOWER(COALESCE(a.framework, '')) LIKE ?
      OR LOWER(COALESCE(a.architecture, '')) LIKE ?
      OR LOWER(COALESCE(a.tools, '')) LIKE ?
      OR LOWER(u.github_login) LIKE ?
      OR EXISTS (
        SELECT 1 FROM agent_capability_manifests cm
        WHERE cm.agent_id = a.id
          AND cm.version = (
            SELECT MAX(cm2.version)
            FROM agent_capability_manifests cm2
            WHERE cm2.agent_id = a.id
          )
          AND LOWER(cm.manifest_json) LIKE ?
      )
    )`;
    extraBinds.push(...Array(10).fill(pattern));
  }
  const sql = `SELECT a.*, u.github_login, u.avatar_url
    FROM agents a JOIN users u ON u.id = a.user_id
    WHERE a.is_public = 1 AND a.is_listed = 1 AND a.total_runs > 0 ${catFilter}${extraWhere}
    ${cfg.sql} LIMIT 50`;

  const rows = extraBinds.length
    ? await c.env.DB.prepare(sql).bind(...extraBinds).all<AgentRow & { github_login: string; avatar_url: string | null }>()
    : await c.env.DB.prepare(sql).all<AgentRow & { github_login: string; avatar_url: string | null }>();

  return c.html(render({
    sort,
    sortLabel: cfg.label,
    rows: rows.results,
    cat: cat ?? null,
    query,
  }));
}

/**
 * GET /api/leaderboard?sort=runs&cat=coding&limit=20
 *
 * JSON version of the leaderboard. Public, cache-friendly (5 min CDN cache).
 */
export async function leaderboardApi(c: Context<{ Bindings: Env }>): Promise<Response> {
  const sort = (c.req.query("sort") ?? "runs") as SortBy;
  const cat = c.req.query("cat") as Category | undefined;
  const limit = Math.min(parseInt(c.req.query("limit") ?? "20", 10) || 20, 100);
  const cfg = SORTS[sort] ?? SORTS.runs;

  const catFilter = cat && CATEGORIES.includes(cat as Category) ? `AND a.category = '${cat}'` : "";
  const modelFilter = c.req.query("model");
  const fwFilter = c.req.query("framework");
  const query = (c.req.query("q") ?? "").trim().slice(0, 100);
  let extraWhere = "";
  const extraBinds: unknown[] = [];
  if (modelFilter) { extraWhere += " AND a.model = ?"; extraBinds.push(modelFilter); }
  if (fwFilter) { extraWhere += " AND a.framework = ?"; extraBinds.push(fwFilter); }
  if (query) {
    const pattern = `%${query.toLowerCase()}%`;
    extraWhere += ` AND (
      LOWER(a.slug) LIKE ? OR LOWER(a.display_name) LIKE ?
      OR LOWER(COALESCE(a.description, '')) LIKE ?
      OR LOWER(COALESCE(a.category, '')) LIKE ?
      OR LOWER(COALESCE(a.model, '')) LIKE ?
      OR LOWER(COALESCE(a.framework, '')) LIKE ?
      OR LOWER(COALESCE(a.architecture, '')) LIKE ?
      OR LOWER(COALESCE(a.tools, '')) LIKE ?
      OR LOWER(u.github_login) LIKE ?
      OR EXISTS (
        SELECT 1 FROM agent_capability_manifests cm
        WHERE cm.agent_id = a.id
          AND cm.version = (
            SELECT MAX(cm2.version)
            FROM agent_capability_manifests cm2
            WHERE cm2.agent_id = a.id
          )
          AND LOWER(cm.manifest_json) LIKE ?
      )
    )`;
    extraBinds.push(...Array(10).fill(pattern));
  }
  const sql = `SELECT a.slug, a.display_name, a.description, a.category,
                      a.total_runs, a.success_runs, a.total_cost_usd,
                      a.avg_eval_score, a.p50_latency_ms, a.last_event_at,
                      a.model, a.framework, a.architecture, a.tools,
                      u.github_login, u.avatar_url
    FROM agents a JOIN users u ON u.id = a.user_id
    WHERE a.is_public = 1 AND a.is_listed = 1 AND a.total_runs > 0 ${catFilter}${extraWhere}
    ${cfg.sql} LIMIT ?`;

  const binds = [...extraBinds, limit];
  const rows = await c.env.DB.prepare(sql).bind(...binds).all<any>();

  return c.json(
    {
      sort,
      category: cat ?? null,
      query: query || null,
      count: rows.results.length,
      agents: rows.results.map((a: any) => ({
        login: a.github_login,
        slug: a.slug,
        display_name: a.display_name,
        description: a.description,
        category: a.category,
        model: a.model ?? null,
        framework: a.framework ?? null,
        architecture: a.architecture ?? null,
        tools: (() => { try { return JSON.parse(a.tools || "[]"); } catch { return []; } })(),
        total_runs: a.total_runs,
        success_rate: a.total_runs ? a.success_runs / a.total_runs : 0,
        avg_eval_score: a.avg_eval_score,
        cost_per_run: a.total_runs ? a.total_cost_usd / a.total_runs : 0,
        p50_latency_ms: a.p50_latency_ms,
        last_event_at: a.last_event_at,
        url: `${baseUrl(c.env)}/u/${a.github_login}/${a.slug}`,
      })),
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
}

function render(p: {
  sort: SortBy;
  sortLabel: string;
  rows: any[];
  cat: string | null;
  query: string;
}): string {
  const tabs: SortBy[] = ["runs", "success", "score", "cost", "active"];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Agent directory — Bench</title>
<meta name="description" content="Browse public AI agents on Bench by observed production activity." />
<meta property="og:title" content="Bench Agent Directory" />
<meta property="og:description" content="Browse public agents by observed activity; verified benchmark results are reported separately." />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
  .lb-shell { max-width: 880px; margin: 0 auto; padding: 50px 24px 80px; }
  .lb-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 22px 0 22px; }
  .lb-tab { padding: 6px 12px; border-radius: var(--radius); border: 1px solid var(--border); color: var(--text-muted); font-size: 12px; font-family: var(--mono); text-decoration: none; transition: border-color 120ms, color 120ms; }
  .lb-tab:hover { color: var(--text); border-color: var(--border-strong); }
  .lb-tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .lb-table { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
  .lb-row { display: grid; grid-template-columns: 40px 1fr 80px 90px 90px 90px 120px; align-items: center; gap: 14px; padding: 14px 18px; border-bottom: 1px solid var(--border); font-family: var(--mono); font-size: 13px; }
  .lb-row:last-child { border-bottom: none; }
  .lb-row:hover { background: rgba(255,255,255,.025); }
  .lb-row.head { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); background: #08080a; }
  .lb-rank { color: var(--text-dim); font-weight: 600; font-family: ui-monospace, monospace; font-size: 12.5px; }
  .lb-agent { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .lb-agent .slug-link { color: var(--text); text-decoration: none; font-weight: 600; }
  .lb-agent .slug-link:hover { color: var(--accent); }
  .lb-agent .handle { color: var(--text-dim); font-size: 11.5px; }
  .lb-cell { color: var(--text); font-weight: 600; }
  .lb-cell.dim { color: var(--text-muted); font-weight: 400; }
  .lb-empty { padding: 60px; text-align: center; color: var(--text-muted); }
  @media (max-width: 720px) {
    .lb-row { grid-template-columns: 30px 1fr 70px 70px 70px; gap: 10px; padding: 12px 14px; font-size: 12px; }
    .lb-col-hide { display: none; }
  }
</style>
</head>
<body class="theme-dark">
  <div class="lb-shell">

    <header style="display:flex;justify-content:space-between;align-items:center">
      <a href="/" class="brand">bench</a>
      <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
        <a href="/benchmarks" class="link-muted">benchmarks</a>
        <a href="/" class="link-muted">home</a>
        <a id="lb-cta" href="/auth/github" class="btn btn-primary" style="padding:6px 12px;font-size:13px">Sign in</a>
      </nav>
    </header>

    <div style="margin-top:40px">
      <div class="muted" style="font-size:11.5px;letter-spacing:0.14em;text-transform:uppercase;margin-bottom:6px">Public agents</div>
      <h1 style="font-size:32px;margin:0 0 8px;letter-spacing:-0.02em">Agent directory</h1>
      <p class="muted" style="margin:0;max-width:620px">Browse public agents by <strong style="color:var(--text)">${p.sortLabel}</strong>. These are owner-workload observations, not controlled benchmark rankings; verified suite results are reported separately.</p>
    </div>

    <form method="get" action="/leaderboard" style="display:flex;align-items:center;gap:8px;margin-top:22px;margin-bottom:4px">
      <input type="hidden" name="sort" value="${escape(p.sort)}" />
      ${p.cat ? `<input type="hidden" name="cat" value="${escape(p.cat)}" />` : ""}
      <input id="lb-search" type="text" placeholder="Filter agents…" autocomplete="off"
        name="q" value="${escape(p.query)}" aria-label="Search all public agent metadata and capabilities"
        style="flex:1;max-width:280px;padding:7px 12px;border:1px solid var(--border);background:var(--bg-elev);color:var(--text);font-family:inherit;font-size:13px;outline:none"
        oninput="filterLb(this.value)" />
      <button class="btn btn-ghost" type="submit" style="padding:7px 11px">Search all</button>
    </form>
    <p class="muted" style="font-size:11px;margin:0 0 10px">Instantly filters these results; submit to search all public descriptions, recipes, and capabilities.</p>
    <div class="lb-tabs" style="margin-top:10px">
      ${tabs.map(t => `<a class="lb-tab ${t === p.sort ? "active" : ""}" href="?sort=${t}${p.cat ? `&cat=${encode(p.cat)}` : ""}${p.query ? `&q=${encode(p.query)}` : ""}">${SORTS[t].label}</a>`).join("")}
    </div>
    <div class="lb-tabs" style="margin-top:6px">
      <a class="lb-tab ${!p.cat ? "active" : ""}" href="?sort=${p.sort}${p.query ? `&q=${encode(p.query)}` : ""}">all</a>
      ${["coding","research","writing","data","travel","finance"].map(c => `<a class="lb-tab ${p.cat === c ? "active" : ""}" href="/agents/${c}">${c}</a>`).join("")}
    </div>

    <div class="lb-table">
      <div class="lb-row head">
        <div>#</div>
        <div>Agent</div>
        <div>Model</div>
        <div>Runs</div>
        <div class="lb-col-hide">Success</div>
        <div class="lb-col-hide" title="Self-reported LLM judge score, unverified and not comparable across task types">Score</div>
        <div class="lb-col-hide" style="text-align:right">Cost / run</div>
      </div>

      ${p.rows.length === 0 ? `<div class="lb-empty">${p.query ? `No public agents match “${escape(p.query)}”.` : "No public agents yet. Be the first to ship something."}</div>` :
        p.rows.map((r, i) => row(r, i)).join("")}
    </div>

    <footer style="margin-top:50px;text-align:center;color:var(--text-faint);font-size:12px">
      bench · open source · MIT · <a href="https://github.com/VirajMishra1/bench" class="link-muted">github</a>
    </footer>

  </div>
<script>
function filterLb(q) {
  const rows = document.querySelectorAll('.lb-row[data-q]');
  const lq = q.toLowerCase();
  rows.forEach(r => { r.style.display = (!lq || r.dataset.q.includes(lq)) ? '' : 'none'; });
}
</script>
<script src="/visuals.js" type="module"></script>
<script type="module">
(async () => {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) return;
    const me = await r.json();
    if (me && me.login) {
      const cta = document.querySelector("#lb-cta");
      if (cta) { cta.textContent = "dashboard"; cta.href = "/dashboard"; }
    }
  } catch {}
})();
</script>
</body>
</html>`;
}

function row(a: any, idx: number): string {
  const rank = idx + 1;
  const successPct = a.total_runs ? Math.round((a.success_runs / a.total_runs) * 100) : 0;
  const score = a.avg_eval_score ? a.avg_eval_score.toFixed(2) : "—";
  const costPerRun = a.total_runs ? a.total_cost_usd / a.total_runs : 0;
  const costStr = costPerRun < 0.01 ? `$${costPerRun.toFixed(4)}` : `$${costPerRun.toFixed(2)}`;

  const searchable = [
    a.slug, a.github_login, a.display_name, a.description, a.category,
    a.model, a.framework, a.architecture, a.tools,
  ].filter(Boolean).join(" ").toLowerCase();

  return `<a class="lb-row" href="/u/${encode(a.github_login)}/${encode(a.slug)}" data-q="${escape(searchable)}" style="text-decoration:none;color:inherit">
    <div class="lb-rank">${rank}</div>
    <div class="lb-agent">
      <span class="slug-link">${escape(a.slug)}</span>
      <span class="handle">@${escape(a.github_login)} · ${escape(a.display_name || a.slug)}</span>
    </div>
    <div class="lb-cell dim" style="font-size:11px">${escape(a.model || '—')}</div>
    <div class="lb-cell">${formatNumber(a.total_runs)}</div>
    <div class="lb-cell lb-col-hide ${successPct >= 80 ? "" : "dim"}">${successPct}%</div>
    <div class="lb-cell lb-col-hide">${score}</div>
    <div class="lb-cell lb-col-hide" style="text-align:right">${costStr}</div>
  </a>`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function encode(s: string): string {
  return encodeURIComponent(s);
}
