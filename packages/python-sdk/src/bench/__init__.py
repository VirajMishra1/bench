"""Bench SDK — observe your AI agents with one line of code."""
from __future__ import annotations

from bench._client import BenchAgent, BenchTask

__version__ = "0.1.1"
__all__ = ["observe", "BenchAgent", "BenchTask"]


def observe(
    api_key: str,
    agent: str,
    *,
    display_name: str | None = None,
    model: str | None = None,
    framework: str | None = None,
    architecture: str | None = None,
    tools: list[str] | None = None,
    endpoint: str = "https://bench.virajmishratakehome.workers.dev/ingest",
    flush_interval_ms: int = 2000,
    max_batch_size: int = 50,
) -> BenchAgent:
    """Create a Bench agent observer.

    Args:
        api_key: Your Bench API key (bk_xxx from dashboard).
        agent: Agent slug, e.g. "my-search-agent".
        display_name: Human-readable name shown on the profile.
        endpoint: Override ingest URL (for self-hosted Bench).
        flush_interval_ms: How often to auto-flush buffered events (ms).
        max_batch_size: Flush when buffer exceeds this size.

    Returns:
        BenchAgent ready to wrap tasks and record events.

    Example::

        import asyncio
        from bench import observe

        agent = observe(api_key="bk_xxx", agent="my-agent")

        async def main():
            result = await agent.task("search", {"query": "python"}, search_fn)

        asyncio.run(main())
    """
    return BenchAgent(
        api_key=api_key,
        agent=agent,
        display_name=display_name,
        model=model,
        framework=framework,
        architecture=architecture,
        tools=tools,
        endpoint=endpoint,
        flush_interval_ms=flush_interval_ms,
        max_batch_size=max_batch_size,
    )
