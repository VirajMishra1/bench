#!/usr/bin/env python3
"""Hacker News Signal — categorises front page into signal vs noise, highlights Show HN / Ask HN."""
import asyncio, urllib.request, json, os
import bench

KEY = os.environ["BENCH_KEY"]  # get your key from bench dashboard
ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"
HN_TOP = "https://hacker-news.firebaseio.com/v0/topstories.json"
HN_ITEM = "https://hacker-news.firebaseio.com/v0/item/{}.json"

def fetch(url):
    with urllib.request.urlopen(url, timeout=8) as r:
        return json.load(r)

def categorize(title):
    t = title.lower()
    if t.startswith("show hn"): return "show_hn"
    if t.startswith("ask hn"): return "ask_hn"
    if t.startswith("tell hn"): return "tell_hn"
    if any(w in t for w in ["launch", "introducing", "we built", "i built", "open source"]): return "launch"
    return "link"

async def main():
    agent = bench.observe(api_key=KEY, agent="hacker-news-signal",
                          display_name="HN Signal", endpoint=ENDPOINT)
    async with agent.task_ctx("analyse-front-page", {"source": "HN top 30"}) as task:
        ids = fetch(HN_TOP)[:30]
        stories = []
        for sid in ids:
            try:
                item = fetch(HN_ITEM.format(sid))
                stories.append({
                    "id": sid,
                    "title": item.get("title", ""),
                    "score": item.get("score", 0),
                    "comments": item.get("descendants", 0),
                    "type": categorize(item.get("title", "")),
                    "domain": item.get("url", "").split("/")[2] if item.get("url") else "hn",
                })
            except Exception:
                pass
        if not stories:
            raise RuntimeError("no stories fetched")
        by_type = {}
        for s in stories:
            by_type.setdefault(s["type"], []).append(s)
        top = sorted(stories, key=lambda x: x["score"] + x["comments"] * 2, reverse=True)[:5]
        task.metadata({"total": len(stories), "by_type": {k: len(v) for k,v in by_type.items()}, "top": top})
        task.log("stories_analysed", len(stories))
        breakdown = ", ".join(f"{k}:{len(v)}" for k,v in by_type.items())
        top_lines = [f"[{s['score']}↑ {s['comments']}💬] {s['title'][:70]}" for s in top[:5]]
        output = f"HN front page: {len(stories)} stories — {breakdown}\nTop stories:\n" + "\n".join(top_lines)
        task.set_output(output)
        print(output)

asyncio.run(main())
