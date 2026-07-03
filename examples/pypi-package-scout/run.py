#!/usr/bin/env python3
"""PyPI Package Scout — health check for popular Python packages via PyPI JSON API."""
import asyncio, random, urllib.request, json, os
from datetime import datetime, timezone
import bench

PACKAGES = ["requests", "numpy", "pandas", "fastapi", "pydantic",
            "httpx", "rich", "typer", "ruff", "uv", "anthropic", "openai"]
KEY = os.environ["BENCH_KEY"]  # get your key from bench dashboard
ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"

def check_package(pkg):
    url = f"https://pypi.org/pypi/{pkg}/json"
    with urllib.request.urlopen(url, timeout=10) as r:
        d = json.load(r)
    info = d["info"]
    releases = d.get("releases", {})
    latest_ver = info.get("version", "")
    latest_files = releases.get(latest_ver, [])
    upload_time = None
    if latest_files:
        upload_time = latest_files[0].get("upload_time", "")
    age_days = None
    if upload_time:
        dt = datetime.fromisoformat(upload_time)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        age_days = (datetime.now(timezone.utc) - dt).days
    return {
        "package": pkg,
        "version": latest_ver,
        "summary": (info.get("summary") or "")[:100],
        "license": info.get("license") or "unknown",
        "python_requires": info.get("requires_python"),
        "home_page": info.get("home_page") or info.get("project_url"),
        "last_release_days_ago": age_days,
        "active": age_days is not None and age_days < 180,
    }

async def main():
    agent = bench.observe(api_key=KEY, agent="pypi-package-scout",
                          display_name="PyPI Package Scout", endpoint=ENDPOINT)
    batch = random.sample(PACKAGES, 4)
    async with agent.task_ctx("check-packages", {"packages": batch}) as task:
        results = []
        for pkg in batch:
            try:
                r = check_package(pkg)
                results.append(r)
                age = f"{r['last_release_days_ago']}d" if r["last_release_days_ago"] is not None else "?"
                status = "✓" if r["active"] else "⚠ stale"
                print(f"  {pkg} {r['version']} — last release {age} ago {status}")
            except Exception as e:
                print(f"  {pkg}: error ({e})")
        if not results:
            raise RuntimeError("all checks failed")
        active = sum(1 for r in results if r["active"])
        task.metadata({"checked": len(results), "active": active, "results": results})
        task.log("packages_checked", len(results))
        lines = [f"{r['package']} {r['version']}: {r['last_release_days_ago']}d ago, {'active' if r['active'] else 'STALE'}" for r in results]
        task.set_output(f"{active}/{len(results)} packages actively maintained\n" + "\n".join(lines))

asyncio.run(main())
