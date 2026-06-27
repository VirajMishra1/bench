# bench/report GitHub Action

Post Bench agent stats as a PR comment after your CI runs.

```yaml
- uses: VirajMishra1/bench/packages/github-action@main
  with:
    bench-key: ${{ secrets.BENCH_KEY }}
    agent: my-agent
```

That's it. Every PR gets a comment like this:

---

## 🎯 Bench Report — `my-agent` @ `a1b2c3d`

| Metric | Value |
|--------|-------|
| Tasks run (lifetime) | 1,247 |
| Success rate | 91% |
| Avg eval score | 0.87 🟢 |
| Cost / run | $0.0041 |
| P50 latency | 1,240ms |
| P95 latency | 3,810ms |

**Recent tasks:**

| Status | Task | Eval | Duration | Cost |
|--------|------|------|----------|------|
| ✅ `search` | 0.92 | 1.2s | $0.004 |
| ✅ `summarize` | 0.87 | 0.8s | $0.002 |
| ❌ `classify` | — | 2.1s | $0.006 |

[View full dashboard →](https://bench.virajmishratakehome.workers.dev/u/you/my-agent)

---

## Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `bench-key` | ✅ | — | Your Bench API key (`bk_xxx`) — store as a repo secret |
| `agent` | ✅ | — | Agent slug to report on |
| `bench-url` | | `https://bench.virajmishratakehome.workers.dev` | Bench instance URL (for self-hosters) |
| `github-token` | | `${{ github.token }}` | Token for posting PR comments |
| `fail-below-score` | | — | Fail CI if avg eval score drops below this (0–1) |

## Full example

```yaml
name: CI
on: [pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: "20" }
      - run: npm ci
      - run: npm test  # your agent runs here, instrumented with @virajmishra1/bench-sdk

      - uses: VirajMishra1/bench/packages/github-action@main
        if: always()  # post report even if tests fail
        with:
          bench-key: ${{ secrets.BENCH_KEY }}
          agent: my-agent
          fail-below-score: "0.70"  # optional: fail CI if quality drops
```
