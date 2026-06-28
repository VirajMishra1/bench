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


if __name__ == "__main__":
    unittest.main()
