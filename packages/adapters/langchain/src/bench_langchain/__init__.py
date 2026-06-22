"""Bench LangChain adapter — auto-instrument every chain and agent run."""

from __future__ import annotations

import time
import uuid
from typing import Any, Union
from uuid import UUID

from bench._client import BenchAgent, _now_iso, _uid

try:
    from langchain_core.callbacks.base import BaseCallbackHandler
    from langchain_core.outputs import LLMResult
except ImportError as exc:
    raise ImportError(
        "langchain-core is required: pip install bench-langchain[langchain]"
    ) from exc


class BenchCallbackHandler(BaseCallbackHandler):
    """LangChain callback that records every chain/LLM call as a Bench task.

    Usage::

        from bench import observe
        from bench_langchain import BenchCallbackHandler

        agent = observe(api_key="bk_xxx", agent="my-langchain-agent")
        handler = BenchCallbackHandler(agent)

        # Pass to any chain, agent, or LLM
        chain.invoke({"input": "..."}, config={"callbacks": [handler]})
    """

    def __init__(self, bench: BenchAgent) -> None:
        super().__init__()
        self._bench = bench
        self._runs: dict[str, dict] = {}  # run_id -> {name, start, task_id, tokens, cost}

    # ── Chain events ──────────────────────────────────────────────────

    def on_chain_start(
        self,
        serialized: dict[str, Any],
        inputs: dict[str, Any],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        **kwargs: Any,
    ) -> None:
        name = serialized.get("name") or serialized.get("id", ["chain"])[-1]
        task_id = _uid("task")
        self._runs[str(run_id)] = {
            "name": name,
            "start": time.monotonic(),
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "tokens": 0,
            "cost": 0.0,
        }
        self._bench._push({
            "id": _uid("ev"),
            "kind": "task.start",
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "name": name,
            "input": inputs,
            "ts": _now_iso(),
        })

    def on_chain_end(
        self,
        outputs: dict[str, Any],
        *,
        run_id: UUID,
        **kwargs: Any,
    ) -> None:
        self._end_run(str(run_id), status="success", output=outputs)

    def on_chain_error(
        self,
        error: Union[Exception, KeyboardInterrupt],
        *,
        run_id: UUID,
        **kwargs: Any,
    ) -> None:
        self._end_run(str(run_id), status="failed", output=str(error))

    # ── LLM events ───────────────────────────────────────────────────

    def on_llm_start(
        self,
        serialized: dict[str, Any],
        prompts: list[str],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        **kwargs: Any,
    ) -> None:
        name = f"llm:{serialized.get('name', 'unknown')}"
        task_id = _uid("task")
        self._runs[str(run_id)] = {
            "name": name,
            "start": time.monotonic(),
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "tokens": 0,
            "cost": 0.0,
        }
        self._bench._push({
            "id": _uid("ev"),
            "kind": "task.start",
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "name": name,
            "input": prompts[0][:500] if prompts else None,
            "ts": _now_iso(),
        })

    def on_llm_end(
        self,
        response: LLMResult,
        *,
        run_id: UUID,
        **kwargs: Any,
    ) -> None:
        run = self._runs.get(str(run_id))
        if run and response.llm_output:
            usage = response.llm_output.get("token_usage", {})
            total = usage.get("total_tokens", 0)
            run["tokens"] = total
        output = None
        if response.generations:
            gen = response.generations[0]
            if gen:
                output = getattr(gen[0], "text", None)
        self._end_run(str(run_id), status="success", output=output)

    def on_llm_error(
        self,
        error: Union[Exception, KeyboardInterrupt],
        *,
        run_id: UUID,
        **kwargs: Any,
    ) -> None:
        self._end_run(str(run_id), status="failed", output=str(error))

    # ── Tool events ───────────────────────────────────────────────────

    def on_tool_start(
        self,
        serialized: dict[str, Any],
        input_str: str,
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        **kwargs: Any,
    ) -> None:
        name = f"tool:{serialized.get('name', 'unknown')}"
        task_id = _uid("task")
        self._runs[str(run_id)] = {
            "name": name,
            "start": time.monotonic(),
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "tokens": 0,
            "cost": 0.0,
        }
        self._bench._push({
            "id": _uid("ev"),
            "kind": "task.start",
            "task_id": task_id,
            "parent_task_id": str(parent_run_id) if parent_run_id else None,
            "name": name,
            "input": input_str[:500],
            "ts": _now_iso(),
        })

    def on_tool_end(self, output: str, *, run_id: UUID, **kwargs: Any) -> None:
        self._end_run(str(run_id), status="success", output=output[:500])

    def on_tool_error(
        self,
        error: Union[Exception, KeyboardInterrupt],
        *,
        run_id: UUID,
        **kwargs: Any,
    ) -> None:
        self._end_run(str(run_id), status="failed", output=str(error))

    # ── helpers ───────────────────────────────────────────────────────

    def _end_run(self, run_id: str, status: str, output: Any = None) -> None:
        run = self._runs.pop(run_id, None)
        if not run:
            return
        duration_ms = int((time.monotonic() - run["start"]) * 1000)
        self._bench._push({
            "id": _uid("ev"),
            "kind": "task.end",
            "task_id": run["task_id"],
            "parent_task_id": run["parent_task_id"],
            "name": run["name"],
            "status": status,
            "output": output,
            "duration_ms": duration_ms,
            "cost_usd": run["cost"] or None,
            "ts": _now_iso(),
        })


__all__ = ["BenchCallbackHandler"]
