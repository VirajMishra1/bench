// ── Shared helpers ────────────────────────────────────────────────────
const $ = (s, ctx = document) => ctx.querySelector(s);
const $$ = (s, ctx = document) => Array.from(ctx.querySelectorAll(s));
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
};
const fmt = (n) => {
  if (n == null || isNaN(n)) return "—";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
};
const fmtCost = (n) => {
  if (n == null || isNaN(n)) return "—";
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(4);
};
const fmtPct = (n) => {
  if (n == null || isNaN(n)) return "—";
  return (n * 100).toFixed(1) + "%";
};
const fmtMs = (n) => {
  if (n == null || isNaN(n) || n === 0) return "—";
  if (n >= 60000) return (n / 60000).toFixed(1) + "m";
  if (n >= 1000) return (n / 1000).toFixed(1) + "s";
  return n + "ms";
};
const timeAgo = (iso) => {
  if (!iso) return "—";
  const d = Date.now() - new Date(iso).getTime();
  const s = Math.floor(d / 1000);
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
};

async function copyText(text, button, successLabel = "Copied") {
  const original = button ? button.textContent : "";
  try {
    await navigator.clipboard.writeText(text);
    if (button) {
      button.textContent = successLabel;
      setTimeout(() => { button.textContent = original; }, 1800);
    }
  } catch {
    window.prompt("Copy this text:", text);
  }
}

function setInlineStatus(node, message, tone = "muted") {
  if (!node) return;
  node.textContent = message || "";
  node.style.color = tone === "error"
    ? "var(--error, #f87171)"
    : tone === "success"
      ? "var(--green, #10b981)"
      : "var(--text-dim, #9aa1ad)";
}

const ON_LANDING = window.location.pathname === "/" || window.location.pathname === "/index.html";
const ON_DASHBOARD = window.location.pathname.startsWith("/dashboard");

// ── SVG chevron (static, no user data) ────────────────────────────────
function makeChevronSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", "10");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("fill", "none");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M2 3.5L5 6.5L8 3.5");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

// ── Landing: live ticker + recent feed ────────────────────────────────
async function loadTicker() {
  try {
    const recent = await fetch("/api/recent").then((r) => r.json());
    const agents = recent.length;
    const tasksToday = recent.reduce((a, r) => a + (r.total_runs || 0), 0);
    const ta = $("#t-agents");
    const tt = $("#t-tasks");
    if (ta) ta.textContent = fmt(agents);
    if (tt) tt.textContent = fmt(tasksToday);
    return recent;
  } catch { return []; }
}

function renderRecent(recent) {
  const feed = $("#recent");
  if (!feed) return;
  while (feed.firstChild) feed.removeChild(feed.firstChild);

  if (!recent.length) {
    const empty = el("div", "live-row");
    empty.appendChild(el("span", "muted", "No public agents yet. Be the first → sign in with GitHub."));
    feed.appendChild(empty);
    return;
  }

  recent.forEach((r) => {
    const row = el("div", "live-row");
    const dot = el("span", "row-dot");
    dot.style.background = "#10b981";
    const handle = el("a", "row-handle", "@" + r.github_login + "/");
    handle.href = "/u/" + r.github_login + "/" + r.slug;
    handle.style.color = "inherit";
    const slug = el("a", "row-slug", r.slug);
    slug.href = "/u/" + r.github_login + "/" + r.slug;
    const meta = el("span", "row-meta", fmt(r.total_runs || 0) + " runs · " + timeAgo(r.last_event_at) + " ago");
    row.appendChild(dot);
    row.appendChild(handle);
    row.appendChild(slug);
    row.appendChild(meta);
    feed.appendChild(row);
  });
}

if (ON_LANDING) {
  (async () => {
    const recent = await loadTicker();
    renderRecent(recent);
    setInterval(async () => {
      const r = await loadTicker();
      renderRecent(r);
    }, 30_000);
  })();
}

// ── Dashboard: user info + agent list ─────────────────────────────────
async function loadMe() {
  try {
    const me = await fetch("/api/me").then((r) => {
      if (r.status === 401) {
        window.location.href = "/auth/github";
        return null;
      }
      return r.json();
    });
    return me;
  } catch { return null; }
}

function renderUser(me) {
  const holder = $("#dash-user");
  if (!holder || !me) return;
  while (holder.firstChild) holder.removeChild(holder.firstChild);
  if (me.avatar_url) {
    const img = document.createElement("img");
    img.src = me.avatar_url;
    img.alt = "";
    holder.appendChild(img);
  }
  holder.appendChild(el("span", "", "@" + me.login));

  const sep = el("span", "dim", "·");
  const userId = el("button", "btn-link dim", me.id);
  userId.type = "button";
  userId.title = "Copy your Bench user ID for agent allowlists";
  userId.setAttribute("aria-label", "Copy Bench user ID " + me.id);
  userId.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(me.id);
      userId.textContent = "Copied user ID";
      setTimeout(() => { userId.textContent = me.id; }, 1400);
    } catch {
      userId.textContent = "Copy failed";
      setTimeout(() => { userId.textContent = me.id; }, 1400);
    }
  });
  holder.appendChild(sep);
  holder.appendChild(userId);

  const sep2 = el("span", "dim", "·");
  sep2.style.cssText = "margin-left:auto;margin-right:4px";
  holder.appendChild(sep2);
  const out = el("a", "dim", "out");
  out.href = "#";
  out.style.fontSize = "11px";
  out.addEventListener("click", async (e) => {
    e.preventDefault();
    await fetch("/auth/signout", { method: "POST" });
    window.location.href = "/";
  });
  holder.appendChild(out);
}

async function loadAgents() {
  const response = await fetch("/api/agents");
  if (!response.ok) {
    throw new Error("Unable to load agents (" + response.status + ").");
  }
  const agents = await response.json();
  if (!Array.isArray(agents)) throw new Error("Bench returned an invalid agent list.");
  return agents;
}

let activationPollTimer = null;
let activationToken = null;
let activationLanguage = "ts";
let activationWasWaiting = false;

function activationSlug(value) {
  const cleaned = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || "my-agent";
}

function activationParts(language, token, slug) {
  const key = token || "";
  const displayKey = token || "<your saved Bench key>";
  const safeSlug = activationSlug(slug);
  const envLine = `export BENCH_KEY="${displayKey}"`;
  if (language === "py") {
    return {
      key,
      install: "pip install bench-observe",
      envLine,
      snippet: `from bench import observe
import asyncio
import os

agent = observe(
    api_key=os.environ["BENCH_KEY"],
    agent="${safeSlug}",
)

async def first_run(_task):
    return {"ok": True}

async def main():
    await agent.task("first-run", {"ready": True}, first_run)
    await agent.flush()

asyncio.run(main())`,
    };
  }

  return {
    key,
    install: "npm install @virajmishra1/bench-sdk",
    envLine,
    snippet: `import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY,
  agent: "${safeSlug}",
});

await agent.task("first-run", { ready: true }, async () => {
  return { ok: true };
});
await agent.flush();`,
  };
}

function activationBundle(language, token, slug) {
  const { install, envLine, snippet } = activationParts(language, token, slug);
  return `# 1. Install
${install}

# 2. Set your key
${envLine}

# 3. Add to your agent
${snippet}`;
}

function stopActivationPolling() {
  if (activationPollTimer) {
    window.clearInterval(activationPollTimer);
    activationPollTimer = null;
  }
}

function buildActivationStep(number, title, copy, state) {
  const step = el("div", "activation-step " + state);
  const mark = el("span", "activation-step-mark", state === "done" ? "✓" : number);
  mark.setAttribute("aria-hidden", "true");
  const body = el("div");
  body.appendChild(el("strong", "", title));
  body.appendChild(el("span", "", copy));
  step.appendChild(mark);
  step.appendChild(body);
  return step;
}

function renderActivationSetup(agents, me) {
  const holder = $("#activation-holder");
  if (!holder) return;
  while (holder.firstChild) holder.removeChild(holder.firstChild);

  const knownAgent = agents.find((a) => a.last_event_at) || agents[0] || null;
  const card = el("section", "card activation-card");
  card.setAttribute("aria-labelledby", "activation-title");

  const header = el("div", "activation-header");
  const headerCopy = el("div");
  headerCopy.appendChild(el("div", "activation-eyebrow", "First event setup"));
  const title = el("h2", "activation-title", knownAgent ? "Finish your first run." : "Connect your first agent.");
  title.id = "activation-title";
  headerCopy.appendChild(title);
  headerCopy.appendChild(el(
    "p",
    "activation-subtitle",
    "Copy the setup pieces you need, run your agent, and leave this page open. Bench will notice the first event automatically.",
  ));
  header.appendChild(headerCopy);
  header.appendChild(el("div", "activation-progress", knownAgent ? "2 of 3 complete" : "1 of 3 complete"));
  card.appendChild(header);

  const steps = el("div", "activation-steps");
  steps.appendChild(buildActivationStep(
    "1",
    "API key",
    activationToken ? "Ready and included below" : "Use your saved key or rotate it below",
    activationToken ? "done" : "active",
  ));
  steps.appendChild(buildActivationStep("2", "Instrument", knownAgent ? "Agent connected" : "Copy and run the setup", knownAgent ? "done" : "active"));
  steps.appendChild(buildActivationStep("3", "First run", "Waiting for a completed task", knownAgent ? "active" : ""));
  card.appendChild(steps);

  const controls = el("div", "activation-controls");
  const field = el("label", "activation-field");
  field.appendChild(el("span", "form-label", "Agent slug"));
  const slugInput = document.createElement("input");
  slugInput.className = "form-input";
  slugInput.type = "text";
  slugInput.value = knownAgent ? knownAgent.slug : "my-agent";
  slugInput.maxLength = 60;
  slugInput.pattern = "[a-zA-Z0-9_-]{1,60}";
  slugInput.autocomplete = "off";
  slugInput.setAttribute("aria-describedby", "activation-slug-help");
  field.appendChild(slugInput);
  const slugHelp = el("span", "agent-panel-copy", "Letters, numbers, hyphens, and underscores.");
  slugHelp.id = "activation-slug-help";
  field.appendChild(slugHelp);
  controls.appendChild(field);

  const tabs = el("div", "activation-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "SDK language");
  ["ts", "py"].forEach((language) => {
    const tab = el("button", "activation-tab", language === "ts" ? "TypeScript" : "Python");
    tab.type = "button";
    tab.dataset.language = language;
    tab.setAttribute("aria-pressed", language === activationLanguage ? "true" : "false");
    tabs.appendChild(tab);
  });
  controls.appendChild(tabs);
  card.appendChild(controls);

  const quickCopy = el("div", "activation-quick-copy");
  const keyButton = el("button", "btn btn-ghost btn-sm", "Copy API key");
  keyButton.type = "button";
  const installButton = el("button", "btn btn-ghost btn-sm", "Copy install command");
  installButton.type = "button";
  const envButton = el("button", "btn btn-ghost btn-sm", "Copy env line");
  envButton.type = "button";
  const snippetButton = el("button", "btn btn-ghost btn-sm", "Copy snippet");
  snippetButton.type = "button";
  quickCopy.appendChild(keyButton);
  quickCopy.appendChild(installButton);
  quickCopy.appendChild(envButton);
  quickCopy.appendChild(snippetButton);
  card.appendChild(quickCopy);

  if (!activationToken) {
    const keyNotice = el(
      "p",
      "agent-panel-copy",
      "Bench only shows a raw key once. Copy your saved key, or use the API key section below to rotate it. Placeholder key actions are disabled.",
    );
    keyNotice.setAttribute("role", "note");
    card.appendChild(keyNotice);
    keyButton.disabled = true;
    keyButton.title = "Rotate your API key below to receive a new one-time key.";
    envButton.disabled = true;
    envButton.title = "Add your saved Bench key before copying this line.";
  }

  const codeWrap = el("div", "activation-code-wrap");
  const codeBlock = el("pre", "code activation-code");
  const code = document.createElement("code");
  codeBlock.appendChild(code);
  const copyButton = el("button", "btn btn-primary btn-sm activation-copy", "Copy setup guide");
  copyButton.type = "button";
  codeWrap.appendChild(codeBlock);
  codeWrap.appendChild(copyButton);
  card.appendChild(codeWrap);

  const status = el("div", "activation-status");
  const statusDot = el("span", "activation-status-dot");
  statusDot.setAttribute("aria-hidden", "true");
  status.appendChild(statusDot);
  status.appendChild(el("span", "", "Listening for your first completed task…"));
  card.appendChild(status);

  let parts = activationParts(activationLanguage, activationToken, slugInput.value);

  function refreshBundle() {
    parts = activationParts(activationLanguage, activationToken, slugInput.value);
    code.textContent = activationBundle(activationLanguage, activationToken, slugInput.value);
  }

  slugInput.addEventListener("input", refreshBundle);
  tabs.addEventListener("click", (event) => {
    const tab = event.target.closest(".activation-tab");
    if (!tab) return;
    activationLanguage = tab.dataset.language;
    $$(".activation-tab", tabs).forEach((item) => {
      item.setAttribute("aria-pressed", item === tab ? "true" : "false");
    });
    refreshBundle();
  });
  copyButton.addEventListener("click", () => copyText(code.textContent, copyButton, "Guide copied"));
  keyButton.addEventListener("click", () => {
    if (parts.key) copyText(parts.key, keyButton, "Key copied");
  });
  installButton.addEventListener("click", () => copyText(parts.install, installButton, "Command copied"));
  envButton.addEventListener("click", () => {
    if (parts.key) copyText(parts.envLine, envButton, "Line copied");
  });
  snippetButton.addEventListener("click", () => copyText(parts.snippet, snippetButton, "Snippet copied"));
  refreshBundle();

  holder.appendChild(card);
  activationWasWaiting = true;
  startActivationPolling(me);
}

function renderActivationSuccess(agent, me) {
  const holder = $("#activation-holder");
  if (!holder) return;
  stopActivationPolling();
  while (holder.firstChild) holder.removeChild(holder.firstChild);

  const card = el("section", "card activation-card success");
  card.setAttribute("role", "status");
  const header = el("div", "activation-header");
  const copy = el("div");
  copy.appendChild(el("div", "activation-eyebrow", "First event received"));
  copy.appendChild(el("h2", "activation-title", (agent.display_name || agent.slug) + " is live."));
  copy.appendChild(el(
    "p",
    "activation-subtitle",
    fmt(agent.total_runs || 1) + " run" + ((agent.total_runs || 1) === 1 ? "" : "s") + " recorded. Your dashboard, profile, and README badge are ready.",
  ));
  header.appendChild(copy);
  header.appendChild(el("div", "activation-progress", "3 of 3 complete"));
  card.appendChild(header);

  const actions = el("div", "activation-success-actions");
  const profileUrl = window.location.origin + "/u/" + me.login + "/" + agent.slug;
  const badgeUrl = window.location.origin + "/badge/" + me.login + "/" + agent.slug + ".svg";
  const profileLink = document.createElement("a");
  profileLink.className = "btn btn-primary btn-sm";
  profileLink.href = profileUrl;
  profileLink.textContent = "Open public profile →";
  const badgeButton = el("button", "btn btn-ghost btn-sm", "Copy README badge");
  badgeButton.type = "button";
  badgeButton.addEventListener("click", () => {
    copyText("[![" + agent.slug + "](" + badgeUrl + ")](" + profileUrl + ")", badgeButton);
  });
  const dismissButton = el("button", "btn btn-ghost btn-sm", "Done");
  dismissButton.type = "button";
  dismissButton.addEventListener("click", () => {
    holder.hidden = true;
  });
  actions.appendChild(profileLink);
  actions.appendChild(badgeButton);
  actions.appendChild(dismissButton);
  card.appendChild(actions);
  holder.appendChild(card);
}

function renderActivation(agents, me) {
  const completed = agents.find((a) => (a.total_runs || 0) > 0);
  if (completed) {
    if (activationWasWaiting) renderActivationSuccess(completed, me);
    return;
  }
  renderActivationSetup(agents, me);
}

function startActivationPolling(me) {
  if (activationPollTimer) return;
  activationPollTimer = window.setInterval(async () => {
    if (document.hidden) return;
    let agents;
    try {
      agents = await loadAgents();
    } catch {
      return;
    }
    const completed = agents.find((a) => (a.total_runs || 0) > 0);
    if (!completed) return;
    renderAggStats(agents);
    renderAgents(agents, me);
    renderActivationSuccess(completed, me);
  }, 5000);
}

// ── Aggregate stats ────────────────────────────────────────────────────
function renderAggStats(agents) {
  const totalRuns = agents.reduce((s, a) => s + (a.total_runs || 0), 0);
  const totalSuccess = agents.reduce((s, a) => s + (a.success_runs || 0), 0);
  const totalCost = agents.reduce((s, a) => s + (a.total_cost_usd || 0), 0);
  const successRate = totalRuns > 0 ? totalSuccess / totalRuns : null;
  const scoresWithData = agents.filter(a => a.avg_eval_score > 0);
  const avgEval = scoresWithData.length
    ? scoresWithData.reduce((s, a) => s + a.avg_eval_score, 0) / scoresWithData.length
    : null;

  setText("#agg-agents", fmt(agents.length));
  setText("#agg-runs", fmt(totalRuns));
  setText("#agg-rate", successRate != null ? fmtPct(successRate) : "—");
  setText("#agg-cost", totalCost > 0 ? fmtCost(totalCost) : "$0.00");
  setText("#agg-eval", avgEval != null ? (avgEval * 100).toFixed(0) + "%" : "—");

  const forecast = $("#agg-forecast");
  if (forecast && totalCost > 0) {
    const activeAgents = agents.filter(a => a.last_event_at && (Date.now() - new Date(a.last_event_at).getTime()) < 7 * 86400000);
    const recentCost = activeAgents.reduce((s, a) => s + (a.total_cost_usd || 0), 0);
    const daysSinceFirst = agents.reduce((min, a) => {
      const d = (Date.now() - new Date(a.created_at).getTime()) / 86400000;
      return d < min ? d : min;
    }, 365);
    const dailyRate = daysSinceFirst > 0 ? recentCost / Math.max(daysSinceFirst, 1) : 0;
    const monthlyEst = dailyRate * 30;
    forecast.textContent = monthlyEst > 0 ? fmtCost(monthlyEst) + "/mo" : "—";
  }
}

function setText(sel, val) {
  const n = $(sel);
  if (n) n.textContent = val;
}

// ── Score color helper ─────────────────────────────────────────────────
function scoreClass(rate) {
  if (rate == null || isNaN(rate)) return "";
  if (rate >= 0.85) return "green";
  if (rate >= 0.65) return "amber";
  return "red";
}

// ── Status dot class ───────────────────────────────────────────────────
function statusDotClass(lastEventAt) {
  if (!lastEventAt) return "never";
  const age = Date.now() - new Date(lastEventAt).getTime();
  if (age < 5 * 60 * 1000) return "live";
  return "idle";
}

// ── Agent cards ────────────────────────────────────────────────────────
function renderAgents(agents, me) {
  const list = $("#agent-list");
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);

  if (!agents.length) {
    const empty = el("div", "dash-empty");
    empty.appendChild(el("p", "", "No agents yet."));
    empty.appendChild(el("p", "muted", "Install the SDK below and your first event will create an agent automatically."));
    list.appendChild(empty);
    return;
  }

  const autoExpand = agents.length <= 2;
  agents.forEach((a) => {
    list.appendChild(buildAgentCard(a, me, autoExpand));
  });
}

function renderDashboardLoadError(message) {
  stopActivationPolling();
  const activation = $("#activation-holder");
  if (activation) activation.hidden = true;
  const list = $("#agent-list");
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  const error = el("div", "dash-empty");
  error.setAttribute("role", "alert");
  error.appendChild(el("p", "", "Bench could not load your agents."));
  error.appendChild(el("p", "muted", message || "Check your connection and try again."));
  const retry = el("button", "btn btn-primary btn-sm", "Retry");
  retry.type = "button";
  retry.addEventListener("click", () => window.location.reload());
  error.appendChild(retry);
  list.appendChild(error);
}

function buildAgentCard(a, me, autoExpand) {
  const card = el("div", "agent-card");
  card.dataset.slug = a.slug;

  // ── Top row ──────────────────────────────────────────────────────
  const top = el("div", "agent-card-top");

  // status dot
  top.appendChild(el("span", "agent-status-dot " + statusDotClass(a.last_event_at)));

  // info block
  const info = el("div", "agent-card-info");

  const nameLine = el("div", "agent-card-name");
  nameLine.appendChild(el("span", "", a.display_name || a.slug));
  nameLine.appendChild(el("span", "agent-card-slug", a.slug));
  nameLine.appendChild(el("span",
    "agent-public-badge " + (a.is_public ? "public" : "private"),
    a.is_public ? "public" : "private"));
  info.appendChild(nameLine);

  const meta = el("div", "agent-card-meta");

  // runs
  const mRuns = el("div", "agent-metric");
  mRuns.appendChild(el("span", "agent-metric-val", fmt(a.total_runs)));
  mRuns.appendChild(el("span", "agent-metric-lbl", "runs"));
  meta.appendChild(mRuns);

  // success rate
  if (a.total_runs > 0) {
    const rate = a.success_runs / a.total_runs;
    const mRate = el("div", "agent-metric");
    mRate.appendChild(el("span", "agent-metric-val " + scoreClass(rate), fmtPct(rate)));
    mRate.appendChild(el("span", "agent-metric-lbl", "success"));
    meta.appendChild(mRate);
  }

  // cost
  if (a.total_cost_usd > 0) {
    const mCost = el("div", "agent-metric");
    mCost.appendChild(el("span", "agent-metric-val", fmtCost(a.total_cost_usd)));
    mCost.appendChild(el("span", "agent-metric-lbl", "cost"));
    meta.appendChild(mCost);
  }

  // eval score
  if (a.avg_eval_score > 0) {
    const mEval = el("div", "agent-metric");
    mEval.appendChild(el("span", "agent-metric-val " + scoreClass(a.avg_eval_score),
      (a.avg_eval_score * 100).toFixed(0) + "%"));
    mEval.appendChild(el("span", "agent-metric-lbl", "eval"));
    meta.appendChild(mEval);
  }

  // last seen
  meta.appendChild(el("span", "agent-last-seen",
    a.last_event_at ? timeAgo(a.last_event_at) + " ago" : "no events"));

  info.appendChild(meta);
  top.appendChild(info);

  // ── Action buttons ──────────────────────────────────────────────
  const actions = el("div", "agent-card-actions");

  const viewLink = document.createElement("a");
  viewLink.className = "btn btn-ghost btn-xs";
  viewLink.href = "/u/" + me.login + "/" + a.slug;
  viewLink.textContent = a.is_public ? "Profile →" : "Owner preview →";
  actions.appendChild(viewLink);

  const badgeButton = el("button", "btn btn-ghost btn-xs", "Copy badge");
  const profileUrl = window.location.origin + "/u/" + me.login + "/" + a.slug;
  const badgeUrl = window.location.origin + "/badge/" + me.login + "/" + a.slug + ".svg";
  const badgeMarkdown = "[![" + a.slug + "](" + badgeUrl + ")](" + profileUrl + ")";
  badgeButton.addEventListener("click", () => copyText(badgeMarkdown, badgeButton));
  if (!a.is_public) {
    badgeButton.disabled = true;
    badgeButton.textContent = "Make public to share";
    badgeButton.title = "Private agents do not expose public badges.";
  }
  actions.appendChild(badgeButton);

  const detailToggle = el("button", "agent-panel-toggle", "Activity ");
  detailToggle.type = "button";
  detailToggle.appendChild(makeChevronSvg());
  detailToggle.setAttribute("aria-expanded", "false");
  detailToggle.setAttribute("aria-controls", "agent-detail-" + a.slug);
  detailToggle.addEventListener("click", () => {
    toggleAgentPanel(card, ".agent-detail-panel", detailToggle);
  });
  actions.appendChild(detailToggle);

  const reuseToggle = el("button", "agent-panel-toggle", "Reuse ");
  reuseToggle.type = "button";
  reuseToggle.appendChild(makeChevronSvg());
  reuseToggle.setAttribute("aria-expanded", "false");
  reuseToggle.setAttribute("aria-controls", "agent-reuse-" + a.slug);
  reuseToggle.addEventListener("click", () => {
    toggleAgentPanel(card, ".agent-reuse-panel", reuseToggle);
  });
  actions.appendChild(reuseToggle);

  const toggle = el("button", "settings-toggle", "Settings ");
  toggle.type = "button";
  toggle.appendChild(makeChevronSvg());
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "agent-settings-" + a.slug);
  toggle.addEventListener("click", () => {
    toggleAgentPanel(card, ".agent-settings-panel", toggle);
  });
  actions.appendChild(toggle);

  top.appendChild(actions);
  card.appendChild(top);

  // ── Activity and settings are separate, hidden panels ──────────
  card.appendChild(buildAgentDetailPanel(a, me));
  card.appendChild(buildCapabilityPanel(a));
  card.appendChild(buildSettingsPanel(a, me, card));

  if (autoExpand) {
    toggleAgentPanel(card, ".agent-detail-panel", detailToggle);
  }

  return card;
}

// ── Settings panel builder ─────────────────────────────────────────────
function buildSettingsPanel(a, me, card) {
  const panel = el("div", "agent-settings-panel");
  panel.dataset.panelFor = a.slug;
  panel.id = "agent-settings-" + a.slug;

  const heading = el("div", "agent-panel-heading");
  const headingCopy = el("div");
  headingCopy.appendChild(el("h3", "agent-panel-title", "Agent settings"));
  headingCopy.appendChild(el("p", "agent-panel-copy", "Identity, discovery, recipe metadata, and privacy."));
  heading.appendChild(headingCopy);
  panel.appendChild(heading);

  const form = el("div", "settings-form");

  // display_name
  const gName = el("div", "form-group");
  gName.appendChild(el("label", "form-label", "Display name"));
  const inputName = document.createElement("input");
  inputName.className = "form-input";
  inputName.type = "text";
  inputName.value = a.display_name || "";
  inputName.maxLength = 100;
  inputName.dataset.field = "display_name";
  gName.appendChild(inputName);
  form.appendChild(gName);

  // description
  const gDesc = el("div", "form-group");
  gDesc.appendChild(el("label", "form-label", "Description"));
  const inputDesc = document.createElement("textarea");
  inputDesc.className = "form-textarea";
  inputDesc.value = a.description || "";
  inputDesc.maxLength = 500;
  inputDesc.dataset.field = "description";
  gDesc.appendChild(inputDesc);
  form.appendChild(gDesc);

  // category
  const gCat = el("div", "form-group");
  gCat.appendChild(el("label", "form-label", "Category"));
  const selectCat = document.createElement("select");
  selectCat.className = "form-input";
  selectCat.dataset.field = "category";
  const cats = ["", "coding", "research", "writing", "data", "travel", "finance", "other"];
  cats.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c || "— none —";
    if ((a.category || "") === c) opt.selected = true;
    selectCat.appendChild(opt);
  });
  gCat.appendChild(selectCat);
  form.appendChild(gCat);

  // repo_url
  const gRepo = el("div", "form-group");
  gRepo.appendChild(el("label", "form-label", "GitHub repo URL"));
  const inputRepo = document.createElement("input");
  inputRepo.className = "form-input";
  inputRepo.type = "text";
  inputRepo.value = a.repo_url || "";
  inputRepo.maxLength = 200;
  inputRepo.placeholder = "https://github.com/you/your-agent";
  inputRepo.dataset.field = "repo_url";
  gRepo.appendChild(inputRepo);
  form.appendChild(gRepo);

  const syncNote = el(
    "div",
    "recipe-sync-note",
    "Recipe fields below sync automatically when your SDK sends model, framework, architecture, or tools. Edit them here only when you need an override.",
  );
  form.appendChild(syncNote);

  // model
  const gModel = el("div", "form-group");
  gModel.appendChild(el("label", "form-label", "Model"));
  const inputModel = document.createElement("input");
  inputModel.className = "form-input";
  inputModel.type = "text";
  inputModel.value = a.model || "";
  inputModel.maxLength = 60;
  inputModel.placeholder = "e.g. gpt-4o, claude-sonnet-4, llama-3.1-70b";
  inputModel.dataset.field = "model";
  gModel.appendChild(inputModel);
  form.appendChild(gModel);

  // framework
  const gFw = el("div", "form-group");
  gFw.appendChild(el("label", "form-label", "Framework"));
  const inputFw = document.createElement("input");
  inputFw.className = "form-input";
  inputFw.type = "text";
  inputFw.value = a.framework || "";
  inputFw.maxLength = 60;
  inputFw.placeholder = "e.g. LangChain, CrewAI, Vercel AI SDK, custom";
  inputFw.dataset.field = "framework";
  gFw.appendChild(inputFw);
  form.appendChild(gFw);

  // architecture
  const gArch = el("div", "form-group");
  gArch.appendChild(el("label", "form-label", "Architecture"));
  const inputArch = document.createElement("input");
  inputArch.className = "form-input";
  inputArch.type = "text";
  inputArch.value = a.architecture || "";
  inputArch.maxLength = 100;
  inputArch.placeholder = "e.g. RAG, ReAct, multi-agent, chain-of-thought";
  inputArch.dataset.field = "architecture";
  gArch.appendChild(inputArch);
  form.appendChild(gArch);

  // tools
  const gTools = el("div", "form-group");
  gTools.appendChild(el("label", "form-label", "Tools (comma-separated)"));
  const inputTools = document.createElement("input");
  inputTools.className = "form-input";
  inputTools.type = "text";
  var toolsArr = [];
  try { toolsArr = JSON.parse(a.tools || "[]"); } catch (_) {}
  inputTools.value = Array.isArray(toolsArr) ? toolsArr.join(", ") : "";
  inputTools.maxLength = 500;
  inputTools.placeholder = "e.g. web-search, calculator, code-exec";
  inputTools.dataset.field = "tools";
  gTools.appendChild(inputTools);
  form.appendChild(gTools);

  // is_public toggle — full width
  const gPub = el("div", "form-group full-width");
  const toggleRow = el("div", "toggle-row");
  const toggleWrap = el("label", "toggle-switch");
  const toggleInput = document.createElement("input");
  toggleInput.type = "checkbox";
  toggleInput.checked = !!a.is_public;
  toggleInput.dataset.field = "is_public";
  const toggleTrack = el("span", "toggle-track");
  toggleWrap.appendChild(toggleInput);
  toggleWrap.appendChild(toggleTrack);
  toggleRow.appendChild(toggleWrap);
  toggleRow.appendChild(el("span", "toggle-label", "Public profile (visible on leaderboard + shareable URL)"));
  gPub.appendChild(toggleRow);
  form.appendChild(gPub);

  // is_listed toggle — separate from is_public: unlisted agents keep a
  // working profile/badge URL but drop out of leaderboard, the recent-activity
  // ticker, sitemap, and the owner's /u/:login directory.
  const gListed = el("div", "form-group full-width");
  const listedRow = el("div", "toggle-row");
  const listedWrap = el("label", "toggle-switch");
  const listedInput = document.createElement("input");
  listedInput.type = "checkbox";
  listedInput.checked = a.is_listed === undefined ? true : !!a.is_listed;
  listedInput.dataset.field = "is_listed";
  listedWrap.appendChild(listedInput);
  listedWrap.appendChild(el("span", "toggle-track"));
  listedRow.appendChild(listedWrap);
  listedRow.appendChild(el("span", "toggle-label", "Listed (show in leaderboard, recent activity, and your profile directory)"));
  gListed.appendChild(listedRow);
  form.appendChild(gListed);

  // hide_inputs toggle
  const gHI = el("div", "form-group full-width");
  const hiRow = el("div", "toggle-row");
  const hiWrap = el("label", "toggle-switch");
  const hiInput = document.createElement("input");
  hiInput.type = "checkbox";
  hiInput.checked = !!a.hide_inputs;
  hiInput.dataset.field = "hide_inputs";
  hiWrap.appendChild(hiInput);
  hiWrap.appendChild(el("span", "toggle-track"));
  hiRow.appendChild(hiWrap);
  hiRow.appendChild(el("span", "toggle-label", "Hide task inputs on public profile"));
  gHI.appendChild(hiRow);
  form.appendChild(gHI);

  // hide_outputs toggle
  const gHO = el("div", "form-group full-width");
  const hoRow = el("div", "toggle-row");
  const hoWrap = el("label", "toggle-switch");
  const hoInput = document.createElement("input");
  hoInput.type = "checkbox";
  hoInput.checked = !!a.hide_outputs;
  hoInput.dataset.field = "hide_outputs";
  hoWrap.appendChild(hoInput);
  hoWrap.appendChild(el("span", "toggle-track"));
  hoRow.appendChild(hoWrap);
  hoRow.appendChild(el("span", "toggle-label", "Hide task outputs on public profile"));
  gHO.appendChild(hoRow);
  form.appendChild(gHO);

  // Raw event data includes task logs and tool arguments. Keep it private
  // independently from task input/output.
  const gHD = el("div", "form-group full-width");
  const hdRow = el("div", "toggle-row");
  const hdWrap = el("label", "toggle-switch");
  const hdInput = document.createElement("input");
  hdInput.type = "checkbox";
  hdInput.checked = a.hide_event_data === undefined ? true : !!a.hide_event_data;
  hdInput.dataset.field = "hide_event_data";
  hdWrap.appendChild(hdInput);
  hdWrap.appendChild(el("span", "toggle-track"));
  hdRow.appendChild(hdWrap);
  hdRow.appendChild(el(
    "span",
    "toggle-label",
    "Hide logs and tool/event data on public replays and live streams",
  ));
  gHD.appendChild(hdRow);
  form.appendChild(gHD);

  panel.appendChild(form);

  // Footer
  const footer = el("div", "settings-footer");
  const saveBtn = el("button", "btn btn-primary btn-xs", "Save changes");
  const deleteBtn = el("button", "btn btn-danger btn-xs", "Delete agent");
  const saveStatus = el("span", "settings-save-status", "Saved");

  saveBtn.addEventListener("click", () => saveAgentSettings(a.slug, panel, saveStatus, card));
  deleteBtn.addEventListener("click", () => deleteAgent(a.slug, card));

  footer.appendChild(saveBtn);
  footer.appendChild(deleteBtn);
  footer.appendChild(saveStatus);
  panel.appendChild(footer);

  return panel;
}

function buildAgentDetailPanel(a, me) {
  const panel = el("div", "agent-detail-panel");
  panel.dataset.panelFor = a.slug;
  panel.id = "agent-detail-" + a.slug;

  const heading = el("div", "agent-panel-heading");
  const headingCopy = el("div");
  headingCopy.appendChild(el("h3", "agent-panel-title", "Activity & distribution"));
  headingCopy.appendChild(el("p", "agent-panel-copy", "Overview, runs, failures, benchmarks, and sharing — settings stay out of the way."));
  heading.appendChild(headingCopy);
  const profileLink = document.createElement("a");
  profileLink.className = "btn btn-ghost btn-xs";
  profileLink.href = "/u/" + me.login + "/" + a.slug;
  profileLink.textContent = "Full profile →";
  heading.appendChild(profileLink);
  panel.appendChild(heading);

  const tasksState = { tasks: null, loading: false };
  const benchmarksState = { loaded: false, loading: false };

  const sections = [
    { key: "overview", label: "Overview", el: buildOverviewSection(a) },
    { key: "runs", label: "Runs", el: buildRunsSection() },
    { key: "failures", label: "Failures", el: buildFailuresSection() },
    { key: "benchmarks", label: "Benchmarks", el: buildBenchmarksSection() },
    { key: "distribution", label: "Distribution", el: buildDistributionPanel(a, me) },
  ];

  const tabs = el("div", "agent-detail-tabs");
  tabs.setAttribute("role", "tablist");
  sections.forEach((section, i) => {
    const tab = el("button", "agent-detail-tab", section.label);
    tab.type = "button";
    tab.setAttribute("aria-pressed", i === 0 ? "true" : "false");
    tab.addEventListener("click", () => activateSection(section.key));
    section.tab = tab;
    section.el.classList.add("agent-detail-section");
    section.el.hidden = i !== 0;
    tabs.appendChild(tab);
  });
  panel.appendChild(tabs);
  sections.forEach((section) => panel.appendChild(section.el));

  function activateSection(key) {
    sections.forEach((section) => {
      const active = section.key === key;
      section.el.hidden = !active;
      section.tab.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if ((key === "runs" || key === "failures") && !tasksState.tasks && !tasksState.loading) {
      loadTasks();
    }
    if (key === "benchmarks" && !benchmarksState.loaded && !benchmarksState.loading) {
      loadBenchmarks();
    }
  }

  async function loadTasks() {
    tasksState.loading = true;
    let tasks = [];
    try {
      tasks = await fetch("/api/agents/" + a.slug + "/tasks").then(r => r.ok ? r.json() : []);
    } catch {
      tasks = [];
    }
    tasksState.tasks = tasks;
    tasksState.loading = false;
    renderRunsSection(sections[1].el, tasks);
    renderFailuresSection(sections[2].el, tasks);
  }

  async function loadBenchmarks() {
    benchmarksState.loading = true;
    try {
      const response = await fetch("/api/benchmarks");
      if (!response.ok) throw new Error("Unable to load verified benchmarks.");
      const data = await response.json();
      const login = String(me.login || "").toLowerCase();
      const matches = (data.benchmarks || []).flatMap((benchmark) =>
        (benchmark.submissions || [])
          .filter((submission) =>
            String(submission.agent?.login || "").toLowerCase() === login
            && submission.agent?.slug === a.slug)
          .map((submission) => ({ benchmark, submission })),
      );
      renderBenchmarksSection(sections[3].el, matches);
      benchmarksState.loaded = true;
    } catch (error) {
      renderBenchmarksError(
        sections[3].el,
        error.message || "Unable to load verified benchmarks.",
      );
    } finally {
      benchmarksState.loading = false;
    }
  }

  // Hidden trigger kept for toggleAgentPanel's existing "auto-load on open" hook.
  const autoLoadTrigger = el("button", "load-tasks-btn", "Load tasks");
  autoLoadTrigger.hidden = true;
  autoLoadTrigger.addEventListener("click", () => {
    if (!tasksState.tasks && !tasksState.loading) loadTasks();
  });
  panel.appendChild(autoLoadTrigger);

  return panel;
}

function buildRecipePills(a) {
  const wrap = el("div", "recipe-pills");
  const pill = (label, value) => {
    const p = el("span", "recipe-pill");
    p.appendChild(el("span", "recipe-pill-label", label));
    p.appendChild(el("span", "recipe-pill-value", value));
    return p;
  };
  if (a.model) wrap.appendChild(pill("MODEL", a.model));
  if (a.framework) wrap.appendChild(pill("FRAMEWORK", a.framework));
  if (a.architecture) wrap.appendChild(pill("ARCH", a.architecture));
  if (a.tools) {
    try {
      const tools = JSON.parse(a.tools);
      if (Array.isArray(tools)) tools.forEach((t) => wrap.appendChild(pill("TOOL", t)));
    } catch { /* malformed tools JSON, skip */ }
  }
  return wrap;
}

function buildOverviewSection(a) {
  const wrap = el("div", "agent-detail-section agent-overview");

  if (a.description) {
    wrap.appendChild(el("p", "overview-description", a.description));
  }

  const hasRecipe = a.model || a.framework || a.architecture || a.tools;
  if (hasRecipe) {
    wrap.appendChild(el("div", "overview-label", "Recipe — synced from SDK"));
    wrap.appendChild(buildRecipePills(a));
  } else {
    wrap.appendChild(el("p", "overview-empty", "No recipe set yet. Send model/framework/tools from your SDK, or add them in Settings."));
  }

  if (a.repo_url) {
    const repoLink = document.createElement("a");
    repoLink.className = "overview-repo-link";
    repoLink.href = a.repo_url;
    repoLink.target = "_blank";
    repoLink.rel = "noopener";
    repoLink.textContent = "Repository ↗";
    wrap.appendChild(repoLink);
  }

  return wrap;
}

function buildRunsSection() {
  const wrap = el("div", "agent-detail-section tasks-panel");
  const listEl = el("div", "task-list");
  listEl.appendChild(el("span", "tasks-empty", "Loading…"));
  wrap.appendChild(listEl);
  return wrap;
}

function renderRunsSection(wrap, tasks) {
  const listEl = $(".task-list", wrap);
  renderTaskList(listEl, tasks);
}

function buildFailuresSection() {
  const wrap = el("div", "agent-detail-section failures-panel");
  wrap.appendChild(el("div", "tasks-empty", "Loading…"));
  return wrap;
}

function renderFailuresSection(wrap, tasks) {
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);

  const failed = tasks.filter((t) => t.status === "failed");
  wrap.appendChild(el("div", "failures-summary",
    failed.length + " of " + tasks.length + " recent runs failed."));

  if (!failed.length) {
    wrap.appendChild(el("span", "tasks-empty", "No failed runs in the last " + tasks.length + " tasks."));
    return;
  }

  failed.slice(0, 15).forEach((t) => {
    const row = el("div", "failure-row");
    const head = el("div", "failure-row-head");
    head.appendChild(el("span", "task-name", t.name));
    head.appendChild(el("span", "task-dur", timeAgo(t.started_at) + " ago"));
    row.appendChild(head);

    let insight = "No output recorded — check your agent's error handling for this task.";
    if (t.eval_reasoning) {
      insight = t.eval_reasoning;
    } else if (t.output) {
      try {
        insight = JSON.stringify(JSON.parse(t.output)).slice(0, 220);
      } catch {
        insight = String(t.output).slice(0, 220);
      }
    }
    row.appendChild(el("div", "failure-insight", insight));
    wrap.appendChild(row);
  });
}

function buildBenchmarksSection() {
  const wrap = el("div", "agent-detail-section benchmarks-panel");
  wrap.appendChild(el("div", "tasks-empty", "Loading…"));
  return wrap;
}

function renderBenchmarksSection(wrap, entries) {
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);

  const explanation = el(
    "p",
    "overview-description",
    "Controlled benchmark evidence is reported separately from the observed eval scores in your Runs tab.",
  );
  wrap.appendChild(explanation);

  if (!entries.length) {
    wrap.appendChild(el(
      "span",
      "tasks-empty",
      "No trusted-runner-verified submissions for this agent yet.",
    ));
    const registryLink = document.createElement("a");
    registryLink.className = "btn btn-ghost btn-xs";
    registryLink.href = "/benchmarks";
    registryLink.textContent = "View benchmark methodology →";
    wrap.appendChild(registryLink);
    return;
  }

  entries.forEach(({ benchmark, submission }) => {
    const row = el("div", "failure-row");
    const head = el("div", "failure-row-head");
    head.appendChild(el(
      "span",
      "task-name",
      benchmark.title + " v" + benchmark.version.version,
    ));
    const score = submission.measurement.score;
    head.appendChild(el(
      "span",
      "task-score " + scoreClass(score),
      score == null ? "—" : (score * 100).toFixed(0) + "%",
    ));
    row.appendChild(head);
    const coverage = submission.measurement.sample_size + "/"
      + submission.measurement.expected_sample_size + " runs";
    const verified = String(submission.verification.verified_at || "").slice(0, 10);
    row.appendChild(el(
      "div",
      "failure-insight",
      coverage + " · grader v" + benchmark.version.grader.version
        + " · verified " + verified,
    ));
    wrap.appendChild(row);
  });
}

function renderBenchmarksError(wrap, message) {
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
  const error = el("div", "tasks-empty", message);
  error.style.color = "var(--red)";
  wrap.appendChild(error);
}

function capabilityField(label, field, options = {}) {
  const group = el("label", "form-group" + (options.wide ? " wide" : ""));
  group.appendChild(el("span", "form-label", label));
  const input = options.textarea
    ? document.createElement("textarea")
    : document.createElement("input");
  input.className = options.textarea ? "form-textarea" : "form-input";
  if (!options.textarea) input.type = options.type || "text";
  input.dataset.capabilityField = field;
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.maxLength) input.maxLength = options.maxLength;
  if (options.min != null) input.min = String(options.min);
  if (options.max != null) input.max = String(options.max);
  if (options.required) input.required = true;
  group.appendChild(input);
  if (options.help) group.appendChild(el("span", "capability-help", options.help));
  return { group, input };
}

function setCapabilityStatus(panel, message, kind = "neutral") {
  const status = $('[data-capability-status="' + kind.split(":")[0] + '"]', panel)
    || $(".capability-status", panel);
  if (!status) return;
  status.textContent = message;
  status.style.color = kind.endsWith(":error")
    ? "var(--red)"
    : kind.endsWith(":success")
      ? "var(--green)"
      : "var(--text-dim)";
}

function capabilityModeLabel(mode) {
  return {
    disabled: "Disabled",
    approval: "Approval required",
    allowlist: "Allowlist",
    public_quota: "Public with daily quota",
  }[mode] || "Disabled";
}

function updateCapabilityPolicyFields(panel) {
  const modeSelect = $('[data-capability-field="policy-mode"]', panel);
  const mode = modeSelect ? modeSelect.value : "disabled";
  $$("[data-policy-fields]", panel).forEach((section) => {
    section.hidden = section.dataset.policyFields !== mode;
  });

  const state = $(".capability-policy-state", panel);
  if (state) {
    state.classList.toggle("enabled", mode !== "disabled");
    const label = $(".capability-policy-label", state);
    if (label) label.textContent = capabilityModeLabel(mode);
  }

  const pending = $("[data-pending-invocations]", panel);
  if (pending) pending.hidden = mode !== "approval";
  if (
    mode === "approval"
    && panel.dataset.capabilityLoaded === "true"
    && panel.classList.contains("open")
  ) {
    loadPendingInvocations(panel);
  }
}

function buildCapabilityPanel(a) {
  const panel = el("div", "agent-reuse-panel");
  panel.dataset.panelFor = a.slug;
  panel.dataset.capabilitySlug = a.slug;
  panel.dataset.capabilityLoaded = "false";
  panel.dataset.hasHttpsEndpoint = "false";
  panel.id = "agent-reuse-" + a.slug;

  const heading = el("div", "agent-panel-heading");
  const headingCopy = el("div");
  headingCopy.appendChild(el("h3", "agent-panel-title", "Capability & reuse"));
  headingCopy.appendChild(el(
    "p",
    "agent-panel-copy",
    "Describe one primary skill and decide who, if anyone, may invoke it remotely.",
  ));
  heading.appendChild(headingCopy);
  panel.appendChild(heading);

  const safety = el("div", "capability-safety");
  const safetyTitle = document.createElement("strong");
  safetyTitle.textContent = "Deny-by-default.";
  safety.appendChild(safetyTitle);
  safety.appendChild(document.createTextNode(
    " Publishing capability metadata never exposes your Bench key, provider credentials, or environment variables. Remote execution only works when you publish a public HTTPS interface and choose an allowed access policy below.",
  ));
  panel.appendChild(safety);

  const manifestSection = el("section", "capability-section");
  const manifestHeader = el("div", "capability-section-header");
  manifestHeader.appendChild(el("h4", "capability-section-title", "1. Public capability metadata"));
  const version = el("span", "capability-version", "Not published");
  version.dataset.capabilityVersion = "";
  manifestHeader.appendChild(version);
  manifestSection.appendChild(manifestHeader);

  const manifestGrid = el("div", "capability-grid");
  const skillId = capabilityField("Skill ID", "skill-id", {
    placeholder: "grounded-research",
    maxLength: 64,
    required: true,
    help: "Lowercase slug used by callers.",
  });
  const skillName = capabilityField("Skill name", "skill-name", {
    placeholder: "Grounded research",
    maxLength: 80,
    required: true,
  });
  const skillDescription = capabilityField("What this skill does", "skill-description", {
    textarea: true,
    wide: true,
    placeholder: "Researches a question and returns a concise, source-backed answer.",
    maxLength: 500,
    required: true,
  });
  const tags = capabilityField("Tags", "skill-tags", {
    wide: true,
    placeholder: "research, citations, web",
    maxLength: 500,
    help: "Comma-separated, up to 12 tags.",
  });
  const endpoint = capabilityField("Public HTTPS endpoint (optional)", "endpoint", {
    wide: true,
    type: "url",
    placeholder: "https://agent.example.com/invoke",
    maxLength: 500,
    help: "Published on the capability profile. Do not include credentials, query parameters, or fragments.",
  });
  [skillId, skillName, skillDescription, tags, endpoint].forEach((field) => {
    manifestGrid.appendChild(field.group);
  });
  manifestSection.appendChild(manifestGrid);

  const manifestActions = el("div", "capability-actions");
  const saveManifest = el("button", "btn btn-primary btn-xs", "Publish metadata");
  saveManifest.type = "button";
  saveManifest.addEventListener("click", () => saveCapabilityManifest(panel));
  const manifestStatus = el("span", "capability-status");
  manifestStatus.dataset.capabilityStatus = "manifest";
  manifestStatus.setAttribute("role", "status");
  manifestActions.appendChild(saveManifest);
  manifestActions.appendChild(manifestStatus);
  manifestSection.appendChild(manifestActions);
  panel.appendChild(manifestSection);

  const policySection = el("section", "capability-section");
  const policyHeader = el("div", "capability-section-header");
  policyHeader.appendChild(el("h4", "capability-section-title", "2. Remote execution policy"));
  const policyState = el("span", "capability-policy-state");
  const policyDot = el("span", "capability-policy-dot");
  policyDot.setAttribute("aria-hidden", "true");
  policyState.appendChild(policyDot);
  policyState.appendChild(el("span", "capability-policy-label", "Disabled"));
  policyHeader.appendChild(policyState);
  policySection.appendChild(policyHeader);

  const policyGrid = el("div", "capability-grid");
  const modeGroup = el("label", "form-group wide");
  modeGroup.appendChild(el("span", "form-label", "Who can invoke this agent?"));
  const modeSelect = document.createElement("select");
  modeSelect.className = "form-input";
  modeSelect.dataset.capabilityField = "policy-mode";
  [
    ["disabled", "Disabled — deny every remote request"],
    ["approval", "Approval required — queue each request"],
    ["allowlist", "Allowlist — named Bench user IDs only"],
    ["public_quota", "Public — anonymous access with daily quota"],
  ].forEach(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    modeSelect.appendChild(option);
  });
  modeSelect.value = "disabled";
  modeSelect.addEventListener("change", () => updateCapabilityPolicyFields(panel));
  modeGroup.appendChild(modeSelect);
  modeGroup.appendChild(el(
    "span",
    "capability-help",
    "Metadata can stay public while execution remains disabled.",
  ));
  policyGrid.appendChild(modeGroup);

  const approval = capabilityField("Approval message", "approval-message", {
    textarea: true,
    wide: true,
    placeholder: "Tell callers what you review before approving a request.",
    maxLength: 500,
    required: true,
  });
  approval.group.classList.add("capability-mode-fields");
  approval.group.dataset.policyFields = "approval";
  approval.group.hidden = true;
  policyGrid.appendChild(approval.group);

  const allowlist = capabilityField("Allowed Bench user IDs", "allowed-callers", {
    textarea: true,
    wide: true,
    placeholder: "user_abc123, user_team456",
    maxLength: 7000,
    required: true,
    help: "Comma, space, or newline separated. Callers can copy their ID beside their GitHub handle in the Bench dashboard.",
  });
  allowlist.group.classList.add("capability-mode-fields");
  allowlist.group.dataset.policyFields = "allowlist";
  allowlist.group.hidden = true;
  policyGrid.appendChild(allowlist.group);

  const quota = capabilityField("Daily public request quota", "public-quota", {
    wide: true,
    type: "number",
    min: 1,
    max: 10000,
    required: true,
    help: "1–10,000 total requests per UTC day.",
  });
  quota.input.value = "25";
  quota.group.classList.add("capability-mode-fields");
  quota.group.dataset.policyFields = "public_quota";
  quota.group.hidden = true;
  policyGrid.appendChild(quota.group);

  policySection.appendChild(policyGrid);
  const policyActions = el("div", "capability-actions");
  const savePolicy = el("button", "btn btn-primary btn-xs", "Save access policy");
  savePolicy.type = "button";
  savePolicy.addEventListener("click", () => saveCapabilityPolicy(panel));
  const policyStatus = el("span", "capability-status");
  policyStatus.dataset.capabilityStatus = "policy";
  policyStatus.setAttribute("role", "status");
  policyActions.appendChild(savePolicy);
  policyActions.appendChild(policyStatus);
  policySection.appendChild(policyActions);

  const pendingSection = el("section", "pending-invocations");
  pendingSection.dataset.pendingInvocations = "";
  pendingSection.hidden = true;
  const pendingHeader = el("div", "pending-header");
  const pendingHeading = el("h5", "pending-title", "Pending approval requests");
  pendingHeader.appendChild(pendingHeading);
  const refreshPending = el("button", "btn btn-ghost btn-xs", "Refresh");
  refreshPending.type = "button";
  refreshPending.addEventListener("click", () => loadPendingInvocations(panel));
  pendingHeader.appendChild(refreshPending);
  pendingSection.appendChild(pendingHeader);
  const pendingList = el("div", "pending-list");
  pendingList.dataset.pendingList = "";
  pendingSection.appendChild(pendingList);
  const pendingNotice = el("div", "pending-notice");
  pendingNotice.dataset.pendingNotice = "";
  pendingNotice.setAttribute("role", "status");
  pendingSection.appendChild(pendingNotice);
  policySection.appendChild(pendingSection);

  panel.appendChild(policySection);

  return panel;
}

async function loadCapabilityPanel(panel) {
  if (panel.dataset.capabilityLoaded === "loading" || panel.dataset.capabilityLoaded === "true") return;
  panel.dataset.capabilityLoaded = "loading";
  setCapabilityStatus(panel, "Loading capability settings…", "manifest");

  try {
    const response = await fetch(
      "/api/agents/" + encodeURIComponent(panel.dataset.capabilitySlug) + "/capability",
    );
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "Unable to load capability settings.");
    }
    const data = await response.json();
    panel.dataset.gatewayAvailable = data.gateway?.available === true ? "true" : "false";
    const manifest = data.manifest;
    const skill = manifest && Array.isArray(manifest.skills) ? manifest.skills[0] : null;
    const httpsInterface = manifest && Array.isArray(manifest.interfaces)
      ? manifest.interfaces.find((entry) => entry.protocol === "https")
      : null;

    if (skill) {
      $('[data-capability-field="skill-id"]', panel).value = skill.id || "";
      $('[data-capability-field="skill-name"]', panel).value = skill.name || "";
      $('[data-capability-field="skill-description"]', panel).value = skill.description || "";
      $('[data-capability-field="skill-tags"]', panel).value = Array.isArray(skill.tags)
        ? skill.tags.join(", ")
        : "";
    }
    if (httpsInterface) {
      $('[data-capability-field="endpoint"]', panel).value = httpsInterface.url || "";
      panel.dataset.hasHttpsEndpoint = "true";
    }
    const version = $("[data-capability-version]", panel);
    if (version && manifest) version.textContent = "Published v" + manifest.version;

    const policy = data.invocation || { mode: "disabled" };
    $('[data-capability-field="policy-mode"]', panel).value = policy.mode || "disabled";
    $('[data-capability-field="approval-message"]', panel).value = policy.approval_message || "";
    $('[data-capability-field="allowed-callers"]', panel).value = Array.isArray(policy.allowed_caller_ids)
      ? policy.allowed_caller_ids.join("\n")
      : "";
    $('[data-capability-field="public-quota"]', panel).value = policy.public_daily_quota || 25;
    panel.dataset.capabilityLoaded = "true";
    updateCapabilityPolicyFields(panel);
    setCapabilityStatus(
      panel,
      manifest ? "Latest metadata loaded." : "No metadata published yet. Execution is disabled.",
      "manifest",
    );
    setCapabilityStatus(
      panel,
      policy.mode === "disabled"
        ? "Remote execution is disabled; all requests are denied."
        : panel.dataset.gatewayAvailable !== "true"
          ? capabilityModeLabel(policy.mode) + " policy is saved, but this deployment's execution gateway is offline."
        : panel.dataset.hasHttpsEndpoint === "true"
          ? capabilityModeLabel(policy.mode) + " policy is active."
          : capabilityModeLabel(policy.mode) + " is saved, but no HTTPS endpoint is available.",
      "policy",
    );
  } catch (error) {
    panel.dataset.capabilityLoaded = "false";
    setCapabilityStatus(panel, error.message || "Unable to load capability settings.", "manifest:error");
  }
}

function pendingInputText(value) {
  let text;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value ?? "");
  }
  if (!text) return "No input provided.";
  return text.length > 1400 ? text.slice(0, 1400) + "\n… [truncated]" : text;
}

function renderPendingInvocations(panel, requests) {
  const list = $("[data-pending-list]", panel);
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);

  if (!requests.length) {
    list.appendChild(el("div", "pending-empty", "No requests are waiting for approval."));
    return;
  }

  requests.forEach((request) => {
    const card = el("article", "pending-request");
    const head = el("div", "pending-request-head");
    const identity = el("div");
    const callerLabel = request.caller
      ? (request.caller.login ? "@" + request.caller.login : request.caller.id)
      : "Unknown caller";
    identity.appendChild(el("div", "pending-caller", callerLabel));
    identity.appendChild(el(
      "div",
      "pending-meta",
      "skill: " + (request.skill || "unknown")
        + (request.caller && request.caller.id ? " · " + request.caller.id : ""),
    ));
    head.appendChild(identity);
    const time = el(
      "time",
      "pending-time",
      request.created_at ? timeAgo(request.created_at) + " ago" : "time unknown",
    );
    if (request.created_at) {
      time.dateTime = request.created_at;
      time.title = new Date(request.created_at).toLocaleString();
    }
    head.appendChild(time);
    card.appendChild(head);

    const input = el("pre", "pending-input");
    input.textContent = pendingInputText(request.input);
    input.setAttribute("aria-label", "Redacted request input");
    card.appendChild(input);

    const actions = el("div", "pending-actions");
    const approve = el("button", "btn btn-primary btn-xs", "Approve");
    approve.type = "button";
    const reject = el("button", "btn btn-danger btn-xs", "Reject");
    reject.type = "button";
    approve.addEventListener("click", () => {
      decidePendingInvocation(panel, request.invocation_id, "approve", approve, reject);
    });
    reject.addEventListener("click", () => {
      if (!window.confirm("Reject this invocation request? This decision is terminal.")) return;
      decidePendingInvocation(panel, request.invocation_id, "reject", reject, approve);
    });
    actions.appendChild(approve);
    actions.appendChild(reject);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

async function loadPendingInvocations(panel) {
  const list = $("[data-pending-list]", panel);
  const refresh = $(".pending-header button", panel);
  if (!list || panel.dataset.pendingLoading === "true") return;
  panel.dataset.pendingLoading = "true";
  if (refresh) refresh.disabled = true;
  while (list.firstChild) list.removeChild(list.firstChild);
  list.appendChild(el("div", "pending-empty", "Loading pending requests…"));

  try {
    const response = await fetch(
      "/api/agents/" + encodeURIComponent(panel.dataset.capabilitySlug) + "/invocations/pending",
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Unable to load pending requests.");
    renderPendingInvocations(panel, Array.isArray(data.requests) ? data.requests : []);
  } catch (error) {
    while (list.firstChild) list.removeChild(list.firstChild);
    const failed = el("div", "pending-empty", error.message || "Unable to load pending requests.");
    failed.style.color = "var(--red)";
    list.appendChild(failed);
  } finally {
    panel.dataset.pendingLoading = "false";
    if (refresh) refresh.disabled = false;
  }
}

async function decidePendingInvocation(panel, invocationId, action, primaryButton, siblingButton) {
  const notice = $("[data-pending-notice]", panel);
  primaryButton.disabled = true;
  siblingButton.disabled = true;
  const originalLabel = primaryButton.textContent;
  primaryButton.textContent = action === "approve" ? "Approving…" : "Rejecting…";
  if (notice) {
    notice.textContent = "";
    notice.style.color = "var(--text-dim)";
  }

  try {
    const response = await fetch(
      "/api/agents/" + encodeURIComponent(panel.dataset.capabilitySlug)
        + "/invocations/" + encodeURIComponent(invocationId)
        + "/" + action,
      { method: "POST" },
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Unable to save this decision.");
    if (notice) {
      notice.style.color = action === "approve" ? "var(--green)" : "var(--text-muted)";
      notice.textContent = action === "approve"
        ? "Approved. The caller must re-submit the same request with the same Idempotency-Key before execution begins."
        : "Request rejected. This decision is terminal.";
    }
    await loadPendingInvocations(panel);
  } catch (error) {
    primaryButton.disabled = false;
    siblingButton.disabled = false;
    primaryButton.textContent = originalLabel;
    if (notice) {
      notice.style.color = "var(--red)";
      notice.textContent = error.message || "Unable to save this decision.";
    }
  }
}

function readCapabilityEndpoint(panel) {
  const input = $('[data-capability-field="endpoint"]', panel);
  const raw = input ? input.value.trim() : "";
  if (!raw) return { ok: true, value: null };

  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:"
      || url.username
      || url.password
      || url.search
      || url.hash
    ) {
      return {
        ok: false,
        error: "Endpoint must use HTTPS and contain no credentials, query parameters, or fragment.",
      };
    }
    return { ok: true, value: url.toString() };
  } catch {
    return { ok: false, error: "Endpoint must be a valid public HTTPS URL." };
  }
}

async function saveCapabilityManifest(panel) {
  const skillId = $('[data-capability-field="skill-id"]', panel).value.trim();
  const skillName = $('[data-capability-field="skill-name"]', panel).value.trim();
  const description = $('[data-capability-field="skill-description"]', panel).value.trim();
  const tagInput = $('[data-capability-field="skill-tags"]', panel).value;
  const tags = Array.from(new Set(
    tagInput.split(/[,\n]/).map((tag) => tag.trim().toLowerCase()).filter(Boolean),
  ));
  const endpoint = readCapabilityEndpoint(panel);

  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(skillId)) {
    setCapabilityStatus(panel, "Skill ID must be a lowercase slug, 1–64 characters.", "manifest:error");
    return;
  }
  if (!skillName || !description) {
    setCapabilityStatus(panel, "Skill name and description are required.", "manifest:error");
    return;
  }
  if (tags.length > 12 || tags.some((tag) => tag.length > 40)) {
    setCapabilityStatus(panel, "Use at most 12 tags, each no longer than 40 characters.", "manifest:error");
    return;
  }
  if (!endpoint.ok) {
    setCapabilityStatus(panel, endpoint.error, "manifest:error");
    return;
  }

  const body = {
    schema_version: "1",
    description,
    skills: [{
      id: skillId,
      name: skillName,
      description,
      tags,
      input_modes: ["text/plain"],
      output_modes: ["text/plain"],
      examples: [],
    }],
    interfaces: endpoint.value ? [{ protocol: "https", url: endpoint.value }] : [],
  };

  setCapabilityStatus(panel, "Publishing a new metadata version…", "manifest");
  try {
    const response = await fetch(
      "/api/agents/" + encodeURIComponent(panel.dataset.capabilitySlug) + "/capability/manifest",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Metadata publish failed.");
    panel.dataset.hasHttpsEndpoint = endpoint.value ? "true" : "false";
    const version = $("[data-capability-version]", panel);
    if (version) version.textContent = "Published v" + data.manifest.version;
    setCapabilityStatus(
      panel,
      endpoint.value
        ? "Metadata published. The endpoint is still gated by the access policy."
        : "Metadata published. Remote execution remains unavailable without an HTTPS endpoint.",
      "manifest:success",
    );
  } catch (error) {
    setCapabilityStatus(panel, error.message || "Metadata publish failed.", "manifest:error");
  }
}

async function saveCapabilityPolicy(panel) {
  const mode = $('[data-capability-field="policy-mode"]', panel).value;
  if (mode !== "disabled" && panel.dataset.hasHttpsEndpoint !== "true") {
    setCapabilityStatus(
      panel,
      "Publish a valid HTTPS endpoint before enabling remote execution.",
      "policy:error",
    );
    return;
  }

  const body = { mode };
  if (mode === "approval") {
    const message = $('[data-capability-field="approval-message"]', panel).value.trim();
    if (!message) {
      setCapabilityStatus(panel, "Approval mode requires a message for callers.", "policy:error");
      return;
    }
    body.approval_message = message;
  } else if (mode === "allowlist") {
    const raw = $('[data-capability-field="allowed-callers"]', panel).value;
    const callers = Array.from(new Set(raw.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean)));
    if (!callers.length) {
      setCapabilityStatus(panel, "Allowlist mode requires at least one Bench user ID.", "policy:error");
      return;
    }
    if (callers.some((id) => !/^user_[A-Za-z0-9_-]{1,64}$/.test(id))) {
      setCapabilityStatus(panel, "Every allowlist entry must be a Bench user ID beginning with user_.", "policy:error");
      return;
    }
    body.allowed_caller_ids = callers;
  } else if (mode === "public_quota") {
    const quota = Number($('[data-capability-field="public-quota"]', panel).value);
    if (!Number.isInteger(quota) || quota < 1 || quota > 10000) {
      setCapabilityStatus(panel, "Daily quota must be an integer from 1 to 10,000.", "policy:error");
      return;
    }
    body.public_daily_quota = quota;
  }

  setCapabilityStatus(panel, "Saving access policy…", "policy");
  try {
    const response = await fetch(
      "/api/agents/" + encodeURIComponent(panel.dataset.capabilitySlug) + "/capability/policy",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Policy save failed.");
    updateCapabilityPolicyFields(panel);
    setCapabilityStatus(
      panel,
      mode === "disabled"
        ? "Remote execution disabled. All invocation requests are denied."
        : panel.dataset.gatewayAvailable === "true"
          ? capabilityModeLabel(mode) + " policy saved and active."
          : capabilityModeLabel(mode) + " policy saved. Execution gateway remains offline.",
      "policy:success",
    );
  } catch (error) {
    setCapabilityStatus(panel, error.message || "Policy save failed.", "policy:error");
  }
}

async function findComparisonRival(a, me) {
  try {
    const data = await fetch("/api/leaderboard?sort=runs&limit=5").then((r) => r.ok ? r.json() : null);
    const rival = (data?.agents || []).find((rival) => !(rival.login === me.login && rival.slug === a.slug));
    return rival || null;
  } catch {
    return null;
  }
}

function appendQueryParam(url, key, value) {
  const next = new URL(url);
  next.searchParams.set(key, value);
  return next.toString();
}

async function getGithubBadgePrStatus(slug) {
  const response = await fetch("/api/agents/" + encodeURIComponent(slug) + "/github-badge-pr");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || ("GitHub badge PR status failed (" + response.status + ")"));
  return data;
}

async function createGithubBadgePr(slug) {
  const response = await fetch("/api/agents/" + encodeURIComponent(slug) + "/github-badge-pr", {
    method: "POST",
    headers: { Origin: window.location.origin },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || ("GitHub badge PR failed (" + response.status + ")"));
    error.code = data.code || "";
    error.install_url = data.install_url || "";
    throw error;
  }
  return data;
}

async function openGithubBadgePrFlow(agent, button, statusEl) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Checking GitHub…";
  try {
    const status = await getGithubBadgePrStatus(agent.slug);
    if (status.status === "not_configured" || status.status === "repo_missing" || status.status === "invalid_repo") {
      setInlineStatus(statusEl, status.message || "GitHub badge PR is unavailable.", "error");
      return;
    }

    if (status.status === "install_required") {
      const state = "bench-ghapp-" + Math.random().toString(36).slice(2, 12);
      const installUrl = appendQueryParam(status.install_url, "state", state);
      const popup = window.open(installUrl, "bench-github-app", "width=720,height=820");
      if (!popup) {
        setInlineStatus(statusEl, "Allow pop-ups, then try the GitHub App install again.", "error");
        return;
      }
      setInlineStatus(statusEl, "Install the Bench GitHub App on this repo, then the PR will continue.", "muted");
      const onMessage = (event) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data || {};
        if (data.type !== "bench:github-app-installed" || data.state !== state) return;
        window.removeEventListener("message", onMessage);
        setInlineStatus(statusEl, "GitHub App connected. Opening the README badge PR…", "success");
        setTimeout(() => { openGithubBadgePrFlow(agent, button, statusEl); }, 900);
      };
      window.addEventListener("message", onMessage);
      setTimeout(() => window.removeEventListener("message", onMessage), 5 * 60 * 1000);
      return;
    }

    button.textContent = "Opening PR…";
    const created = await createGithubBadgePr(agent.slug);
    if (created.pr_url) window.open(created.pr_url, "_blank", "noopener");
    if (created.status === "existing_pr") {
      setInlineStatus(statusEl, "Opened the existing README badge PR for this agent.", "success");
    } else {
      setInlineStatus(statusEl, "Opened a README badge PR in your repository.", "success");
    }
  } catch (error) {
    if (error.code === "github_app_install_required" && error.install_url) {
      setInlineStatus(statusEl, "Install the Bench GitHub App on this repo, then try again.", "error");
    } else if (/already contains the Bench badge/i.test(error.message || "")) {
      setInlineStatus(statusEl, "README already contains the Bench badge.", "success");
    } else {
      setInlineStatus(statusEl, error.message || "GitHub badge PR failed.", "error");
    }
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function buildDistributionPanel(a, me) {
  const profileUrl = window.location.origin + "/u/" + me.login + "/" + a.slug;
  const badgeUrl = window.location.origin + "/badge/" + me.login + "/" + a.slug + ".svg";
  const embedUrl = window.location.origin + "/embed/" + me.login + "/" + a.slug;
  const mcpUrl = window.location.origin + "/mcp";
  const badgeMarkdown = "[![" + a.slug + "](" + badgeUrl + ")](" + profileUrl + ")";
  const embedCode = `<iframe src="${embedUrl}" width="500" height="300" frameborder="0"></iframe>`;
  const codexCommand = "codex mcp add bench --url " + mcpUrl;
  const claudeCommand = "claude mcp add --transport http bench " + mcpUrl;

  const wrap = el("div", "agent-distribution");
  const body = el("div", "agent-distribution-body");

  if (!a.is_public) {
    body.appendChild(el("div", "agent-distribution-title", "Public sharing is off"));
    body.appendChild(el(
      "p",
      "agent-panel-copy",
      "Make this agent public in Settings before copying a badge, embed, profile, or comparison link.",
    ));
    const previewOnly = document.createElement("a");
    previewOnly.className = "btn btn-ghost btn-xs";
    previewOnly.href = profileUrl;
    previewOnly.target = "_blank";
    previewOnly.rel = "noopener";
    previewOnly.textContent = "Open owner preview →";
    body.appendChild(previewOnly);
    wrap.appendChild(body);
    return wrap;
  }

  const previewLink = document.createElement("a");
  previewLink.className = "agent-distribution-preview";
  previewLink.href = profileUrl;
  previewLink.target = "_blank";
  previewLink.rel = "noopener";
  const preview = document.createElement("img");
  preview.src = badgeUrl;
  preview.alt = a.slug + " README badge";
  preview.height = 22;
  previewLink.appendChild(preview);
  wrap.appendChild(previewLink);

  body.appendChild(el("div", "agent-distribution-title", "README badge & public proof"));
  const actions = el("div", "agent-distribution-actions");

  const copyButton = el("button", "btn btn-primary btn-xs", "Copy linked Markdown");
  copyButton.addEventListener("click", () => copyText(badgeMarkdown, copyButton));

  const profileLink = document.createElement("a");
  profileLink.className = "btn btn-ghost btn-xs";
  profileLink.href = profileUrl;
  profileLink.target = "_blank";
  profileLink.rel = "noopener";
  profileLink.textContent = "Preview profile";

  const profileCopyButton = el("button", "btn btn-ghost btn-xs", "Copy profile URL");
  profileCopyButton.type = "button";
  profileCopyButton.addEventListener("click", () => copyText(profileUrl, profileCopyButton, "URL copied"));

  const embedCopyButton = el("button", "btn btn-ghost btn-xs", "Copy embed");
  embedCopyButton.type = "button";
  embedCopyButton.addEventListener("click", () => copyText(embedCode, embedCopyButton, "Embed copied"));

  const compareCopyButton = el("button", "btn btn-ghost btn-xs", "Copy comparison link");
  compareCopyButton.type = "button";
  compareCopyButton.addEventListener("click", async () => {
    const rival = await findComparisonRival(a, me);
    if (!rival) {
      compareCopyButton.textContent = "No rival yet";
      setTimeout(() => { compareCopyButton.textContent = "Copy comparison link"; }, 1800);
      return;
    }
    const compareUrl = window.location.origin + "/vs/" + me.login + "/" + a.slug + "/" + rival.login + "/" + rival.slug;
    copyText(compareUrl, compareCopyButton, "Link copied");
  });

  const githubPrButton = el("button", "btn btn-ghost btn-xs", "Open README badge PR");
  githubPrButton.type = "button";

  actions.appendChild(copyButton);
  actions.appendChild(profileLink);
  actions.appendChild(profileCopyButton);
  actions.appendChild(embedCopyButton);
  actions.appendChild(compareCopyButton);
  actions.appendChild(githubPrButton);
  body.appendChild(actions);
  const githubStatus = el("div", "agent-panel-copy");
  githubStatus.setAttribute("role", "status");
  githubStatus.style.marginTop = "8px";
  body.appendChild(githubStatus);
  if (a.repo_url) {
    githubPrButton.addEventListener("click", () => openGithubBadgePrFlow(a, githubPrButton, githubStatus));
  } else {
    githubPrButton.disabled = true;
    githubPrButton.textContent = "Add repo URL in Settings";
    githubPrButton.title = "Bench opens README badge pull requests only when the agent has a GitHub repo URL.";
    setInlineStatus(githubStatus, "Add the GitHub repo URL in Settings to open a README badge pull request.", "muted");
  }

  const aiTitle = el("div", "agent-distribution-title", "Connect Bench discovery to your AI");
  aiTitle.style.marginTop = "14px";
  body.appendChild(aiTitle);
  const aiActions = el("div", "agent-distribution-actions");
  const codexButton = el("button", "btn btn-ghost btn-xs", "Copy Codex command");
  codexButton.type = "button";
  codexButton.addEventListener("click", () =>
    copyText(codexCommand, codexButton, "Codex command copied"));
  const claudeButton = el("button", "btn btn-ghost btn-xs", "Copy Claude command");
  claudeButton.type = "button";
  claudeButton.addEventListener("click", () =>
    copyText(claudeCommand, claudeButton, "Claude command copied"));
  aiActions.appendChild(codexButton);
  aiActions.appendChild(claudeButton);
  body.appendChild(aiActions);
  body.appendChild(el(
    "p",
    "agent-panel-copy",
    "MCP discovers capabilities and verified evidence. It stays read-only while remote execution is security-gated.",
  ));
  wrap.appendChild(body);
  return wrap;
}

// ── Tasks mini-panel ───────────────────────────────────────────────────
function renderTaskList(listEl, tasks) {
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
  if (!tasks.length) {
    listEl.appendChild(el("span", "tasks-empty", "No tasks recorded yet."));
    return;
  }
  tasks.slice(0, 15).forEach((t) => {
    const row = el("div", "task-row");
    row.appendChild(el("span", "task-status-dot " + (t.status || "running")));
    row.appendChild(el("span", "task-name", t.name));

    if (t.eval_score != null) {
      const sc = t.eval_score;
      const scClass = sc >= 0.85 ? "high" : sc >= 0.65 ? "mid" : "low";
      row.appendChild(el("span", "task-score " + scClass, (sc * 100).toFixed(0) + "%"));
    } else {
      row.appendChild(el("span", "task-score none", "—"));
    }

    if (t.cost_usd > 0) {
      const suffix = t.cost_source === "estimated"
        ? " est."
        : t.cost_source === "provider_reported"
          ? " billed"
          : t.cost_source === "manual"
            ? " owner"
            : t.cost_source === "mixed"
              ? " mixed"
              : "";
      const cost = el("span", "task-cost", fmtCost(t.cost_usd) + suffix);
      cost.title = t.cost_source === "estimated"
        ? "Estimated from provider token usage and a versioned pricing table."
        : t.cost_source === "provider_reported"
          ? "Reported by the model provider."
          : t.cost_source === "manual"
            ? "Reported by the agent owner."
            : "Task cost.";
      row.appendChild(cost);
    }
    if (t.duration_ms) {
      row.appendChild(el("span", "task-dur", fmtMs(t.duration_ms)));
    }

    listEl.appendChild(row);
  });
}

// ── Toggle agent activity/settings panels ─────────────────────────────
function toggleAgentPanel(card, panelSelector, toggleBtn) {
  const panel = $(panelSelector, card);
  if (!panel) return;
  const isOpen = panel.classList.contains("open");

  $$(".agent-detail-panel, .agent-reuse-panel, .agent-settings-panel", card).forEach((candidate) => {
    candidate.classList.remove("open");
  });
  $$(".agent-panel-toggle, .settings-toggle", card).forEach((candidate) => {
    candidate.classList.remove("open");
    candidate.setAttribute("aria-expanded", "false");
  });

  panel.classList.toggle("open", !isOpen);
  toggleBtn.classList.toggle("open", !isOpen);
  toggleBtn.setAttribute("aria-expanded", !isOpen ? "true" : "false");
  if (!isOpen && panelSelector === ".agent-detail-panel") {
    const loadTasksButton = $(".load-tasks-btn", panel);
    if (loadTasksButton) loadTasksButton.click();
  }
  if (!isOpen && panelSelector === ".agent-reuse-panel") {
    loadCapabilityPanel(panel);
  }
}

// ── Save agent settings ────────────────────────────────────────────────
async function saveAgentSettings(slug, panel, statusEl, card) {
  const displayName = ($('[data-field="display_name"]', panel) || {}).value;
  const description = (($('[data-field="description"]', panel) || {}).value || "").trim() || null;
  const isPublicEl = $('[data-field="is_public"]', panel);
  const isPublic = isPublicEl ? isPublicEl.checked : true;

  const isListedEl = $('[data-field="is_listed"]', panel);
  const hideInputsEl = $('[data-field="hide_inputs"]', panel);
  const hideOutputsEl = $('[data-field="hide_outputs"]', panel);
  const hideEventDataEl = $('[data-field="hide_event_data"]', panel);
  const categoryEl = $('[data-field="category"]', panel);

  const body = { is_public: isPublic, description };
  if (isListedEl) body.is_listed = isListedEl.checked;
  if (displayName != null) body.display_name = displayName.trim();
  if (hideInputsEl) body.hide_inputs = hideInputsEl.checked;
  if (hideOutputsEl) body.hide_outputs = hideOutputsEl.checked;
  if (hideEventDataEl) body.hide_event_data = hideEventDataEl.checked;
  if (categoryEl) body.category = categoryEl.value || null;
  const repoUrlEl = $('[data-field="repo_url"]', panel);
  if (repoUrlEl) body.repo_url = repoUrlEl.value.trim() || null;
  const modelEl = $('[data-field="model"]', panel);
  if (modelEl) body.model = modelEl.value.trim() || null;
  const frameworkEl = $('[data-field="framework"]', panel);
  if (frameworkEl) body.framework = frameworkEl.value.trim() || null;
  const archEl = $('[data-field="architecture"]', panel);
  if (archEl) body.architecture = archEl.value.trim() || null;
  const toolsEl = $('[data-field="tools"]', panel);
  if (toolsEl) {
    const raw = toolsEl.value.trim();
    body.tools = raw ? raw.split(",").map(function(t) { return t.trim(); }).filter(Boolean) : null;
  }

  try {
    const res = await fetch("/api/agents/" + slug, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert("Save failed: " + (err.error || res.status));
      return;
    }
    const { agent: updated } = await res.json();

    // Reflect updates in the card header
    const pubBadge = card.querySelector(".agent-public-badge");
    if (pubBadge) {
      pubBadge.textContent = updated.is_public ? "public" : "private";
      pubBadge.className = "agent-public-badge " + (updated.is_public ? "public" : "private");
    }
    const nameEl = card.querySelector(".agent-card-name > span:first-child");
    if (nameEl && updated.display_name) nameEl.textContent = updated.display_name;

    statusEl.classList.add("visible");
    setTimeout(() => statusEl.classList.remove("visible"), 2200);
  } catch {
    alert("Network error — try again.");
  }
}

// ── Delete agent ───────────────────────────────────────────────────────
async function deleteAgent(slug, card) {
  const confirmed = window.confirm(
    "Delete agent \"" + slug + "\"?\n\nThis will permanently remove all tasks and events. This cannot be undone."
  );
  if (!confirmed) return;

  try {
    const res = await fetch("/api/agents/" + slug, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      const err = await res.json().catch(() => ({}));
      alert("Delete failed: " + (err.error || res.status));
      return;
    }
    card.style.transition = "opacity 200ms, transform 200ms";
    card.style.opacity = "0";
    card.style.transform = "translateX(-8px)";
    setTimeout(() => { card.remove(); }, 220);
  } catch {
    alert("Network error — try again.");
  }
}

// ── Welcome token banner (on signup redirect) ──────────────────────────
function showTokenBannerIfNew() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("welcome") !== "1") return null;
  const token = new URLSearchParams(url.hash.slice(1)).get("token") || url.searchParams.get("token");
  if (!token) return null;
  activationToken = token;
  const holder = $("#token-banner-holder");
  if (!holder) return token;

  const banner = el("div", "token-banner");
  banner.appendChild(el("div", "", "Your Bench API key — save it now, it won’t be shown again:"));
  const codeWrap = el("div", "");
  codeWrap.style.marginTop = "10px";
  const code = document.createElement("code");
  code.textContent = token;
  codeWrap.appendChild(code);
  const copyButton = el("button", "btn btn-primary btn-xs", "Copy key");
  copyButton.style.marginLeft = "8px";
  copyButton.addEventListener("click", () => copyText(token, copyButton));
  codeWrap.appendChild(copyButton);
  banner.appendChild(codeWrap);
  holder.appendChild(banner);

  url.searchParams.delete("welcome");
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.pathname + (url.search || ""));
  return token;
}

// ── API Key management ─────────────────────────────────────────────────
async function loadMaskedKey() {
  try {
    const res = await fetch("/api/me/key");
    if (!res.ok) return;
    const { masked } = await res.json();
    const keyEl = $("#key-masked");
    if (keyEl) keyEl.textContent = masked;
  } catch {}
}

// Step 1: reveal confirm input
window.handleRotateKey = function () {
  const btn = $("#btn-rotate-key");
  const confirm = $("#rotate-confirm");
  if (!confirm) return;
  confirm.style.display = "block";
  if (btn) btn.style.display = "none";
  const input = $("#rotate-confirm-input");
  if (input) { input.value = ""; input.focus(); }
};

// Step 2: perform rotation
window.handleRotateConfirm = async function () {
  const input = $("#rotate-confirm-input");
  if (!input || input.value.trim() !== "rotate") {
    if (input) input.focus();
    return;
  }
  try {
    const res = await fetch("/api/me/key/rotate", { method: "POST" });
    if (!res.ok) { alert("Rotation failed."); return; }
    const { token } = await res.json();

    cancelRotate();
    showRotateBanner(token);

    const suffix = token.slice(-4);
    const keyEl = $("#key-masked");
    if (keyEl) keyEl.textContent = "bk_•••••••••••" + suffix;
  } catch {
    alert("Network error — try again.");
  }
};

window.cancelRotate = function () {
  const confirm = $("#rotate-confirm");
  const btn = $("#btn-rotate-key");
  if (confirm) confirm.style.display = "none";
  if (btn) btn.style.display = "";
};

function showRotateBanner(token) {
  activationToken = token;
  const activationCode = $(".activation-code code");
  const activationSlugInput = $(".activation-field input");
  if (activationCode) {
    activationCode.textContent = activationBundle(
      activationLanguage,
      activationToken,
      activationSlugInput ? activationSlugInput.value : "my-agent",
    );
  }
  const holder = $("#rotate-banner-holder");
  if (!holder) return;
  while (holder.firstChild) holder.removeChild(holder.firstChild);

  const banner = el("div", "rotate-banner");
  const icon = el("span", "rotate-banner-icon", "🔑");
  const body = el("div", "rotate-banner-body");
  body.appendChild(el("div", "rotate-banner-title",
    "New API key — copy it now, it won’t be shown again."));
  const code = document.createElement("code");
  code.textContent = token;
  body.appendChild(code);
  const copyButton = el("button", "btn btn-primary btn-xs", "Copy key");
  copyButton.style.marginTop = "8px";
  copyButton.addEventListener("click", () => copyText(token, copyButton));
  body.appendChild(copyButton);
  const closeBtn = el("button", "rotate-banner-close", "×");
  closeBtn.addEventListener("click", () => banner.remove());

  banner.appendChild(icon);
  banner.appendChild(body);
  banner.appendChild(closeBtn);
  holder.appendChild(banner);
}

// ── Notification settings ──────────────────────────────────────────────
async function loadNotificationSettings() {
  try {
    const res = await fetch("/api/me/settings");
    if (!res.ok) return;
    const data = await res.json();
    const input = $("#webhook-url-input");
    if (input && data.notify_webhook_url) input.value = data.notify_webhook_url;
  } catch {}
}

async function loadPrivacySettings() {
  try {
    const res = await fetch("/api/me/settings");
    if (!res.ok) return;
    const data = await res.json();
    const toggle = $("#private-by-default-toggle");
    const label = $("#privacy-label");
    if (toggle) toggle.checked = !!data.private_by_default;
    if (label) label.textContent = data.private_by_default ? "private" : "public";
    const bio = $("#profile-bio");
    const xh = $("#profile-x-handle");
    if (bio && data.bio) bio.value = data.bio;
    if (xh && data.x_handle) xh.value = data.x_handle;
  } catch {}
}

async function loadProfileLink() {
  try {
    const me = await fetch("/api/me").then(r => r.ok ? r.json() : null);
    if (!me?.login) return;
    const link = $("#profile-public-link");
    if (link) { link.href = `/@${me.login}`; link.textContent = `/@${me.login}`; }
  } catch {}
}

window.saveProfile = async function () {
  const bio = ($("#profile-bio") || {}).value || null;
  const x_handle = ($("#profile-x-handle") || {}).value || null;
  const status = $("#profile-status");
  try {
    const res = await fetch("/api/me/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bio, x_handle }),
    });
    if (res.ok) {
      if (status) { status.textContent = "Saved."; status.style.color = "var(--accent, #e50914)"; }
    } else {
      if (status) { status.textContent = "Save failed."; status.style.color = "var(--error, #f87171)"; }
    }
  } catch {
    if (status) { status.textContent = "Network error."; status.style.color = "var(--error, #f87171)"; }
  }
  setTimeout(() => { if (status) status.textContent = ""; }, 3000);
};

window.saveWebhook = async function () {
  const input = $("#webhook-url-input");
  const status = $("#webhook-status");
  const url = input ? input.value.trim() : "";
  if (!status) return;

  if (url && !url.startsWith("https://")) {
    status.textContent = "URL must start with https://";
    status.style.color = "var(--error, #f87171)";
    return;
  }

  try {
    const res = await fetch("/api/me/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notify_webhook_url: url || null }),
    });
    if (res.ok) {
      status.textContent = url ? "Saved — you'll get a Slack/Discord ping on failures." : "Cleared.";
      status.style.color = "var(--accent, #e50914)";
    } else {
      const err = await res.json().catch(() => ({}));
      status.textContent = err.error ?? "Save failed.";
      status.style.color = "var(--error, #f87171)";
    }
  } catch {
    status.textContent = "Network error.";
    status.style.color = "var(--error, #f87171)";
  }
  setTimeout(() => { if (status) status.textContent = ""; }, 4000);
};

window.clearWebhook = function () {
  const input = $("#webhook-url-input");
  if (input) input.value = "";
  window.saveWebhook();
};

window.testWebhook = async function () {
  const status = $("#test-webhook-status");
  const btn = $("#btn-test-webhook");
  if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
  try {
    const res = await fetch("/api/me/settings/test-webhook", { method: "POST" });
    const data = await res.json();
    if (res.ok) {
      if (status) { status.textContent = "Sent! Check your channel."; status.style.color = "var(--green, #10b981)"; }
    } else {
      if (status) { status.textContent = data.error || "Failed"; status.style.color = "var(--error, #f87171)"; }
    }
  } catch {
    if (status) { status.textContent = "Network error."; status.style.color = "var(--error, #f87171)"; }
  }
  if (btn) { btn.disabled = false; btn.textContent = "Send test"; }
  setTimeout(() => { if (status) status.textContent = ""; }, 4000);
};

window.savePrivacy = async function (checked) {
  const status = $("#privacy-status");
  const label = $("#privacy-label");
  try {
    const res = await fetch("/api/me/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ private_by_default: checked }),
    });
    if (res.ok) {
      if (label) label.textContent = checked ? "private" : "public";
      if (status) { status.textContent = "Saved."; status.style.color = "var(--accent, #e50914)"; }
    } else {
      if (status) { status.textContent = "Save failed."; status.style.color = "var(--error, #f87171)"; }
    }
  } catch {
    if (status) { status.textContent = "Network error."; status.style.color = "var(--error, #f87171)"; }
  }
  setTimeout(() => { if (status) status.textContent = ""; }, 3000);
};

// ── Dashboard init ─────────────────────────────────────────────────────
if (ON_DASHBOARD) {
  (async () => {
    activationToken = showTokenBannerIfNew();
    const me = await loadMe();
    if (!me) return;
    renderUser(me);
    setText("#welcome-title", "Welcome, " + me.login + ".");
    let agents;
    try {
      agents = await loadAgents();
    } catch (error) {
      renderDashboardLoadError(error.message);
      return;
    }
    renderAggStats(agents);
    renderAgents(agents, me);
    renderActivation(agents, me);
    await loadMaskedKey();
    await loadNotificationSettings();
    await loadPrivacySettings();
    loadProfileLink();

    // Personalize install snippet with first agent slug
    const snippet = $("#install-snippet code");
    if (snippet && agents.length) {
      snippet.textContent = snippet.textContent.replace("my-agent", agents[0].slug);
    }
  })();
}
