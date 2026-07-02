from __future__ import annotations

import unittest

from bench import BenchAgent


class CostProvenanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_cost_breakdown_and_nested_cost_are_preserved(self):
        agent = BenchAgent(
            api_key="bk_test",
            agent="cost-agent",
            flush_interval_ms=60_000,
        )

        async def child(task):
            task.cost(
                0.02,
                {
                    "source": "estimated",
                    "provider": "anthropic",
                    "model": "claude-sonnet-4-6",
                    "pricing_version": "test-pricing-v1",
                    "input_tokens": 1_000,
                },
            )
            return "child"

        async def parent(task):
            await task.subtask("child", {}, child)
            task.cost(0.01)
            return "parent"

        await agent.task("parent", {}, parent)
        task_ends = [
            event for event in agent._buf if event["kind"] == "task.end"
        ]
        parent_end = next(
            event for event in task_ends if event["name"] == "parent"
        )

        self.assertAlmostEqual(parent_end["cost_usd"], 0.03)
        self.assertEqual(len(parent_end["cost_breakdown"]), 2)
        self.assertEqual(
            parent_end["cost_breakdown"][0]["source"], "estimated"
        )
        self.assertEqual(parent_end["cost_breakdown"][1]["source"], "manual")

        if agent._flush_task is not None:
            agent._flush_task.cancel()
        agent._buf = []

    async def test_cost_breakdown_is_omitted_not_null_when_cost_never_called(self):
        # Regression: the server rejects a *present* empty cost_breakdown
        # list with 400 "cost_breakdown is invalid or does not match
        # cost_usd" (any array must have >= 1 item). Sending `null` also
        # fails since the server checks `!== undefined`, not truthiness.
        # The key must be absent entirely for agents that never call
        # .cost() — which is the common case for non-LLM-cost-tracking
        # agents and was silently dropping 100% of their ingest batches.
        agent = BenchAgent(
            api_key="bk_test",
            agent="no-cost-agent",
            flush_interval_ms=60_000,
        )

        async def plain(task):
            task.log("did work", True)
            return "ok"

        await agent.task("plain", {}, plain)
        task_end = next(
            event for event in agent._buf if event["kind"] == "task.end"
        )

        self.assertNotIn("cost_breakdown", task_end)
        self.assertEqual(task_end["cost_usd"], 0.0)

        if agent._flush_task is not None:
            agent._flush_task.cancel()
        agent._buf = []


if __name__ == "__main__":
    unittest.main()
