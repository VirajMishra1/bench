import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";
import { getUserFromCookies } from "./auth";

/**
 * WebSocket route extracted from index.ts so the owner/anonymous privacy
 * boundary can be exercised directly without booting a Workers runtime.
 */
export async function agentWebSocketHandler(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  const upgradeHeader = c.req.header("upgrade")?.toLowerCase();
  if (upgradeHeader !== "websocket") {
    return c.json({ error: "expected websocket upgrade" }, 426);
  }

  const login = c.req.param("login");
  const slug = c.req.param("slug");
  const cookieUser = await getUserFromCookies(
    c.env,
    c.req.header("cookie") ?? null,
  );

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.json({ error: "user not found" }, 404);

  const agent = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ? AND slug = ?
       AND (is_public = 1 OR user_id = ?)`,
    )
    .bind(user.id, slug, cookieUser?.id ?? "")
    .first<AgentRow>();
  if (!agent) return c.json({ error: "agent not found or not public" }, 404);

  const isOwner = cookieUser?.id === agent.user_id;
  const doId = c.env.AGENT.idFromName(`${user.id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId);
  const upstream = new URL(c.req.raw.url);
  upstream.pathname = "/ws";
  upstream.searchParams.set(
    "hideInputs",
    !isOwner && !!agent.hide_inputs ? "1" : "0",
  );
  upstream.searchParams.set(
    "hideOutputs",
    !isOwner && !!agent.hide_outputs ? "1" : "0",
  );
  upstream.searchParams.set(
    "hideEventData",
    !isOwner && !!agent.hide_event_data ? "1" : "0",
  );
  return stub.fetch(new Request(upstream.toString(), c.req.raw));
}
