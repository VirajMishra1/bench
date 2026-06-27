"""
Python Research Agent — instrumented with Bench.

Uses REAL public APIs (no keys needed):
- GitHub API: search repos
- Open-Meteo: live weather
- Hacker News: top stories

Run:
  pip install bench-observe
  BENCH_KEY=bk_xxx python3 examples/python-research-agent/main.py
"""
from __future__ import annotations

import asyncio
import json
import os
import urllib.parse
import urllib.request

from bench import observe

agent = observe(
    api_key=os.environ["BENCH_KEY"],
    agent="python-research-agent",
    display_name="Python Research Agent",
    model="gpt-4o-mini",
    framework="custom",
    architecture="tool-use",
    tools=["github-search", "weather-api", "hackernews"],
)


def _get_json(url: str, headers: dict | None = None) -> dict:
    req = urllib.request.Request(url, headers=headers or {})
    req.add_header("User-Agent", "bench-python-agent")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read())


async def search_github(query: str) -> list[dict]:
    async def _run(t):
        loop = asyncio.get_event_loop()
        data = await loop.run_in_executor(
            None,
            lambda: _get_json(f"https://api.github.com/search/repositories?q={urllib.parse.quote(query)}&sort=stars&per_page=5"),
        )
        repos = [
            {"name": r["full_name"], "stars": r["stargazers_count"], "language": r["language"]}
            for r in data["items"]
        ]
        t.log("results_count", len(repos))
        t.log("total_available", data["total_count"])
        t.metadata({"query": query, "top_repo": repos[0]["name"] if repos else None})
        return repos

    return await agent.task("github-search", {"query": query}, _run)


async def get_weather(city: str, lat: float, lon: float) -> dict:
    async def _run(t):
        loop = asyncio.get_event_loop()
        url = f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,wind_speed_10m,relative_humidity_2m&timezone=auto"
        data = await loop.run_in_executor(None, lambda: _get_json(url))
        current = data["current"]

        t.log("temperature_c", current["temperature_2m"])
        t.log("wind_speed_kmh", current["wind_speed_10m"])
        t.metadata({"city": city})
        return {
            "city": city,
            "temperature_c": current["temperature_2m"],
            "humidity_pct": current["relative_humidity_2m"],
            "wind_speed_kmh": current["wind_speed_10m"],
        }

    return await agent.task("weather-lookup", {"city": city, "lat": lat, "lon": lon}, _run)


async def fetch_hackernews_top() -> list[dict]:
    async def _run(t):
        loop = asyncio.get_event_loop()
        ids = await loop.run_in_executor(
            None,
            lambda: _get_json("https://hacker-news.firebaseio.com/v0/topstories.json"),
        )
        stories = []
        for sid in ids[:5]:
            s = await loop.run_in_executor(
                None,
                lambda i=sid: _get_json(f"https://hacker-news.firebaseio.com/v0/item/{i}.json"),
            )
            stories.append(s)

        results = [
            {"title": s["title"], "score": s["score"], "by": s["by"], "url": (s.get("url") or "")[:80]}
            for s in stories
        ]
        t.log("stories_fetched", len(results))
        t.metadata({"top_score": results[0]["score"], "top_author": results[0]["by"]})
        return results

    return await agent.task("hackernews-top", {"source": "hackernews", "count": 5}, _run)


async def failing_task() -> None:
    async def _run(t):
        loop = asyncio.get_event_loop()
        await loop.run_in_executor(
            None,
            lambda: _get_json("https://api.github.com/repos/definitely-not-real/no-such-repo-12345"),
        )

    return await agent.task("fetch-nonexistent", {"repo": "definitely-not-real/no-such-repo-12345"}, _run)


async def main():
    print("Python Research Agent — all API calls are REAL\n")

    repos = await search_github("AI agent framework")
    print(f"  github-search: found {len(repos)} repos, top: {repos[0]['name']}")

    weather = await get_weather("San Francisco", 37.7749, -122.4194)
    print(f"  weather: {weather['city']} {weather['temperature_c']}C, humidity {weather['humidity_pct']}%")

    hn = await fetch_hackernews_top()
    print(f"  hackernews: top story \"{hn[0]['title']}\" ({hn[0]['score']} pts)")

    try:
        await failing_task()
    except Exception:
        print("  fetch-nonexistent: failed (expected — repo doesn't exist)")

    await agent.flush()
    print("\nDone. All data is real. Check your dashboard.")


if __name__ == "__main__":
    asyncio.run(main())
