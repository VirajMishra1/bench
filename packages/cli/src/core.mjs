import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createServer } from "node:http";
import { execFile } from "node:child_process";

export const DEFAULT_ENDPOINT = "https://bench.virajmishratakehome.workers.dev";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function detectProject(cwd) {
  const pkg = readJson(join(cwd, "package.json"));
  const pyproject = readText(join(cwd, "pyproject.toml"));
  const gitConfig = readText(join(cwd, ".git", "config"));
  const deps = {
    ...(pkg?.dependencies ?? {}),
    ...(pkg?.devDependencies ?? {}),
  };

  let language = "unknown";
  let framework = "custom";
  let adapter = null;

  if (pkg) {
    language = existsSync(join(cwd, "tsconfig.json")) ? "typescript" : "javascript";
    if (deps["@anthropic-ai/sdk"]) {
      framework = "anthropic";
      adapter = "@virajmishra1/bench-anthropic";
    } else if (deps["openai"]) {
      framework = "openai";
      adapter = "@virajmishra1/bench-openai";
    } else if (deps["ai"]) {
      framework = "vercel-ai";
      adapter = "@virajmishra1/bench-vercel-ai";
    } else if (deps["@mastra/core"]) {
      framework = "mastra";
      adapter = "@virajmishra1/bench-mastra";
    }
  } else if (pyproject) {
    language = "python";
    if (/langchain/i.test(pyproject)) {
      framework = "langchain";
      adapter = "bench-langchain";
    }
  }

  const packageManager = existsSync(join(cwd, "pnpm-lock.yaml"))
    ? "pnpm"
    : existsSync(join(cwd, "yarn.lock"))
      ? "yarn"
      : existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))
        ? "bun"
        : "npm";

  const repositoryField = typeof pkg?.repository === "string"
    ? pkg.repository
    : pkg?.repository?.url;
  const gitRemote = gitConfig.match(/\[remote "origin"\][\s\S]*?\n\s*url\s*=\s*([^\n]+)/)?.[1]?.trim();
  const repository = String(repositoryField || gitRemote || "")
    .replace(/^git\+/, "")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "") || null;
  return {
    language,
    framework,
    adapter,
    packageManager,
    packageName: pkg?.name ?? null,
    version: pkg?.version ?? null,
    repository,
  };
}

export function installCommand(project) {
  const spec = installSpec(project);
  return [spec.command, ...spec.args].join(" ");
}

export function installSpec(project) {
  if (project.language === "python") {
    return {
      command: "python",
      args: [
        "-m",
        "pip",
        "install",
        "bench-observe",
        ...(project.adapter ? [project.adapter] : []),
      ],
    };
  }

  const packages = ["@virajmishra1/bench-sdk", project.adapter].filter(Boolean);
  const command = ["pnpm", "yarn", "bun"].includes(project.packageManager)
    ? project.packageManager
    : "npm";
  const action = command === "npm" ? "install" : "add";
  return { command, args: [action, ...packages] };
}

export function instrumentationSnippet(project, agent) {
  if (project.language === "python") {
    return [
      "from bench import observe",
      "",
      `agent = observe(api_key=os.environ[\"BENCH_KEY\"], agent=\"${agent}\")`,
      "result = agent.task(\"my-task\", input_data, run_agent)",
    ].join("\n");
  }

  return [
    'import { observe } from "@virajmishra1/bench-sdk";',
    "",
    `const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "${agent}" });`,
    'const result = await agent.task("my-task", input, async () => runAgent(input));',
  ].join("\n");
}

export function buildManifest({ agent, displayName, project }) {
  return {
    schema_version: "1",
    slug: agent,
    display_name: displayName,
    language: project.language,
    framework: project.framework,
    source: {
      repository: project.repository,
      version: project.version,
    },
    capability: {
      schema_version: "1",
      description: `${displayName} agent`,
      skills: [
        {
          id: "general",
          name: "General task",
          description: "Describe the agent's primary capability before publishing.",
          tags: [],
          input_modes: ["application/json"],
          output_modes: ["application/json"],
          examples: [],
        },
      ],
      interfaces: [],
    },
    invocation: {
      mode: "disabled",
    },
    observability: {
      provider: "bench",
      environment_variable: "BENCH_KEY",
    },
  };
}

export function initProject(cwd, options = {}) {
  const project = detectProject(cwd);
  const agent = slugify(options.agent || project.packageName || basename(cwd)) || "my-agent";
  const displayName = options.displayName || agent
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  const manifestPath = join(cwd, "bench.agent.json");
  const envPath = join(cwd, ".env.example");
  const existingManifest = readJson(manifestPath);

  if (!existingManifest || options.force) {
    writeFileSync(
      manifestPath,
      `${JSON.stringify(buildManifest({ agent, displayName, project }), null, 2)}\n`,
      "utf8",
    );
  }

  const env = readText(envPath);
  if (!/(^|\n)BENCH_KEY=/.test(env)) {
    writeFileSync(envPath, `${env}${env && !env.endsWith("\n") ? "\n" : ""}BENCH_KEY=\n`, "utf8");
  }

  return {
    agent,
    displayName,
    project,
    manifestPath,
    envPath,
    install: installCommand(project),
    snippet: instrumentationSnippet(project, agent),
    manifestCreated: !existingManifest || !!options.force,
  };
}

function openBrowser(url) {
  try {
    if (process.platform === "darwin") execFile("open", [url]);
    else if (process.platform === "win32") execFile("cmd", ["/c", "start", "", url]);
    else execFile("xdg-open", [url]);
  } catch {
    // best effort — the caller already prints the URL as a fallback
  }
}

/**
 * Browser-mediated login ("bench login"): starts a loopback-only HTTP
 * server, opens the worker's /cli-auth approval page, and waits for the
 * worker to redirect the browser back here with a freshly minted scoped
 * ingest key. Mirrors `gh auth login -w` / `vercel login`.
 */
export async function loginCli(cwd, env = process.env, openFn = openBrowser) {
  const manifest = readJson(join(cwd, "bench.agent.json"));
  if (!manifest || !slugify(manifest.slug || "")) {
    throw new Error("bench.agent.json is missing or invalid. Run `bench init` first.");
  }

  const endpoint = String(env.BENCH_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const state = crypto.randomUUID().replace(/-/g, "");

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }

      const returnedState = url.searchParams.get("state");
      const key = url.searchParams.get("key");
      const returnedSlug = url.searchParams.get("slug") || manifest.slug;

      if (returnedState !== state || !key) {
        res.writeHead(400, { "Content-Type": "text/plain" }).end(
          "State mismatch or missing key. Close this tab and run `bench login` again.",
        );
        server.close();
        reject(new Error("CLI login state mismatch."));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" }).end(
        "<html><body style=\"font-family:sans-serif;padding:40px\">" +
        "<h2>Bench CLI connected</h2><p>You can close this tab and return to your terminal.</p>" +
        "</body></html>",
      );
      server.close();

      const envPath = join(cwd, ".env");
      const existing = readText(envPath);
      const line = `BENCH_KEY=${key}`;
      const next = /(^|\n)BENCH_KEY=.*/.test(existing)
        ? existing.replace(/(^|\n)BENCH_KEY=.*/, `$1${line}`)
        : `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${line}\n`;
      writeFileSync(envPath, next, "utf8");

      resolve({ agent: returnedSlug, envPath });
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const authUrl = new URL("/cli-auth", endpoint);
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("port", String(port));
      authUrl.searchParams.set("slug", manifest.slug);
      authUrl.searchParams.set("name", manifest.display_name || manifest.slug);

      console.log(`Opening ${authUrl.toString()}`);
      openFn(authUrl.toString());

      const timer = setTimeout(() => {
        server.close();
        reject(new Error("Timed out waiting for browser approval. Run `bench login` again."));
      }, 5 * 60 * 1000);
      timer.unref?.();
    });
  });
}

export function diagnose(cwd, env = process.env) {
  const manifest = readJson(join(cwd, "bench.agent.json"));
  const issues = [];
  if (!manifest) issues.push("bench.agent.json is missing or invalid; run `bench init`.");
  if (!env.BENCH_KEY) issues.push("BENCH_KEY is not set in this shell.");
  if (manifest && !slugify(manifest.slug || "")) issues.push("Manifest slug is invalid.");
  return { ok: issues.length === 0, manifest, issues };
}

export async function sendTestEvent(cwd, env = process.env, fetchImpl = fetch) {
  const diagnosis = diagnose(cwd, env);
  if (!diagnosis.ok) {
    throw new Error(diagnosis.issues.join(" "));
  }

  const endpoint = String(env.BENCH_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const taskId = crypto.randomUUID();
  const now = new Date().toISOString();
  const response = await fetchImpl(`${endpoint}/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bench-Key": env.BENCH_KEY,
    },
    body: JSON.stringify({
      agent_slug: diagnosis.manifest.slug,
      display_name: diagnosis.manifest.display_name,
      framework: diagnosis.manifest.framework,
      events: [
        {
          id: crypto.randomUUID(),
          task_id: taskId,
          kind: "task.start",
          ts: now,
          name: "bench.setup.verify",
          input: { source: "bench-cli", safe_test: true },
        },
        {
          id: crypto.randomUUID(),
          task_id: taskId,
          kind: "task.end",
          ts: new Date().toISOString(),
          name: "bench.setup.verify",
          status: "success",
          output: { connected: true },
          duration_ms: 1,
          cost_usd: 0,
        },
      ],
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Bench returned ${response.status}: ${detail.slice(0, 300)}`);
  }
  return response.json();
}

export async function publishManifest(cwd, env = process.env, fetchImpl = fetch) {
  const diagnosis = diagnose(cwd, env);
  if (!diagnosis.ok) {
    throw new Error(diagnosis.issues.join(" "));
  }
  const manifest = diagnosis.manifest;
  if (!manifest.capability || !manifest.invocation) {
    throw new Error("Manifest must contain `capability` and `invocation` sections.");
  }

  const endpoint = String(env.BENCH_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const headers = {
    "Content-Type": "application/json",
    "X-Bench-Key": env.BENCH_KEY,
  };
  const capabilityResponse = await fetchImpl(
    `${endpoint}/api/agents/${encodeURIComponent(manifest.slug)}/capability/manifest`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify(manifest.capability),
    },
  );
  if (!capabilityResponse.ok) {
    throw new Error(`Capability publish failed (${capabilityResponse.status}): ${(await capabilityResponse.text()).slice(0, 300)}`);
  }

  const policyResponse = await fetchImpl(
    `${endpoint}/api/agents/${encodeURIComponent(manifest.slug)}/capability/policy`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify(manifest.invocation),
    },
  );
  if (!policyResponse.ok) {
    throw new Error(`Invocation policy publish failed (${policyResponse.status}): ${(await policyResponse.text()).slice(0, 300)}`);
  }

  return {
    capability: await capabilityResponse.json(),
    invocation: await policyResponse.json(),
  };
}

export async function invokeRemoteAgent(
  target,
  options,
  env = process.env,
  fetchImpl = fetch,
) {
  const match = String(target).match(/^@?([A-Za-z0-9_-]{1,64})\/([a-z0-9_-]{1,64})$/);
  if (!match) throw new Error("Target must look like @owner/agent-slug.");
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(options.skill || "")) {
    throw new Error("--skill must be a lowercase skill id.");
  }

  const endpoint = String(env.BENCH_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const idempotencyKey = options.idempotencyKey || crypto.randomUUID();
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
    ...(env.BENCH_KEY ? { "X-Bench-Key": env.BENCH_KEY } : {}),
  };
  const response = await fetchImpl(
    `${endpoint}/api/agents/${encodeURIComponent(match[1])}/${encodeURIComponent(match[2])}/invoke`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ skill: options.skill, input: options.input }),
    },
  );
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: text.slice(0, 300) };
  }
  if (!response.ok && response.status !== 202) {
    throw new Error(`Invocation failed (${response.status}): ${body.error || text.slice(0, 300)}`);
  }
  return { statusCode: response.status, idempotencyKey, body };
}
