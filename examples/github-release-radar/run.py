#!/usr/bin/env python3
"""GitHub Release Radar — tracks latest releases from popular OSS repos."""
import asyncio, random, urllib.request, json, os
from datetime import datetime, timezone
import bench

REPOS = ["vercel/next.js", "facebook/react", "microsoft/typescript",
         "vitejs/vite", "tailwindlabs/tailwindcss", "prisma/prisma",
         "supabase/supabase", "trpc/trpc", "shadcn-ui/ui", "biomejs/biome"]
KEY = os.environ["BENCH_KEY"]  # get your key from bench dashboard
ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")

def latest_release(repo):
    url = f"https://api.github.com/repos/{repo}/releases/latest"
    headers = {"User-Agent": "bench-agent/1.0", "Accept": "application/vnd.github+json"}
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=10) as r:
        d = json.load(r)
    published = d.get("published_at", "")
    age_days = None
    if published:
        dt = datetime.fromisoformat(published.replace("Z", "+00:00"))
        age_days = (datetime.now(timezone.utc) - dt).days
    return {
        "repo": repo,
        "tag": d.get("tag_name"),
        "name": d.get("name"),
        "prerelease": d.get("prerelease", False),
        "age_days": age_days,
        "published_at": published,
    }

async def main():
    agent = bench.observe(api_key=KEY, agent="github-release-radar",
                          display_name="GitHub Release Radar", endpoint=ENDPOINT)
    batch = random.sample(REPOS, 5)
    async with agent.task_ctx("scan-releases", {"repos": batch}) as task:
        releases = []
        rate_limited = 0
        for repo in batch:
            try:
                r = latest_release(repo)
                releases.append(r)
                age = f"{r['age_days']}d ago" if r["age_days"] is not None else "?"
                pre = " [pre]" if r["prerelease"] else ""
                print(f"  {repo}: {r['tag']}{pre} — {age}")
            except Exception as e:
                if "403" in str(e):
                    rate_limited += 1
                print(f"  {repo}: no release ({e})")
        if not releases and rate_limited == 0:
            raise RuntimeError("no releases fetched")
        fresh = [r for r in releases if r["age_days"] is not None and r["age_days"] <= 30]
        task.metadata({"scanned": len(releases), "releases": releases, "fresh_count": len(fresh), "rate_limited": rate_limited})
        task.log("releases_found", len(releases))
        if releases:
            lines = [f"{r['repo']}: {r['tag']} ({r['age_days']}d ago)" for r in releases if r.get("tag")]
            task.set_output(f"{len(fresh)}/{len(releases)} releases in last 30 days\n" + "\n".join(lines))
        else:
            task.set_output(f"GitHub API rate limited ({rate_limited}/{len(batch)} repos affected) — retry in ~1hr")

asyncio.run(main())
