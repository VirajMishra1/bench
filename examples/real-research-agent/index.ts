/**
 * Real Research Agent — instrumented with Bench.
 *
 * Uses REAL public APIs (no keys needed):
 * - GitHub API: search repos, fetch READMEs
 * - Open-Meteo: live weather data
 * - Hacker News: top stories
 *
 * Every task hits a real endpoint. Latency is real.
 * No faking.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/real-research-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "research-agent",
  displayName: "Research Agent",
});

async function searchGitHubRepos(query: string) {
  return agent.task("github-search", { query }, async (t) => {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=5`;
    const res = await fetch(url, {
      headers: { "User-Agent": "bench-research-agent", Accept: "application/vnd.github.v3+json" },
    });

    if (!res.ok) throw new Error(`GitHub API ${res.status}: ${res.statusText}`);

    const data = await res.json() as any;
    const repos = data.items.map((r: any) => ({
      name: r.full_name,
      stars: r.stargazers_count,
      description: r.description?.slice(0, 100),
      language: r.language,
      url: r.html_url,
    }));

    t.log("results_count", repos.length);
    t.log("total_available", data.total_count);
    t.metadata({ query, top_repo: repos[0]?.name });
    return repos;
  });
}

async function fetchRepoReadme(owner: string, repo: string) {
  return agent.task("fetch-readme", { owner, repo }, async (t) => {
    const url = `https://api.github.com/repos/${owner}/${repo}/readme`;
    const res = await fetch(url, {
      headers: { "User-Agent": "bench-research-agent", Accept: "application/vnd.github.v3+json" },
    });

    if (!res.ok) throw new Error(`README fetch failed: ${res.status}`);

    const data = await res.json() as any;
    const content = Buffer.from(data.content, "base64").toString("utf-8");
    const wordCount = content.split(/\s+/).length;

    t.log("readme_size_bytes", data.size);
    t.log("word_count", wordCount);
    t.metadata({ repo: `${owner}/${repo}`, encoding: data.encoding });
    return { name: data.name, word_count: wordCount, preview: content.slice(0, 300) };
  });
}

async function getWeather(city: string, lat: number, lon: number) {
  return agent.task("weather-lookup", { city, lat, lon }, async (t) => {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,relative_humidity_2m,weather_code&timezone=auto`;
    const res = await fetch(url);

    if (!res.ok) throw new Error(`Weather API ${res.status}`);

    const data = await res.json() as any;
    const current = data.current;

    t.log("temperature_c", current.temperature_2m);
    t.log("wind_speed_kmh", current.wind_speed_10m);
    t.metadata({ city, timezone: data.timezone });
    return {
      city,
      temperature_c: current.temperature_2m,
      humidity_pct: current.relative_humidity_2m,
      wind_speed_kmh: current.wind_speed_10m,
      weather_code: current.weather_code,
    };
  });
}

async function fetchHackerNewsTop() {
  return agent.task("hackernews-top", {}, async (t) => {
    const idsRes = await fetch("https://hacker-news.firebaseio.com/v0/topstories.json");
    const ids = (await idsRes.json()) as number[];
    const top5 = ids.slice(0, 5);

    const stories = await Promise.all(
      top5.map(async (id) => {
        const res = await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`);
        return res.json() as any;
      }),
    );

    const results = stories.map((s: any) => ({
      title: s.title,
      score: s.score,
      by: s.by,
      url: s.url?.slice(0, 80),
    }));

    t.log("stories_fetched", results.length);
    t.metadata({ top_score: results[0]?.score, top_author: results[0]?.by });
    return results;
  });
}

async function failingTask() {
  return agent.task("fetch-nonexistent", { repo: "definitely-not-real/no-such-repo-12345" }, async (t) => {
    const res = await fetch("https://api.github.com/repos/definitely-not-real/no-such-repo-12345", {
      headers: { "User-Agent": "bench-research-agent" },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}: Not Found`);
    return res.json();
  });
}

async function main() {
  console.log("Research Agent — all API calls are REAL\n");

  const repos = await searchGitHubRepos("AI agent framework");
  console.log(`  github-search: found ${repos.length} repos, top: ${repos[0]?.name}`);

  if (repos[0]) {
    const [owner, repo] = repos[0].name.split("/");
    const readme = await fetchRepoReadme(owner, repo);
    console.log(`  fetch-readme: ${readme.word_count} words from ${repos[0].name}`);
  }

  const weather = await getWeather("San Francisco", 37.7749, -122.4194);
  console.log(`  weather: ${weather.city} ${weather.temperature_c}°C, humidity ${weather.humidity_pct}%`);

  const hn = await fetchHackerNewsTop();
  console.log(`  hackernews: top story "${hn[0]?.title}" (${hn[0]?.score} pts)`);

  try {
    await failingTask();
  } catch {
    console.log("  fetch-nonexistent: failed (expected — repo doesn't exist)");
  }

  await agent.flush();
  console.log("\nDone. All data is real. Check your dashboard.");
}

main().catch(console.error);
