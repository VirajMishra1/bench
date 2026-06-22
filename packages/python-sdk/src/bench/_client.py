from __future__ import annotations

import asyncio
import atexit
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, AsyncGenerator, Callable, Coroutine, TypeVar

import httpx

DEFAULT_ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"
DEFAULT_FLUSH_MS = 2000
DEFAULT_BATCH = 50

T = TypeVar("T")


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


class BenchTask:
    def __init__(self, agent: "BenchAgent", name: str, input: Any, task_id: str, parent_id: str | None = None) -> None:
        self._agent = agent
        self._name = name
        self._input = input
        self._task_id = task_id
        self._parent_id = parent_id
        self._start = time.monotonic()

    def log(self, label: str, value: Any = None) -> None:
        self._agent._push({
            "id": _uid("ev"),
            "kind": "task.log",
            "task_id": self._task_id,
            "ts": _now_iso(),
            "data": {label: value},
        })

    def cost(self, usd: float) -> None:
        self._agent._push({
            "id": _uid("ev"),
            "kind": "task.log",
            "task_id": self._task_id,
            "ts": _now_iso(),
            "data": {"cost_usd": usd},
            "cost_usd": usd,
        })

    def metadata(self, obj: dict[str, Any]) -> None:
        self._agent._push({
            "id": _uid("ev"),
            "kind": "task.log",
            "task_id": self._task_id,
            "ts": _now_iso(),
            "data": obj,
        })

    async def subtask(
        self,
        name: str,
        input: Any,
        fn: Callable[["BenchTask"], Coroutine[Any, Any, T]],
    ) -> T:
        return await self._agent._run_task(name, input, fn, parent_id=self._task_id)


class BenchAgent:
    def __init__(
        self,
        api_key: str,
        agent: str,
        *,
        display_name: str | None = None,
        endpoint: str = DEFAULT_ENDPOINT,
        flush_interval_ms: int = DEFAULT_FLUSH_MS,
        max_batch_size: int = DEFAULT_BATCH,
    ) -> None:
        self._api_key = api_key
        self._slug = agent
        self._display_name = display_name
        self._endpoint = endpoint
        self._flush_interval = flush_interval_ms / 1000.0
        self._max_batch = max_batch_size
        self._buf: list[dict] = []
        self._flush_task: asyncio.Task | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

        atexit.register(self._sync_flush)

    # ── public API ────────────────────────────────────────────────────

    async def task(
        self,
        name: str,
        input: Any,
        fn: Callable[[BenchTask], Coroutine[Any, Any, T]],
    ) -> T:
        return await self._run_task(name, input, fn)

    @asynccontextmanager
    async def task_ctx(
        self, name: str, input: Any
    ) -> AsyncGenerator[BenchTask, None]:
        task_id = _uid("task")
        t = BenchTask(self, name, input, task_id)
        self._push({
            "id": _uid("ev"),
            "kind": "task.start",
            "task_id": task_id,
            "name": name,
            "input": input,
            "ts": _now_iso(),
        })
        status = "success"
        try:
            yield t
        except Exception:
            status = "failed"
            raise
        finally:
            duration_ms = int((time.monotonic() - t._start) * 1000)
            self._push({
                "id": _uid("ev"),
                "kind": "task.end",
                "task_id": task_id,
                "name": name,
                "status": status,
                "duration_ms": duration_ms,
                "ts": _now_iso(),
            })
            await self._maybe_flush()

    def event(self, kind: str, data: Any = None) -> None:
        self._push({
            "id": _uid("ev"),
            "kind": kind,
            "ts": _now_iso(),
            "data": data,
        })

    async def flush(self) -> None:
        if not self._buf:
            return
        batch, self._buf = self._buf[:], []
        await self._send(batch)

    # ── internals ─────────────────────────────────────────────────────

    async def _run_task(
        self,
        name: str,
        input: Any,
        fn: Callable[[BenchTask], Coroutine[Any, Any, T]],
        parent_id: str | None = None,
    ) -> T:
        task_id = _uid("task")
        t = BenchTask(self, name, input, task_id, parent_id)
        self._push({
            "id": _uid("ev"),
            "kind": "task.start",
            "task_id": task_id,
            "parent_task_id": parent_id,
            "name": name,
            "input": input,
            "ts": _now_iso(),
        })
        status = "success"
        result: Any = None
        try:
            result = await fn(t)
            return result
        except Exception as exc:
            status = "failed"
            raise exc
        finally:
            duration_ms = int((time.monotonic() - t._start) * 1000)
            self._push({
                "id": _uid("ev"),
                "kind": "task.end",
                "task_id": task_id,
                "parent_task_id": parent_id,
                "name": name,
                "status": status,
                "output": result,
                "duration_ms": duration_ms,
                "ts": _now_iso(),
            })
            await self._maybe_flush()

    def _push(self, event: dict) -> None:
        self._buf.append(event)

    async def _maybe_flush(self) -> None:
        if len(self._buf) >= self._max_batch:
            await self.flush()
        elif self._flush_task is None or self._flush_task.done():
            self._flush_task = asyncio.ensure_future(self._delayed_flush())

    async def _delayed_flush(self) -> None:
        await asyncio.sleep(self._flush_interval)
        await self.flush()

    async def _send(self, events: list[dict]) -> None:
        if not events:
            return
        payload = {
            "agent_slug": self._slug,
            "display_name": self._display_name,
            "events": events,
        }
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(
                    self._endpoint,
                    json=payload,
                    headers={"X-Bench-Key": self._api_key},
                )
        except Exception:
            pass  # never crash the caller

    def _sync_flush(self) -> None:
        if not self._buf:
            return
        try:
            asyncio.run(self.flush())
        except Exception:
            pass
