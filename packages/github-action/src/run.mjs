/**
 * Bench GitHub Action — fetches agent stats from the Bench API and posts
 * a formatted comment on the current pull request.
 *
 * Runs as a plain ESM script (Node 20) — no bundling needed.
 * All inputs arrive via environment variables set by action.yml.
 */

const {
  BENCH_KEY,
  BENCH_AGENT,
  BENCH_URL = "https://bench.virajmishratakehome.workers.dev",
  GITHUB_TOKEN,
  FAIL_BELOW_SCORE,
  GITHUB_REPOSITORY,
  GITHUB_SHA,
  PR_NUMBER,
} = process.env;

async function main() {
  if (!BENCH_KEY || !BENCH_AGENT) {
    console.error("::error::bench-key and agent inputs are required");
    process.exit(1);
  }

  // ── 1. Resolve our own login, then fetch agent stats from Bench ─────
  // /api/agents/:login/:slug/stats is path-scoped by owner (slugs are only
  // unique per account), so we need our own github_login first. /tasks is
  // already account-scoped server-side via the X-Bench-Key, no login needed.
  let stats, tasks, benchLogin;
  try {
    const meRes = await fetch(`${BENCH_URL}/api/me`, {
      headers: { "X-Bench-Key": BENCH_KEY },
    });
    if (!meRes.ok) {
      const body = await meRes.text().catch(() => meRes.status);
      console.error(`::warning::Bench auth failed (${meRes.status}): ${body}`);
      process.exit(0); // Don't fail CI just because bench is unreachable
    }
    const me = await meRes.json();
    benchLogin = me.login;

    const [statsRes, tasksRes] = await Promise.all([
      fetch(`${BENCH_URL}/api/agents/${encodeURIComponent(me.login)}/${encodeURIComponent(BENCH_AGENT)}/stats`, {
        headers: { "X-Bench-Key": BENCH_KEY },
      }),
      fetch(`${BENCH_URL}/api/agents/${encodeURIComponent(BENCH_AGENT)}/tasks`, {
        headers: { "X-Bench-Key": BENCH_KEY },
      }),
    ]);

    if (!statsRes.ok) {
      const body = await statsRes.text().catch(() => statsRes.status);
      console.error(`::warning::Bench stats fetch failed (${statsRes.status}): ${body}`);
      process.exit(0); // Don't fail CI just because bench is unreachable
    }

    const statsBody = await statsRes.json();
    stats = statsBody.stats ?? statsBody;
    tasks = tasksRes.ok ? await tasksRes.json() : [];
  } catch (err) {
    console.error(`::warning::Bench unreachable: ${err.message}`);
    process.exit(0);
  }

  // ── 2. Build comment markdown ────────────────────────────────────────
  const successRate = stats.total_runs
    ? Math.round((stats.success_runs / stats.total_runs) * 100)
    : null;

  const avgScore = stats.avg_eval_score
    ? stats.avg_eval_score.toFixed(2)
    : null;

  const costPerRun = stats.total_runs && stats.total_cost_usd
    ? (stats.total_cost_usd / stats.total_runs).toFixed(4)
    : null;

  const profileUrl = `${BENCH_URL}/u/${encodeURIComponent(benchLogin)}/${encodeURIComponent(BENCH_AGENT)}`;
  const shortSha = (GITHUB_SHA ?? "").slice(0, 7);

  const scoreEmoji = (s) => {
    if (!s) return "—";
    const n = parseFloat(s);
    if (n >= 0.85) return `${s} 🟢`;
    if (n >= 0.60) return `${s} 🟡`;
    return `${s} 🔴`;
  };

  const fmtStatus = (s) => s === "success" ? "✅" : s === "failed" ? "❌" : "⏳";

  const recentRows = (Array.isArray(tasks) ? tasks.slice(0, 5) : [])
    .map((t) => {
      const dur = t.duration_ms ? `${(t.duration_ms / 1000).toFixed(1)}s` : "—";
      const score = t.eval_score != null ? t.eval_score.toFixed(2) : "—";
      const cost = t.cost_usd ? `$${t.cost_usd.toFixed(4)}` : "—";
      return `| ${fmtStatus(t.status)} \`${(t.name ?? "task").slice(0, 30)}\` | ${score} | ${dur} | ${cost} |`;
    })
    .join("\n");

  const comment = [
    `## 🎯 Bench Report — \`${BENCH_AGENT}\` @ \`${shortSha}\``,
    "",
    "| Metric | Value |",
    "|--------|-------|",
    `| Tasks run (lifetime) | ${stats.total_runs ?? "—"} |`,
    `| Success rate | ${successRate != null ? successRate + "%" : "—"} |`,
    `| Avg eval score | ${scoreEmoji(avgScore)} |`,
    `| Cost / run | ${costPerRun ? "$" + costPerRun : "—"} |`,
    `| P50 latency | ${stats.p50_latency_ms ? stats.p50_latency_ms + "ms" : "—"} |`,
    `| P95 latency | ${stats.p95_latency_ms ? stats.p95_latency_ms + "ms" : "—"} |`,
    "",
    recentRows
      ? ["**Recent tasks:**", "", "| Status | Task | Eval | Duration | Cost |", "|--------|------|------|----------|------|", recentRows, ""].join("\n")
      : "",
    `[View full dashboard →](${profileUrl})`,
  ].join("\n");

  // ── 3. Post PR comment ──────────────────────────────────────────────
  const prNum = PR_NUMBER ? parseInt(PR_NUMBER, 10) : null;

  if (!prNum || !GITHUB_TOKEN || !GITHUB_REPOSITORY) {
    console.log("Not a PR or missing token — printing report to log only.");
    console.log(comment);
    return checkScore(avgScore);
  }

  const [owner, repo] = GITHUB_REPOSITORY.split("/");
  const apiBase = `https://api.github.com/repos/${owner}/${repo}`;

  // Find and update existing bench comment, or create new one
  const listRes = await fetch(`${apiBase}/issues/${prNum}/comments?per_page=100`, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
  });

  let existingId = null;
  if (listRes.ok) {
    const comments = await listRes.json();
    const existing = comments.find((c) => c.body?.includes("🎯 Bench Report"));
    if (existing) existingId = existing.id;
  }

  const method = existingId ? "PATCH" : "POST";
  const url = existingId
    ? `${apiBase}/issues/comments/${existingId}`
    : `${apiBase}/issues/${prNum}/comments`;

  const postRes = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ body: comment }),
  });

  if (!postRes.ok) {
    const err = await postRes.text().catch(() => postRes.status);
    console.error(`::warning::Failed to post PR comment: ${err}`);
  } else {
    console.log(`Bench report posted to PR #${prNum}`);
  }

  checkScore(avgScore);
}

function checkScore(avgScore) {
  const threshold = FAIL_BELOW_SCORE ? parseFloat(FAIL_BELOW_SCORE) : null;
  if (threshold != null && avgScore != null && parseFloat(avgScore) < threshold) {
    console.error(`::error::Bench eval score ${avgScore} is below threshold ${threshold}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`::error::${err.message}`);
  process.exit(1);
});
