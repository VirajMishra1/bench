from __future__ import annotations

import asyncio
import atexit
import json
import math
import sys
import time
import urllib.error
import urllib.request
import uuid
from contextlib import asynccontextmanager
from typing import Any, AsyncGenerator, Callable, Coroutine, TypeVar

DEFAULT_ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest"
DEFAULT_FLUSH_MS = 2000
DEFAULT_BATCH = 50
_SDK_VERSION = "0.1.3"

T = TypeVar("T")


def _uid() -> str:
    return uuid.uuid4().hex[:20]


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + f".{int(time.time() * 1000) % 1000:03d}Z"


class BenchTask:
    def __init__(
        self,
        agent: BenchAgent,
        name: str,
        task_id: str,
        parent_id: str | None = None,
    ) -> None:
        self._agent = agent
        self._name = name
        self._task_id = task_id
        self._parent_id = parent_id
        self._start = time.monotonic()
        self._total_cost: float = 0.0
        self._cost_breakdown: list[dict[str, Any]] = []
        self._metadata: dict[str, Any] | None = None
        self._output: Any = None

    def log(self, label: str, value: Any = None) -> None:
        self._agent._push({
            "id": _uid(),
            "task_id": self._task_id,
            "parent_task_id": self._parent_id,
            "kind": "task.log",
            "ts": _now_iso(),
            "name": self._name,
            "data": {"label": label, "value": value},
        })

    def cost(self, usd: float, details: dict[str, Any] | None = None) -> None:
        if not isinstance(usd, (int, float)) or not math.isfinite(usd) or usd < 0:
            raise ValueError("cost must be a finite non-negative USD amount")
        self._total_cost += usd
        cost_details = details or {"source": "manual"}
        self._cost_breakdown.append({**cost_details, "amount_usd": usd})
        self._agent._push({
            "id": _uid(),
            "task_id": self._task_id,
            "parent_task_id": self._parent_id,
            "kind": "task.log",
            "ts": _now_iso(),
            "name": self._name,
            "data": {
                "label": "cost",
                "cost_usd": usd,
                "cost_details": cost_details,
            },
        })

    def metadata(self, obj: dict[str, Any]) -> None:
        if self._metadata is None:
            self._metadata = {}
        self._metadata.update(obj)

    def set_output(self, value: Any) -> None:
        self._output = value

    async def subtask(
        self,
        name: str,
        input: Any,
        fn: Callable[[BenchTask], Coroutine[Any, Any, T]],
    ) -> T:
        return await self._agent._run_task(
            name,
            input,
            fn,
            parent_id=self._task_id,
            parent_task=self,
        )


class BenchAgent:
    def __init__(
        self,
        api_key: str,
        agent: str,
        *,
        display_name: str | None = None,
        model: str | None = None,
        framework: str | None = None,
        architecture: str | None = None,
        tools: list[str] | None = None,
        endpoint: str = DEFAULT_ENDPOINT,
        flush_interval_ms: int = DEFAULT_FLUSH_MS,
        max_batch_size: int = DEFAULT_BATCH,
    ) -> None:
        self._api_key = api_key
        self._slug = agent
        self._display_name = display_name
        self._model = model
        self._framework = framework
        self._architecture = architecture
        self._tools = tools
        self._endpoint = endpoint
        self._flush_interval = flush_interval_ms / 1000.0
        self._max_batch = max_batch_size
        self._buf: list[dict] = []
        self._flush_task: asyncio.Task | None = None

        atexit.register(self._sync_flush)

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
        task_id = _uid()
        t = BenchTask(self, name, task_id)
        self._push({
            "id": _uid(),
            "kind": "task.start",
            "task_id": task_id,
            "name": name,
            "input": input,
            "ts": _now_iso(),
        })
        status = "success"
        output: Any = None
        try:
            yield t
        except Exception as exc:
            status = "failed"
            output = str(exc)
            raise
        finally:
            duration_ms = int((time.monotonic() - t._start) * 1000)
            if output is None:
                output = t._output
            end_event: dict[str, Any] = {
                "id": _uid(),
                "kind": "task.end",
                "task_id": task_id,
                "name": name,
                "status": status,
                "output": output,
                "duration_ms": duration_ms,
                "cost_usd": t._total_cost,
                "data": t._metadata,
                "ts": _now_iso(),
            }
            # An empty list still serializes as JSON `[]`, which the server
            # rejects as an invalid breakdown — omit the key entirely (not
            # `None`, which becomes `null`, not "absent") unless cost() was
            # actually called.
            if t._cost_breakdown:
                end_event["cost_breakdown"] = t._cost_breakdown
            self._push(end_event)
            await self._maybe_flush()

    def event(self, kind: str, data: Any = None) -> None:
        self._push({
            "id": _uid(),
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
        parent_task: BenchTask | None = None,
    ) -> T:
        task_id = _uid()
        t = BenchTask(self, name, task_id, parent_id)
        self._push({
            "id": _uid(),
            "task_id": task_id,
            "parent_task_id": parent_id,
            "kind": "task.start",
            "ts": _now_iso(),
            "name": name,
            "input": input,
        })
        status = "success"
        result: Any = None
        try:
            result = await fn(t)
            return result
        except Exception as exc:
            status = "failed"
            result = str(exc)
            raise
        finally:
            duration_ms = int((time.monotonic() - t._start) * 1000)
            if parent_task is not None:
                parent_task._total_cost += t._total_cost
                parent_task._cost_breakdown.extend(t._cost_breakdown)
            end_event: dict[str, Any] = {
                "id": _uid(),
                "task_id": task_id,
                "parent_task_id": parent_id,
                "kind": "task.end",
                "ts": _now_iso(),
                "name": name,
                "output": result,
                "status": status,
                "duration_ms": duration_ms,
                "cost_usd": t._total_cost,
                "data": t._metadata,
            }
            if t._cost_breakdown:
                end_event["cost_breakdown"] = t._cost_breakdown
            self._push(end_event)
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
            "model": self._model,
            "framework": self._framework,
            "architecture": self._architecture,
            "tools": self._tools,
            "events": events,
        }
        body = json.dumps(payload, default=str).encode("utf-8")
        req = urllib.request.Request(
            self._endpoint,
            data=body,
            headers={
                "Content-Type": "application/json",
                "X-Bench-Key": self._api_key,
                "User-Agent": f"bench-sdk-python/{_SDK_VERSION}",
            },
            method="POST",
        )
        try:
            loop = asyncio.get_event_loop()
            await loop.run_in_executor(None, lambda: urllib.request.urlopen(req, timeout=10))
        except urllib.error.HTTPError as exc:
            # Errors are still swallowed so instrumentation never crashes the
            # host app, but at least surface them instead of dead silence.
            detail = exc.read().decode("utf-8", "replace")[:500] if exc.fp else ""
            print(f"[bench] ingest rejected ({exc.code}): {detail}", file=sys.stderr)
        except Exception as exc:
            print(f"[bench] failed to send events: {exc}", file=sys.stderr)

    def _sync_flush(self) -> None:
        if not self._buf:
            return
        payload = {
            "agent_slug": self._slug,
            "display_name": self._display_name,
            "model": self._model,
            "framework": self._framework,
            "architecture": self._architecture,
            "tools": self._tools,
            "events": self._buf,
        }
        self._buf = []
        body = json.dumps(payload, default=str).encode("utf-8")
        req = urllib.request.Request(
            self._endpoint,
            data=body,
            headers={
                "Content-Type": "application/json",
                "X-Bench-Key": self._api_key,
                "User-Agent": f"bench-sdk-python/{_SDK_VERSION}",
            },
            method="POST",
        )
        try:
            urllib.request.urlopen(req, timeout=10)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:500] if exc.fp else ""
            print(f"[bench] ingest rejected ({exc.code}): {detail}", file=sys.stderr)
        except Exception as exc:
            print(f"[bench] failed to send events: {exc}", file=sys.stderr)
