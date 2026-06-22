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
const timeAgo = (iso) => {
  if (!iso) return "—";
  const d = Date.now() - new Date(iso).getTime();
  const s = Math.floor(d / 1000);
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
};

const ON_LANDING = window.location.pathname === "/" || window.location.pathname === "/index.html";
const ON_DASHBOARD = window.location.pathname.startsWith("/dashboard");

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
}

async function loadAgents() {
  try {
    return await fetch("/api/agents").then((r) => r.ok ? r.json() : []);
  } catch { return []; }
}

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
    const row = el("div", "dash-agent-row");
    row.onclick = () => { window.location.href = "/u/" + me.login + "/" + a.slug; };

    const dot = el("span", "row-dot");
    dot.style.cssText = "width:8px;height:8px;border-radius:50%;background:" +
      (a.last_event_at && Date.now() - new Date(a.last_event_at).getTime() < 60000 ? "#10b981" : "#52525b");

    const slug = el("span", "ar-slug", a.slug);
    const dn = el("span", "muted", " · " + (a.display_name || a.slug));
    dn.style.fontSize = "11.5px";

    const meta = el("span", "ar-meta",
      a.total_runs + " runs · " + (a.last_event_at ? timeAgo(a.last_event_at) + " ago" : "no events"));

    row.appendChild(dot);
    row.appendChild(slug);
    row.appendChild(dn);
    row.appendChild(meta);
    list.appendChild(row);
  });
}

function showTokenBannerIfNew() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("welcome") !== "1") return;
  const token = url.searchParams.get("token");
  if (!token) return;
  const holder = $("#token-banner-holder");
  if (!holder) return;

  const banner = el("div", "token-banner");
  banner.appendChild(el("div", "", "Your Bench API key — save it now, it won't be shown again:"));
  const codeWrap = el("div", "");
  codeWrap.style.marginTop = "10px";
  const code = document.createElement("code");
  code.textContent = token;
  codeWrap.appendChild(code);
  banner.appendChild(codeWrap);
  holder.appendChild(banner);

  url.searchParams.delete("welcome");
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.pathname + (url.search || ""));
}

if (ON_DASHBOARD) {
  (async () => {
    showTokenBannerIfNew();
    const me = await loadMe();
    if (!me) return;
    renderUser(me);
    $("#welcome-title").textContent = "Welcome, " + me.login + ".";
    const agents = await loadAgents();
    renderAgents(agents, me);
  })();
}
