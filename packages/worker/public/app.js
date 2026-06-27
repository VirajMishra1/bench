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
  sep.style.cssText = "margin-left:auto;margin-right:4px";
  const out = el("a", "dim", "out");
  out.href = "#";
  out.style.fontSize = "11px";
  out.addEventListener("click", async (e) => {
    e.preventDefault();
    await fetch("/auth/signout", { method: "POST" });
    window.location.href = "/";
  });
  holder.appendChild(sep);
  holder.appendChild(out);
}

async function loadAgents() {
  try {
    return await fetch("/api/agents").then((r) => r.ok ? r.json() : []);
  } catch { return []; }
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

  agents.forEach((a) => {
    list.appendChild(buildAgentCard(a, me));
  });
}

function buildAgentCard(a, me) {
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
  viewLink.textContent = "Profile →";
  actions.appendChild(viewLink);

  const badgeButton = el("button", "btn btn-ghost btn-xs", "Copy badge");
  const profileUrl = window.location.origin + "/u/" + me.login + "/" + a.slug;
  const badgeUrl = window.location.origin + "/badge/" + me.login + "/" + a.slug + ".svg";
  const badgeMarkdown = "[![" + a.slug + "](" + badgeUrl + ")](" + profileUrl + ")";
  badgeButton.addEventListener("click", () => copyText(badgeMarkdown, badgeButton));
  actions.appendChild(badgeButton);

  const toggle = el("button", "settings-toggle", "Settings ");
  toggle.appendChild(makeChevronSvg());
  toggle.addEventListener("click", () => toggleSettingsPanel(card, toggle));
  actions.appendChild(toggle);

  top.appendChild(actions);
  card.appendChild(top);

  // ── Settings panel (hidden by default) ─────────────────────────
  card.appendChild(buildSettingsPanel(a, me, card));

  return card;
}

// ── Settings panel builder ─────────────────────────────────────────────
function buildSettingsPanel(a, me, card) {
  const panel = el("div", "agent-settings-panel");
  panel.dataset.panelFor = a.slug;

  panel.appendChild(buildDistributionPanel(a, me));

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

  panel.appendChild(form);

  // Tasks mini-panel
  panel.appendChild(buildTasksPanel(a));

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

function buildDistributionPanel(a, me) {
  const profileUrl = window.location.origin + "/u/" + me.login + "/" + a.slug;
  const badgeUrl = window.location.origin + "/badge/" + me.login + "/" + a.slug + ".svg";
  const badgeMarkdown = "[![" + a.slug + "](" + badgeUrl + ")](" + profileUrl + ")";

  const wrap = el("div", "agent-distribution");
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

  const body = el("div", "agent-distribution-body");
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
  actions.appendChild(copyButton);
  actions.appendChild(profileLink);
  body.appendChild(actions);
  wrap.appendChild(body);
  return wrap;
}

// ── Tasks mini-panel ───────────────────────────────────────────────────
function buildTasksPanel(a) {
  const wrap = el("div", "tasks-panel");
  wrap.appendChild(el("div", "tasks-panel-header", "Recent tasks"));

  const listEl = el("div", "task-list");
  listEl.dataset.taskListFor = a.slug;
  listEl.appendChild(el("span", "tasks-empty", "—"));

  const loadBtn = el("button", "load-tasks-btn", "Load tasks");
  loadBtn.addEventListener("click", async () => {
    loadBtn.textContent = "Loading…";
    loadBtn.disabled = true;
    try {
      const tasks = await fetch("/api/agents/" + a.slug + "/tasks").then(r => r.ok ? r.json() : []);
      renderTaskList(listEl, tasks);
    } catch {
      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
      listEl.appendChild(el("span", "tasks-empty", "Failed to load."));
    }
    loadBtn.remove();
  });

  wrap.appendChild(listEl);
  wrap.appendChild(loadBtn);
  return wrap;
}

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
      row.appendChild(el("span", "task-cost", fmtCost(t.cost_usd)));
    }
    if (t.duration_ms) {
      row.appendChild(el("span", "task-dur", fmtMs(t.duration_ms)));
    }

    listEl.appendChild(row);
  });
}

// ── Toggle settings panel ──────────────────────────────────────────────
function toggleSettingsPanel(card, toggleBtn) {
  const panel = $(".agent-settings-panel", card);
  const isOpen = panel.classList.contains("open");
  panel.classList.toggle("open", !isOpen);
  toggleBtn.classList.toggle("open", !isOpen);
  if (!isOpen) {
    const loadTasksButton = $(".load-tasks-btn", panel);
    if (loadTasksButton) loadTasksButton.click();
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
  const categoryEl = $('[data-field="category"]', panel);

  const body = { is_public: isPublic, description };
  if (isListedEl) body.is_listed = isListedEl.checked;
  if (displayName != null) body.display_name = displayName.trim();
  if (hideInputsEl) body.hide_inputs = hideInputsEl.checked;
  if (hideOutputsEl) body.hide_outputs = hideOutputsEl.checked;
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
  if (url.searchParams.get("welcome") !== "1") return;
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  if (!token) return;
  const holder = $("#token-banner-holder");
  if (!holder) return;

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
  window.history.replaceState({}, "", url.pathname + (url.search || ""));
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
    showTokenBannerIfNew();
    const me = await loadMe();
    if (!me) return;
    renderUser(me);
    setText("#welcome-title", "Welcome, " + me.login + ".");
    const agents = await loadAgents();
    renderAggStats(agents);
    renderAgents(agents, me);
    await loadMaskedKey();
    await loadNotificationSettings();
    await loadPrivacySettings();

    // Personalize install snippet with first agent slug
    const snippet = $("#install-snippet code");
    if (snippet && agents.length) {
      snippet.textContent = snippet.textContent.replace("my-agent", agents[0].slug);
    }
  })();
}
