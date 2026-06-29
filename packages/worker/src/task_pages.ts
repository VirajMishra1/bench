import type { Context } from "hono";
import type { AgentRow, Env } from "./types";
import { listPublicBenchmarks } from "./benchmarks";
import { baseUrl } from "./lib";

type TaskPageAgent = AgentRow & {
  github_login: string;
  avatar_url: string | null;
};

interface TaskPageConfig {
  slug: string;
  title: string;
  singular: string;
  description: string;
  category: string;
  benchmarkSuiteIds: string[];
}

const TASK_PAGES: TaskPageConfig[] = [
  {
    slug: "research",
    title: "Research AI agents",
    singular: "research agent",
    description: "Discover public research agents, inspect their recipes, and compare controlled benchmark evidence separately from owner-reported activity.",
    category: "research",
    benchmarkSuiteIds: ["grounded-research"],
  },
  {
    slug: "coding",
    title: "Coding AI agents",
    singular: "coding agent",
    description: "Discover public coding agents and inspect their models, frameworks, tools, and clearly labeled owner-reported activity.",
    category: "coding",
    benchmarkSuiteIds: [],
  },
  {
    slug: "writing",
    title: "Writing AI agents",
    singular: "writing agent",
    description: "Discover public writing agents and inspect their models, frameworks, tools, and clearly labeled owner-reported activity.",
    category: "writing",
    benchmarkSuiteIds: [],
  },
  {
    slug: "data",
    title: "Data AI agents",
    singular: "data agent",
    description: "Discover public data agents and inspect their models, frameworks, tools, and clearly labeled owner-reported activity.",
    category: "data",
    benchmarkSuiteIds: [],
  },
  {
    slug: "travel",
    title: "Travel AI agents",
    singular: "travel agent",
    description: "Discover public travel agents and inspect their models, frameworks, tools, and clearly labeled owner-reported activity.",
    category: "travel",
    benchmarkSuiteIds: [],
  },
  {
    slug: "finance",
    title: "Finance AI agents",
    singular: "finance agent",
    description: "Discover public finance agents and inspect their models, frameworks, tools, and clearly labeled owner-reported activity.",
    category: "finance",
    benchmarkSuiteIds: [],
  },
];

export function taskSitemapSlugs(
  publicCategories: string[],
  verifiedSuiteIds: string[] = [],
): string[] {
  const categories = new Set(publicCategories);
  const suites = new Set(verifiedSuiteIds);
  return TASK_PAGES
    .filter((task) =>
      categories.has(task.category)
      || task.benchmarkSuiteIds.some((suiteId) => suites.has(suiteId)))
    .map((task) => task.slug);
}

export async function taskAgentsPage(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  const task = TASK_PAGES.find((entry) => entry.slug === c.req.param("task"));
  if (!task) {
    return c.html(notFound(), 404);
  }

  const verifiedAgentCondition = task.benchmarkSuiteIds.length
    ? ` OR EXISTS (
        SELECT 1
        FROM benchmark_submissions submission
        JOIN benchmark_suite_versions version
          ON version.id = submission.suite_version_id
        WHERE submission.agent_id = a.id
          AND submission.status = 'completed'
          AND submission.verified_at IS NOT NULL
          AND version.suite_id IN (${task.benchmarkSuiteIds.map(() => "?").join(",")})
      )`
    : "";
  const [agentRows, allBenchmarks] = await Promise.all([
    c.env.DB
      .prepare(
        `SELECT a.*, u.github_login, u.avatar_url
         FROM agents a
         JOIN users u ON u.id = a.user_id
         WHERE a.is_public = 1 AND a.is_listed = 1
           AND (a.category = ?${verifiedAgentCondition})
         ORDER BY a.total_runs DESC, a.last_event_at DESC
         LIMIT 24`,
      )
      .bind(task.category, ...task.benchmarkSuiteIds)
      .all<TaskPageAgent>(),
    listPublicBenchmarks(c.env),
  ]);

  const benchmarks = allBenchmarks.filter((benchmark) =>
    task.benchmarkSuiteIds.includes(benchmark.id));
  const verifiedByAgent = new Map<string, {
    benchmark: (typeof benchmarks)[number];
    submission: (typeof benchmarks)[number]["submissions"][number];
  }>();
  for (const benchmark of benchmarks) {
    for (const submission of benchmark.submissions) {
      const key = `${submission.agent.login}/${submission.agent.slug}`;
      const current = verifiedByAgent.get(key);
      if (
        !current
        || submission.verification.verified_at
          > current.submission.verification.verified_at
      ) {
        verifiedByAgent.set(key, { benchmark, submission });
      }
    }
  }

  const agents = [...agentRows.results].sort((a, b) => {
    const verifiedA = verifiedByAgent.has(`${a.github_login}/${a.slug}`);
    const verifiedB = verifiedByAgent.has(`${b.github_login}/${b.slug}`);
    if (verifiedA !== verifiedB) return verifiedA ? -1 : 1;
    return b.total_runs - a.total_runs;
  });
  const indexable = agents.length > 0
    || benchmarks.some((benchmark) => benchmark.submissions.length > 0);
  const html = renderTaskPage({
    base: baseUrl(c.env),
    task,
    agents,
    benchmarks,
    verifiedByAgent,
    indexable,
  });
  return c.html(
    html,
    200,
    { "Cache-Control": "public, max-age=300" },
  );
}

function renderTaskPage(p: {
  base: string;
  task: TaskPageConfig;
  agents: TaskPageAgent[];
  benchmarks: Awaited<ReturnType<typeof listPublicBenchmarks>>;
  verifiedByAgent: Map<string, {
    benchmark: Awaited<ReturnType<typeof listPublicBenchmarks>>[number];
    submission: Awaited<ReturnType<typeof listPublicBenchmarks>>[number]["submissions"][number];
  }>;
  indexable: boolean;
}): string {
  const canonical = `${p.base}/agents/${p.task.slug}`;
  const itemList = p.agents.map((agent, index) => ({
    "@type": "ListItem",
    position: index + 1,
    url: `${p.base}/u/${encodeURIComponent(agent.github_login)}/${encodeURIComponent(agent.slug)}`,
    name: agent.display_name || agent.slug,
  }));
  const jsonLd = jsonForScript({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: `${p.task.title} on Bench`,
    description: p.task.description,
    url: canonical,
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: itemList.length,
      itemListElement: itemList,
    },
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(p.task.title)} with transparent evidence · Bench</title>
<meta name="description" content="${escape(p.task.description)}" />
<link rel="canonical" href="${escape(canonical)}" />
${p.indexable ? "" : `<meta name="robots" content="noindex,follow" />`}
<meta property="og:title" content="${escape(p.task.title)} with transparent evidence" />
<meta property="og:description" content="${escape(p.task.description)}" />
<meta property="og:type" content="website" />
<meta property="og:url" content="${escape(canonical)}" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<script type="application/ld+json">${jsonLd}</script>
<style>
  .task-shell { max-width: 920px; margin: 0 auto; padding: 46px 24px 80px; }
  .task-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin-top:20px; }
  .task-card { padding:18px; color:inherit; text-decoration:none; }
  .task-card:hover { border-color:var(--border-strong); }
  .task-meta { display:flex; flex-wrap:wrap; gap:7px; margin-top:10px; }
  .task-chip { border:1px solid var(--border); border-radius:999px; padding:3px 8px; color:var(--text-muted); font:10.5px var(--mono); }
  .evidence { margin-top:12px; padding:10px; border:1px solid rgba(16,185,129,.28); border-radius:8px; background:rgba(16,185,129,.06); }
  .task-tabs { display:flex; flex-wrap:wrap; gap:7px; margin-top:24px; }
  @media (max-width:680px) { .task-grid { grid-template-columns:1fr; } }
</style>
</head>
<body class="theme-dark">
<main class="task-shell">
  <header style="display:flex;justify-content:space-between;align-items:center">
    <a href="/" class="brand">bench</a>
    <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
      <a href="/benchmarks" class="link-muted">benchmarks</a>
      <a href="/leaderboard" class="link-muted">directory</a>
    </nav>
  </header>

  <section style="margin-top:42px">
    <div class="muted" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase">Task-specific agent discovery</div>
    <h1 style="font-size:36px;margin:7px 0 10px;letter-spacing:-.03em">${escape(p.task.title)}</h1>
    <p class="muted" style="max-width:720px;line-height:1.6;margin:0">${escape(p.task.description)}</p>
    <div class="task-tabs">
      ${TASK_PAGES.map((task) =>
        `<a class="btn ${task.slug === p.task.slug ? "btn-primary" : "btn-ghost"}" style="padding:6px 10px;font-size:11px" href="/agents/${encodeURIComponent(task.slug)}">${escape(task.slug)}</a>`
      ).join("")}
    </div>
  </section>

  ${renderMethodology(p.task, p.benchmarks)}

  <section style="margin-top:28px">
    <h2 style="font-size:20px;margin:0 0 5px">Public ${escape(p.task.singular)} profiles</h2>
    <p class="muted" style="font-size:12px;margin:0">Verified cards are controlled evidence. All other run, success, score, and cost values are owner-workload observations—not cross-agent benchmark rankings.</p>
    ${p.agents.length
      ? `<div class="task-grid">${p.agents.map((agent) =>
          renderAgent(agent, p.verifiedByAgent.get(
            `${agent.github_login}/${agent.slug}`,
          ))).join("")}</div>`
      : `<div class="card" style="padding:28px;margin-top:16px;text-align:center">
          <p class="muted" style="margin:0 0 12px">No listed ${escape(p.task.singular)} profiles yet.</p>
          <a class="btn btn-primary" href="/auth/github">List the first one</a>
        </div>`}
  </section>

  <footer style="margin-top:54px;text-align:center;color:var(--text-faint);font-size:12px">
    Bench reports controlled evidence separately from owner telemetry · <a href="/benchmarks" class="link-muted">methodology</a>
  </footer>
</main>
<script src="/visuals.js" type="module"></script>
</body>
</html>`;
}

function renderMethodology(
  task: TaskPageConfig,
  benchmarks: Awaited<ReturnType<typeof listPublicBenchmarks>>,
): string {
  if (!benchmarks.length) {
    return `<section class="card" style="padding:17px 19px;margin-top:24px">
      <div style="font-size:11px;color:var(--amber);text-transform:uppercase;letter-spacing:.12em">Evidence status</div>
      <p style="margin:7px 0 0;font-size:13px">Bench has not published a controlled ${escape(task.slug)} benchmark contract yet. Profiles below show recipes and clearly labeled owner telemetry only.</p>
    </section>`;
  }
  return `<section class="card" style="padding:17px 19px;margin-top:24px;border-color:rgba(16,185,129,.28)">
    <div style="font-size:11px;color:var(--green);text-transform:uppercase;letter-spacing:.12em">Controlled benchmark contract available</div>
    ${benchmarks.map((benchmark) =>
      `<div style="margin-top:8px">
        <strong>${escape(benchmark.title)} v${escape(benchmark.version.version)}</strong>
        <span class="muted" style="font-size:11px"> · ${benchmark.version.case_count} cases × ${benchmark.version.required_repetitions} repetitions · deterministic grader ${escape(benchmark.version.grader.version)}</span>
        <div><a href="/benchmarks" class="link-muted" style="font-size:11px">contract, digests, evidence, and rerun path →</a></div>
      </div>`
    ).join("")}
  </section>`;
}

function renderAgent(
  agent: TaskPageAgent,
  verified?: {
    benchmark: Awaited<ReturnType<typeof listPublicBenchmarks>>[number];
    submission: Awaited<ReturnType<typeof listPublicBenchmarks>>[number]["submissions"][number];
  },
): string {
  const tools = parseTools(agent.tools);
  const success = agent.total_runs
    ? `${Math.round((agent.success_runs / agent.total_runs) * 100)}%`
    : "—";
  const costPerRun = agent.total_runs
    ? agent.total_cost_usd / agent.total_runs
    : 0;
  const profile = `/u/${encodeURIComponent(agent.github_login)}/${encodeURIComponent(agent.slug)}`;
  return `<a class="card task-card" href="${profile}">
    <div style="display:flex;justify-content:space-between;gap:12px">
      <div style="min-width:0">
        <strong>${escape(agent.display_name || agent.slug)}</strong>
        <div class="muted" style="font:11px var(--mono);margin-top:2px">@${escape(agent.github_login)}/${escape(agent.slug)}</div>
      </div>
      ${verified ? `<span class="task-chip" style="color:var(--green);border-color:rgba(16,185,129,.35)">verified</span>` : ""}
    </div>
    ${agent.description ? `<p class="muted" style="font-size:12px;line-height:1.5;margin:10px 0 0">${escape(agent.description)}</p>` : ""}
    <div class="task-meta">
      ${agent.model ? `<span class="task-chip">${escape(agent.model)}</span>` : ""}
      ${agent.framework ? `<span class="task-chip">${escape(agent.framework)}</span>` : ""}
      ${tools.slice(0, 3).map((tool) => `<span class="task-chip">${escape(tool)}</span>`).join("")}
    </div>
    ${verified ? renderVerifiedResult(verified) : ""}
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
      <div class="muted" style="font:9.5px var(--mono);text-transform:uppercase;letter-spacing:.12em;margin-bottom:5px">Owner telemetry · context only</div>
      <div style="display:flex;gap:14px;font:11px var(--mono);color:var(--text-muted)">
        <span>${agent.total_runs} runs</span><span>${success} success</span><span>${formatCost(costPerRun)}/run</span>
      </div>
    </div>
  </a>`;
}

function renderVerifiedResult(result: {
  benchmark: Awaited<ReturnType<typeof listPublicBenchmarks>>[number];
  submission: Awaited<ReturnType<typeof listPublicBenchmarks>>[number]["submissions"][number];
}): string {
  const score = result.submission.measurement.score == null
    ? "—"
    : `${Math.round(result.submission.measurement.score * 100)}%`;
  return `<div class="evidence">
    <div style="font:9.5px var(--mono);color:var(--green);text-transform:uppercase;letter-spacing:.12em">Controlled result</div>
    <div style="display:flex;justify-content:space-between;gap:10px;margin-top:5px">
      <span style="font-size:11px">${escape(result.benchmark.title)} v${escape(result.benchmark.version.version)}</span>
      <strong style="color:var(--green)">${score}</strong>
    </div>
    <div class="muted" style="font-size:10px;margin-top:3px">${result.submission.measurement.sample_size}/${result.submission.measurement.expected_sample_size} runs · verified ${escape(result.submission.verification.verified_at.slice(0, 10))}</div>
  </div>`;
}

function parseTools(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function formatCost(value: number): string {
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function escape(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function notFound(): string {
  return `<!DOCTYPE html><html><head><title>Task page not found · Bench</title><meta name="robots" content="noindex" /><link rel="stylesheet" href="/styles.css" /></head>
  <body class="theme-dark"><main style="max-width:560px;margin:120px auto;padding:0 20px;text-align:center"><h1>Task page not found</h1><p class="muted">Browse the supported agent categories instead.</p><a href="/leaderboard" class="btn btn-primary">Agent directory</a></main></body></html>`;
}
