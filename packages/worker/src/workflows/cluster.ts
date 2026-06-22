import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env, TaskRow } from "../types";
import { uid } from "../lib";

export interface ClusterParams {
  agent_id: string;
}

const MIN_FAILURES = 6;
const K = 3;

const SYSTEM_PROMPT = `You are an expert at finding patterns in AI agent failures.
Given several failed task examples (their inputs and outputs), describe what they share
in a single short paragraph. Be specific and actionable, not generic.

Format your response as plain text — no JSON, no markdown fence. One paragraph, 1-3 sentences.
Don't say "the failures share..." — just describe the pattern directly.`;

/**
 * ClusterWorkflow — find shared patterns in an agent's failures.
 *
 * Steps:
 *  1. Load recent failed tasks (last 200)
 *  2. Embed input+output of each failure with bge-base-en-v1.5
 *  3. k-means (k=3) cluster
 *  4. For each cluster (with >= 2 members): ask LLM to describe the pattern
 *  5. Wipe old clusters for this agent, insert new ones
 *
 * Triggered by /api/agents/:slug/insights when agent has fresh failures,
 * or manually by the owner.
 */
export class ClusterWorkflow extends WorkflowEntrypoint<Env, ClusterParams> {
  async run(event: WorkflowEvent<ClusterParams>, step: WorkflowStep) {
    const { agent_id } = event.payload;

    // ── 1. Load failures ────────────────────────────────────────────
    const failures = await step.do("load-failures", async () => {
      const rows = await this.env.DB
        .prepare(
          `SELECT id, name, input, output FROM tasks
           WHERE agent_id = ? AND status = 'failed'
           ORDER BY started_at DESC LIMIT 200`,
        )
        .bind(agent_id)
        .all<Pick<TaskRow, "id" | "name" | "input" | "output">>();
      return rows.results;
    });

    if (failures.length < MIN_FAILURES) {
      return { skipped: true, reason: `need >= ${MIN_FAILURES} failures, got ${failures.length}` };
    }

    // ── 2. Embed ────────────────────────────────────────────────────
    const embeddings = await step.do(
      "embed-failures",
      { retries: { limit: 3, delay: "3 seconds", backoff: "exponential" } },
      async () => {
        const texts = failures.map((f) => formatForEmbed(f));
        const result = (await this.env.AI.run(
          "@cf/baai/bge-base-en-v1.5" as any,
          { text: texts },
        )) as unknown as { data: number[][] };
        return result.data;
      },
    );

    // ── 3. Cluster ──────────────────────────────────────────────────
    const assignments = await step.do("cluster", async () => {
      return kmeans(embeddings, K, 20);
    });

    // Bucket task IDs by cluster
    const buckets: Map<number, string[]> = new Map();
    failures.forEach((f, i) => {
      const c = assignments[i];
      if (!buckets.has(c)) buckets.set(c, []);
      buckets.get(c)!.push(f.id);
    });

    // ── 4. Describe each non-trivial cluster with the LLM ────────────
    const describedClusters: { description: string; count: number; example_task_ids: string[] }[] = [];

    for (const [clusterIdx, taskIds] of buckets.entries()) {
      if (taskIds.length < 2) continue;
      const examples = taskIds.slice(0, 3).map((id) => failures.find((f) => f.id === id)!);

      const description = await step.do(
        `describe-cluster-${clusterIdx}`,
        { retries: { limit: 3, delay: "3 seconds", backoff: "exponential" } },
        async () => {
          const userMsg = `Failures in this cluster (${taskIds.length} total). Three examples:\n\n${examples.map((e, i) =>
            `[example ${i + 1}] task=${e.name}\ninput: ${clip(e.input ?? "(none)", 600)}\noutput: ${clip(e.output ?? "(none)", 600)}`,
          ).join("\n\n")}`;

          const result: any = await this.env.AI.run(
            this.env.JUDGE_MODEL as any,
            {
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: userMsg },
              ],
            },
          );
          const raw =
            typeof result === "string" ? result :
            typeof result?.response === "string" ? result.response :
            typeof result?.choices?.[0]?.message?.content === "string" ? result.choices[0].message.content :
            JSON.stringify(result);
          return raw.trim().slice(0, 600);
        },
      );

      describedClusters.push({ description, count: taskIds.length, example_task_ids: taskIds.slice(0, 5) });
    }

    // ── 5. Persist (wipe + insert) ──────────────────────────────────
    await step.do("persist-clusters", async () => {
      await this.env.DB
        .prepare("DELETE FROM failure_clusters WHERE agent_id = ?")
        .bind(agent_id)
        .run();

      if (!describedClusters.length) return;

      const stmts = describedClusters.map((c) =>
        this.env.DB.prepare(
          `INSERT INTO failure_clusters (id, agent_id, description, failure_count, example_task_ids)
           VALUES (?, ?, ?, ?, ?)`,
        ).bind(uid("clu"), agent_id, c.description, c.count, JSON.stringify(c.example_task_ids)),
      );
      await this.env.DB.batch(stmts);
    });

    return { agent_id, clusters_found: describedClusters.length };
  }
}

// ─── helpers ────────────────────────────────────────────────────────

function formatForEmbed(f: { name: string; input: string | null; output: string | null }): string {
  return [
    `task: ${f.name}`,
    `input: ${clip(f.input ?? "", 800)}`,
    `output: ${clip(f.output ?? "", 800)}`,
  ].join("\n");
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "…";
}

/** Tiny k-means impl. Cosine similarity (vectors are L2-normalized by bge-base). */
function kmeans(vectors: number[][], k: number, maxIters: number): number[] {
  const n = vectors.length;
  const dim = vectors[0].length;
  if (n <= k) return vectors.map((_, i) => i);

  // Init centroids: first k vectors
  let centroids: number[][] = vectors.slice(0, k).map((v) => v.slice());
  let assignments = new Array(n).fill(0);

  for (let iter = 0; iter < maxIters; iter++) {
    let changed = false;

    // Assign
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < k; c++) {
        const s = dot(vectors[i], centroids[c]);
        if (s > bestSim) { bestSim = s; best = c; }
      }
      if (assignments[i] !== best) { changed = true; assignments[i] = best; }
    }

    if (!changed) break;

    // Update centroids
    const sums: number[][] = Array.from({ length: k }, () => new Array(dim).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < n; i++) {
      const c = assignments[i];
      counts[c]++;
      for (let d = 0; d < dim; d++) sums[c][d] += vectors[i][d];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      const norm = Math.sqrt(sums[c].reduce((a, b) => a + b * b, 0)) || 1;
      for (let d = 0; d < dim; d++) sums[c][d] /= norm;
      centroids[c] = sums[c];
    }
  }

  return assignments;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
