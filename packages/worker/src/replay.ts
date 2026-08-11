import type { Context } from "hono";
import type { Env } from "./types";
import { jsonForScript } from "./lib";

export async function replayPage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const taskId = c.req.param("taskId") ?? "";

  const task = await c.env.DB
    .prepare(
      `SELECT t.*, a.slug, a.display_name, a.hide_inputs, a.hide_outputs,
              a.hide_event_data, u.github_login
       FROM tasks t
       JOIN agents a ON a.id = t.agent_id
       JOIN users u ON u.id = a.user_id
       WHERE t.id = ? AND a.is_public = 1`,
    )
    .bind(taskId)
    .first<any>();

  if (!task) return c.html(notFound(taskId), 404);

  if (task.hide_inputs) task.input = null;
  if (task.hide_outputs) task.output = null;
  if (task.hide_inputs || task.hide_outputs) task.eval_reasoning = null;

  const events = await c.env.DB
    .prepare(
      `SELECT id, kind, ts, data FROM events
       WHERE task_id = ? ORDER BY ts ASC LIMIT 500`,
    )
    .bind(taskId)
    .all<any>();

  const subtasks = await c.env.DB
    .prepare(
      `SELECT id, name, status, started_at, ended_at, duration_ms, cost_usd, eval_score
       FROM tasks WHERE parent_task_id = ? ORDER BY started_at ASC`,
    )
    .bind(taskId)
    .all<any>();

  const publicEvents = events.results.map((event) => ({
    ...event,
    data: task.hide_event_data ? null : event.data,
  }));
  c.header("Cache-Control", "public, max-age=120, s-maxage=120");
  return c.html(render(task, publicEvents, subtasks.results));
}

function kindColor(kind: string): string {
  if (kind === "task.start") return "#60a5fa";
  if (kind === "task.end") return "#4ade80";
  if (kind === "task.log") return "#a78bfa";
  if (kind.startsWith("llm")) return "#fb923c";
  if (kind.startsWith("tool")) return "#fbbf24";
  return "#71717a";
}

function kindLabel(kind: string): string {
  const map: Record<string, string> = {
    "task.start": "start",
    "task.end": "end",
    "task.log": "log",
    "llm.call": "llm",
    "tool.use": "tool",
  };
  return map[kind] ?? kind;
}

function costSourceLabel(source: string | null | undefined): string {
  if (source === "estimated") return "estimated cost";
  if (source === "provider_reported") return "provider-billed cost";
  if (source === "manual") return "owner-reported cost";
  if (source === "mixed") return "mixed-source cost";
  return "cost";
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmtDur(ms: number | null): string {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

function render(task: any, events: any[], subtasks: any[]): string {
  const eventsJson = jsonForScript(events.map(e => ({
    id: e.id,
    kind: e.kind,
    ts: e.ts,
    data: e.data ? JSON.parse(e.data) : null,
  })));

  const subtaskRows = subtasks.map(s => `
    <div class="subtask-row" data-status="${esc(s.status)}">
      <span class="subtask-dot ${s.status === "success" ? "green" : s.status === "failed" ? "red" : ""}"></span>
      <span class="subtask-name">${esc(s.name)}</span>
      <span class="subtask-dur">${fmtDur(s.duration_ms)}</span>
      ${s.eval_score != null ? `<span class="subtask-score">${s.eval_score.toFixed(2)}</span>` : ""}
    </div>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Replay: ${esc(task.name)} — Bench</title>
<meta name="description" content="Task replay for ${esc(task.name)} by @${esc(task.github_login)}/${esc(task.slug)} on Bench."/>
<meta property="og:title" content="Bench replay: ${esc(task.name)}"/>
<meta property="og:description" content="${events.length} events · ${fmtDur(task.duration_ms)} · ${task.status}"/>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E"/>
<link rel="stylesheet" href="/styles.css"/>
<style>
  .rp-shell { max-width: 840px; margin: 0 auto; padding: 44px 24px 80px; }
  .rp-hero { margin: 28px 0 24px; }
  .rp-title { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 6px; }
  .rp-meta { display: flex; gap: 18px; font-family: var(--mono); font-size: 12px; color: var(--text-dim); flex-wrap: wrap; }
  .rp-meta .val { color: var(--text); font-weight: 600; }
  .status-pill { display: inline-block; padding: 2px 8px; border-radius: var(--radius); font-size: 11px; font-weight: 600; font-family: var(--mono); }
  .status-pill.success { background: rgba(74,222,128,.15); color: #4ade80; }
  .status-pill.failed { background: rgba(248,113,113,.15); color: #f87171; }
  .status-pill.running { background: rgba(96,165,250,.15); color: #60a5fa; }

  .scrubber-wrap { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 18px; margin-bottom: 16px; }
  .scrubber-bar { position: relative; height: 36px; background: #0a0a0d; border-radius: var(--radius); overflow: hidden; cursor: pointer; margin-bottom: 12px; }
  .scrubber-progress { position: absolute; left: 0; top: 0; height: 100%; background: rgba(229,9,20,.2); transition: width 0.1s; pointer-events: none; }
  .scrubber-tick { position: absolute; top: 0; width: 2px; height: 100%; border-radius: 1px; transform: translateX(-50%); cursor: pointer; transition: opacity 80ms; }
  .scrubber-tick:hover { opacity: 0.8 !important; }
  .scrubber-controls { display: flex; align-items: center; gap: 10px; }
  .scrubber-btn { padding: 6px 14px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg-elev); color: var(--text); font-family: var(--mono); font-size: 12px; cursor: pointer; transition: border-color 100ms; }
  .scrubber-btn:hover { border-color: var(--accent); }
  .scrubber-time { font-family: var(--mono); font-size: 12px; color: var(--text-muted); flex: 1; }

  .event-stream { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
  .event-row { display: flex; gap: 12px; align-items: flex-start; padding: 10px 16px; border-bottom: 1px solid var(--border); font-family: var(--mono); font-size: 12px; opacity: 0.25; transition: opacity 0.15s, background 0.1s; }
  .event-row.visible { opacity: 1; }
  .event-row.active { background: rgba(229,9,20,.06); }
  .event-row:last-child { border-bottom: none; }
  .ev-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; margin-top: 4px; }
  .ev-kind { font-size: 10px; font-weight: 700; min-width: 48px; color: var(--text-dim); }
  .ev-ts { font-size: 10px; color: var(--text-faint); flex-shrink: 0; }
  .ev-data { color: var(--text-muted); flex: 1; min-width: 0; word-break: break-word; }

  .subtask-row { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--border); font-family: var(--mono); font-size: 12px; }
  .subtask-row:last-child { border-bottom: none; }
  .subtask-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: var(--text-dim); }
  .subtask-dot.green { background: #4ade80; }
  .subtask-dot.red { background: #f87171; }
  .subtask-name { flex: 1; color: var(--text); }
  .subtask-dur { color: var(--text-dim); }
  .subtask-score { background: rgba(229,9,20,.15); color: var(--accent); padding: 1px 6px; border-radius: var(--radius); font-size: 11px; }

  .io-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
  .io-card { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
  .io-label { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); margin-bottom: 8px; }
  .io-body { font-family: var(--mono); font-size: 12px; color: var(--text-muted); white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow-y: auto; }
  @media (max-width: 600px) { .io-grid { grid-template-columns: 1fr; } }
</style>
</head>
<body class="theme-dark">
<div class="rp-shell">

  <header style="display:flex;justify-content:space-between;align-items:center">
    <a href="/" class="brand">bench</a>
    <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
      <a href="/u/${esc(task.github_login)}/${esc(task.slug)}" class="link-muted">@${esc(task.github_login)}/${esc(task.slug)}</a>
    </nav>
  </header>

  <div class="rp-hero">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <span class="status-pill ${esc(task.status)}">${esc(task.status)}</span>
      ${task.eval_score != null ? `<span style="font-size:12px;font-family:ui-monospace,monospace;background:rgba(251,146,60,.15);color:var(--accent);padding:2px 8px;border-radius:999px">score ${task.eval_score.toFixed(2)}</span>` : ""}
    </div>
    <div class="rp-title">${esc(task.name)}</div>
    <div class="rp-meta">
      <span><span class="val">${fmtDur(task.duration_ms)}</span> duration</span>
      <span><span class="val">${events.length}</span> events</span>
      ${task.cost_usd ? `<span><span class="val">$${task.cost_usd.toFixed(4)}</span> ${costSourceLabel(task.cost_source)}</span>` : ""}
      <span style="margin-left:auto;color:var(--text-faint)">${esc(task.started_at?.slice(0, 19).replace("T", " ") ?? "")}</span>
    </div>
    ${task.eval_reasoning ? `<div style="margin-top:10px;padding:10px 14px;background:rgba(251,146,60,.06);border:1px solid rgba(251,146,60,.2);border-radius:8px;font-size:12.5px;color:var(--text-muted);font-style:italic">"${esc(task.eval_reasoning)}"</div>` : ""}
  </div>

  <div class="io-grid">
    <div class="io-card">
      <div class="io-label">Input</div>
      <div class="io-body">${task.input ? esc(JSON.stringify(JSON.parse(task.input), null, 2)) : "—"}</div>
    </div>
    <div class="io-card">
      <div class="io-label">Output</div>
      <div class="io-body">${task.output ? esc(JSON.stringify(JSON.parse(task.output), null, 2)) : "—"}</div>
    </div>
  </div>

  ${subtasks.length ? `
  <div class="card" style="margin-bottom:16px">
    <div class="card-header">Subtasks <span class="muted">(${subtasks.length})</span></div>
    ${subtaskRows}
  </div>` : ""}

  <div class="scrubber-wrap">
    <div class="scrubber-bar" id="bar" onclick="scrubClick(event)">
      <div class="scrubber-progress" id="progress" style="width:0%"></div>
    </div>
    <div class="scrubber-controls">
      <button class="scrubber-btn" id="play-btn" onclick="togglePlay()">▶ Play</button>
      <span class="scrubber-time" id="scrub-time">0 / ${events.length} events</span>
      <button class="scrubber-btn" onclick="showAll()">Show all</button>
    </div>
  </div>

  <div class="card-header" style="margin-bottom:8px">Event stream <span class="muted">(${events.length})</span></div>
  <div class="event-stream" id="event-stream">
    ${events.map((e, i) => {
      const data = e.data ? (() => { try { return JSON.parse(e.data); } catch { return e.data; } })() : null;
      const dataStr = data ? (typeof data === "object" ? Object.entries(data).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("  ") : String(data)) : "";
      return `<div class="event-row" id="ev-${i}" data-i="${i}">
  <div class="ev-dot" style="background:${kindColor(e.kind)}"></div>
  <span class="ev-kind" style="color:${kindColor(e.kind)}">${kindLabel(e.kind)}</span>
  <span class="ev-ts">${esc(e.ts?.slice(11, 19) ?? "")}</span>
  <span class="ev-data">${esc(dataStr).slice(0, 200)}</span>
</div>`;
    }).join("")}
  </div>

  <footer style="margin-top:48px;text-align:center;color:var(--text-faint);font-size:12px">
    bench · <a href="/u/${esc(task.github_login)}/${esc(task.slug)}" class="link-muted">@${esc(task.github_login)}/${esc(task.slug)}</a>
  </footer>

</div>
<script>
const TOTAL = ${events.length};
let current = 0;
let playing = false;
let timer = null;

function setFrame(n) {
  current = Math.max(0, Math.min(TOTAL, n));
  document.getElementById('progress').style.width = (TOTAL ? (current/TOTAL)*100 : 0) + '%';
  document.getElementById('scrub-time').textContent = current + ' / ' + TOTAL + ' events';
  for (let i = 0; i < TOTAL; i++) {
    const row = document.getElementById('ev-' + i);
    if (!row) continue;
    row.classList.toggle('visible', i < current);
    row.classList.toggle('active', i === current - 1);
  }
  if (current > 0) {
    const row = document.getElementById('ev-' + (current-1));
    if (row) row.scrollIntoView({block:'nearest', behavior:'smooth'});
  }
}

function togglePlay() {
  playing = !playing;
  document.getElementById('play-btn').textContent = playing ? '⏸ Pause' : '▶ Play';
  if (playing) {
    if (current >= TOTAL) setFrame(0);
    step();
  } else {
    clearTimeout(timer);
  }
}

function step() {
  if (!playing || current >= TOTAL) { playing = false; document.getElementById('play-btn').textContent = '▶ Play'; return; }
  setFrame(current + 1);
  timer = setTimeout(step, 180);
}

function showAll() {
  playing = false; clearTimeout(timer);
  document.getElementById('play-btn').textContent = '▶ Play';
  setFrame(TOTAL);
}

function scrubClick(e) {
  const bar = document.getElementById('bar');
  const rect = bar.getBoundingClientRect();
  const pct = (e.clientX - rect.left) / rect.width;
  setFrame(Math.round(pct * TOTAL));
}

// Draw ticks on bar
(function() {
  const bar = document.getElementById('bar');
  const events = ${eventsJson};
  if (!events.length) return;
  const t0 = new Date(events[0].ts).getTime();
  const t1 = new Date(events[events.length-1].ts).getTime();
  const span = t1 - t0 || 1;
  events.forEach((ev, i) => {
    const pct = ((new Date(ev.ts).getTime() - t0) / span) * 100;
    const tick = document.createElement('div');
    tick.className = 'scrubber-tick';
    tick.style.left = pct + '%';
    tick.style.background = ${jsonForScript(events.map(e => kindColor(e.kind)))}[i] || '#71717a';
    tick.style.opacity = '0.7';
    tick.onclick = (e) => { e.stopPropagation(); setFrame(i+1); };
    bar.appendChild(tick);
  });
})();
</script>
<script src="/visuals.js" type="module"></script>
</body>
</html>`;
}

function notFound(taskId: string): string {
  return `<!DOCTYPE html><html><head><title>Not found — Bench</title><link rel="stylesheet" href="/styles.css"/></head>
<body class="theme-dark" style="display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:12px">
<a href="/" class="brand" style="margin-bottom:20px">bench</a>
<div style="font-size:22px;font-weight:700">Task not found</div>
<div style="font-family:ui-monospace,monospace;font-size:12px;color:var(--text-dim)">${esc(taskId)}</div>
<a href="/" class="link-muted" style="font-size:13px;margin-top:8px">← back to bench</a>
</body></html>`;
}
