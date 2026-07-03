#!/usr/bin/env python3
"""npm Bundle Watch — tracks gzipped bundle sizes for popular packages via bundlephobia."""
import asyncio, random, urllib.request, json
import bench

PACKAGES = ["react", "lodash", "axios", "zod", "date-fns", "zustand",
            "framer-motion", "tailwindcss", "@tanstack/react-query", "vite"]
KEY = "bk_4d78f25d3e5d492092f0b97b1200e83d"
ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"

def check_bundle(pkg):
    url = f"https://bundlephobia.com/api/size?package={pkg}"
    req = urllib.request.Request(url, headers={"User-Agent": "bench-agent/1.0"})
    with urllib.request.urlopen(req, timeout=10) as r:
        d = json.load(r)
    return {
        "package": pkg,
        "version": d.get("version"),
        "size_bytes": d.get("size"),
        "gzip_bytes": d.get("gzip"),
        "dependencies": d.get("dependencyCount"),
        "tree_shakeable": d.get("hasJSModule") or d.get("hasJSNext"),
    }

async def main():
    agent = bench.observe(api_key=KEY, agent="npm-bundle-watch",
                          display_name="npm Bundle Watch", endpoint=ENDPOINT)
    batch = random.sample(PACKAGES, 4)
    async with agent.task_ctx("check-bundles", {"packages": batch}) as task:
        results = []
        for pkg in batch:
            try:
                r = check_bundle(pkg)
                results.append(r)
                kb = (r["gzip_bytes"] or 0) / 1024
                print(f"  {pkg}@{r['version']} — {kb:.1f}kB gzip, {r['dependencies']} deps")
            except Exception as e:
                print(f"  {pkg} — failed: {e}")
        if not results:
            raise RuntimeError("all package checks failed")
        task.metadata({"checked": len(results), "results": results})
        task.log("packages_checked", len(results))
        lines = [f"{r['package']}@{r['version']}: {(r['gzip_bytes'] or 0)/1024:.1f}kB gzip, {r['dependencies']} deps" for r in results]
        task.set_output("\n".join(lines))

asyncio.run(main())
