#!/usr/bin/env python3
"""arXiv AI Digest — fetches latest AI/ML papers from arXiv."""
import asyncio, random, urllib.request, xml.etree.ElementTree as ET, os
import bench

CATEGORIES = ["cs.AI", "cs.LG", "cs.CL", "cs.CV", "cs.SE"]
KEY = os.environ["BENCH_KEY"]  # get your key from bench dashboard
ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"

def fetch_papers(category, n=8):
    url = (f"http://export.arxiv.org/api/query?search_query=cat:{category}"
           f"&start=0&max_results={n}&sortBy=submittedDate&sortOrder=descending")
    with urllib.request.urlopen(url, timeout=15) as r:
        root = ET.fromstring(r.read())
    ns = {"a": "http://www.w3.org/2005/Atom"}
    out = []
    for e in root.findall("a:entry", ns):
        title = (e.find("a:title", ns).text or "").strip().replace("\n", " ")
        abstract = (e.find("a:summary", ns).text or "").strip().replace("\n", " ")[:300]
        authors = [a.find("a:name", ns).text for a in e.findall("a:author", ns)]
        arxiv_id = (e.find("a:id", ns).text or "").split("/abs/")[-1]
        out.append({"id": arxiv_id, "title": title, "authors": authors[:3], "abstract": abstract})
    return out

async def main():
    agent = bench.observe(api_key=KEY, agent="arxiv-ai-digest",
                          display_name="arXiv AI Digest", endpoint=ENDPOINT)
    category = random.choice(CATEGORIES)
    async with agent.task_ctx("fetch-papers", {"category": category, "n": 8}) as task:
        papers = fetch_papers(category)
        if not papers:
            raise RuntimeError("no papers returned")
        complete = sum(1 for p in papers if p["title"] and p["abstract"] and p["authors"])
        task.metadata({"category": category, "count": len(papers),
                       "completeness": round(complete / len(papers), 2),
                       "papers": papers})
        task.log("papers_found", len(papers))
        lines = [f"[{category}] {len(papers)} papers fetched"] + [f"• {p['title'][:80]}" for p in papers[:5]]
        task.set_output("\n".join(lines))
        print("\n".join(lines))

asyncio.run(main())
