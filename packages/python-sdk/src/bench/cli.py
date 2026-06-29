"""Bench CLI for Python projects — `bench init`, `bench doctor`, `bench test`.

Mirrors packages/cli/src/core.mjs (the TypeScript/Node Bench CLI) so a repo
written in either language gets the same `bench.agent.json` manifest shape
and the same three-step setup flow. Only the subset needed for onboarding
(init/doctor/test) is implemented here; `bench publish`/`bench call` remain
TypeScript-CLI-only.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from bench import __version__

DEFAULT_ENDPOINT = "https://bench.virajmishratakehome.workers.dev"


def slugify(value: str) -> str:
    value = value.lower().strip()
    value = re.sub(r"[^a-z0-9]+", "-", value)
    value = value.strip("-")
    return value[:64]


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def detect_project(cwd: Path) -> dict[str, Any]:
    pyproject = _read_text(cwd / "pyproject.toml")
    git_config = _read_text(cwd / ".git" / "config")
    git_head = _read_text(cwd / ".git" / "HEAD").strip()

    name_match = re.search(r'(?m)^\s*name\s*=\s*"([^"]+)"', pyproject)
    version_match = re.search(r'(?m)^\s*version\s*=\s*"([^"]+)"', pyproject)
    license_match = re.search(r'(?m)^\s*license\s*=\s*"([^"]+)"', pyproject)
    repo_match = re.search(r'(?mi)^\s*Repository\s*=\s*"([^"]+)"', pyproject)
    remote_match = re.search(
        r'\[remote "origin"\][\s\S]*?\n\s*url\s*=\s*([^\n]+)', git_config
    )

    framework = "langchain" if re.search(r"langchain-core", pyproject, re.I) else "custom"
    adapter = "bench-langchain" if framework == "langchain" else None

    repository_raw = (repo_match.group(1) if repo_match else None) or (
        remote_match.group(1).strip() if remote_match else None
    )
    repository = None
    if repository_raw:
        repository = (
            repository_raw.removeprefix("git+")
            .replace("git@github.com:", "https://github.com/")
        )
        if repository.endswith(".git"):
            repository = repository[: -len(".git")]

    license_value = license_match.group(1) if license_match else None
    if license_value and re.match(r"^(UNLICENSED|SEE LICENSE IN\b)", license_value, re.I):
        license_value = None

    ref_match = re.match(r"^ref:\s+(.+)$", git_head)
    commit_raw = _read_text(cwd / ".git" / ref_match.group(1)).strip() if ref_match else git_head
    commit = commit_raw if re.fullmatch(r"[a-fA-F0-9]{7,64}", commit_raw) else None

    return {
        "language": "python",
        "framework": framework,
        "adapter": adapter,
        "package_name": name_match.group(1) if name_match else None,
        "version": version_match.group(1) if version_match else None,
        "repository": repository,
        "license": license_value,
        "commit": commit,
    }


def install_command(project: dict[str, Any]) -> str:
    packages = ["bench-observe"]
    if project.get("adapter"):
        packages.append(project["adapter"])
    return "pip install " + " ".join(packages)


def instrumentation_snippet(project: dict[str, Any], agent: str) -> str:
    return "\n".join(
        [
            "import asyncio",
            "import os",
            "",
            "from bench import observe",
            "",
            f'agent = observe(api_key=os.environ["BENCH_KEY"], agent="{agent}")',
            "",
            "",
            "async def run_agent(task):",
            "    return {\"ok\": True}",
            "",
            "",
            "async def main():",
            '    await agent.task("first-run", {"ready": True}, run_agent)',
            "    await agent.flush()",
            "",
            "",
            "asyncio.run(main())",
        ]
    )


def build_manifest(agent: str, display_name: str, project: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema_version": "1",
        "slug": agent,
        "display_name": display_name,
        "language": project["language"],
        "framework": project["framework"],
        "source": {
            "repository": project["repository"],
            "version": project["version"],
        },
        "capability": {
            "schema_version": "1",
            "description": f"{display_name} agent",
            "skills": [
                {
                    "id": "general",
                    "name": "General task",
                    "description": "Describe the agent's primary capability before publishing.",
                    "tags": [],
                    "input_modes": ["application/json"],
                    "output_modes": ["application/json"],
                    "examples": [],
                }
            ],
            "interfaces": [],
        },
        "invocation": {"mode": "disabled"},
        "bench_extension": {
            "schema_version": "1",
            "source_repository": project["repository"],
            "source_visibility": (
                "open_source"
                if project["repository"] and project.get("license")
                else "source_available"
                if project["repository"]
                else "not_declared"
            ),
            "source_commit": project.get("commit"),
            "license": project.get("license"),
            "provider_name": None,
            "benchmark_claims": [],
            "retention_policy": {
                "input_days": None,
                "output_days": None,
                "event_days": None,
                "training_use": "not_declared",
            },
            "invocation_policy": {"mode": "disabled"},
        },
        "observability": {"provider": "bench", "environment_variable": "BENCH_KEY"},
    }


def init_project(
    cwd: Path,
    agent: str | None = None,
    display_name: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    project = detect_project(cwd)
    resolved_agent = slugify(agent or project["package_name"] or cwd.name) or "my-agent"
    resolved_display_name = display_name or " ".join(
        part.capitalize() for part in resolved_agent.split("-")
    )

    manifest_path = cwd / "bench.agent.json"
    env_path = cwd / ".env.example"

    existing_manifest = None
    if manifest_path.exists():
        try:
            existing_manifest = json.loads(_read_text(manifest_path))
        except json.JSONDecodeError:
            existing_manifest = None

    manifest_created = not existing_manifest or force
    if manifest_created:
        manifest = build_manifest(resolved_agent, resolved_display_name, project)
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    env_text = _read_text(env_path)
    if not re.search(r"(^|\n)BENCH_KEY=", env_text):
        suffix = "\n" if env_text and not env_text.endswith("\n") else ""
        env_path.write_text(f"{env_text}{suffix}BENCH_KEY=\n", encoding="utf-8")

    return {
        "agent": resolved_agent,
        "display_name": resolved_display_name,
        "project": project,
        "manifest_path": str(manifest_path),
        "env_path": str(env_path),
        "install": install_command(project),
        "snippet": instrumentation_snippet(project, resolved_agent),
        "manifest_created": manifest_created,
    }


def diagnose(cwd: Path, env: dict[str, str] | None = None) -> dict[str, Any]:
    env = env if env is not None else os.environ
    manifest_path = cwd / "bench.agent.json"
    manifest = None
    if manifest_path.exists():
        try:
            manifest = json.loads(_read_text(manifest_path))
        except json.JSONDecodeError:
            manifest = None

    issues = []
    if not manifest:
        issues.append("bench.agent.json is missing or invalid; run `bench init`.")
    if not env.get("BENCH_KEY"):
        issues.append("BENCH_KEY is not set in this shell.")
    if manifest and not slugify(manifest.get("slug") or ""):
        issues.append("Manifest slug is invalid.")

    return {"ok": not issues, "manifest": manifest, "issues": issues}


def send_test_event(cwd: Path, env: dict[str, str] | None = None) -> dict[str, Any]:
    env = env if env is not None else os.environ
    diagnosis = diagnose(cwd, env)
    if not diagnosis["ok"]:
        raise RuntimeError(" ".join(diagnosis["issues"]))

    manifest = diagnosis["manifest"]
    endpoint = env.get("BENCH_ENDPOINT", DEFAULT_ENDPOINT).rstrip("/")
    task_id = uuid.uuid4().hex
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    body = json.dumps(
        {
            "agent_slug": manifest["slug"],
            "display_name": manifest.get("display_name"),
            "framework": manifest.get("framework"),
            "events": [
                {
                    "id": uuid.uuid4().hex,
                    "task_id": task_id,
                    "kind": "task.start",
                    "ts": now,
                    "name": "bench.setup.verify",
                    "input": {"source": "bench-cli-python", "safe_test": True},
                },
                {
                    "id": uuid.uuid4().hex,
                    "task_id": task_id,
                    "kind": "task.end",
                    "ts": now,
                    "name": "bench.setup.verify",
                    "status": "success",
                    "output": {"connected": True},
                    "duration_ms": 1,
                    "cost_usd": 0,
                },
            ],
        }
    ).encode("utf-8")

    request = urllib.request.Request(
        f"{endpoint}/ingest",
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Bench-Key": env["BENCH_KEY"],
            "User-Agent": f"bench-cli-python/{__version__}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:  # type: ignore[attr-defined]
        detail = error.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Bench returned {error.code}: {detail}") from error


def _value_after(args: list[str], flag: str) -> str | None:
    if flag in args:
        index = args.index(flag)
        if index + 1 < len(args):
            return args[index + 1]
    return None


def _help() -> None:
    print(
        """Bench CLI (Python)

Usage:
  bench init [--agent slug] [--name "Display Name"] [--install] [--force]
  bench doctor
  bench test

Start:
  pip install bench-observe
  bench init

The CLI never writes your API key to disk. Set BENCH_KEY in your secret manager
or local environment before running `bench test`."""
    )


def main(argv: list[str] | None = None) -> int:
    args = list(argv if argv is not None else sys.argv[1:])
    command = args[0] if args else "help"
    cwd = Path.cwd()

    try:
        if command == "init":
            result = init_project(
                cwd,
                agent=_value_after(args, "--agent"),
                display_name=_value_after(args, "--name"),
                force="--force" in args,
            )
            print(f"\nBench is ready for {result['display_name']} ({result['agent']}).\n")
            if "--install" in args:
                install_args = shlex.split(result["install"])
                installed = subprocess.run(install_args).returncode == 0
                if not installed:
                    raise RuntimeError(f"Install failed. Run manually: {result['install']}")
                print("✓ Bench packages installed\n")
            else:
                print(f"1. Install\n\n   {result['install']}\n")
            print("2. Add BENCH_KEY to your secret manager or local environment.")
            print(f"   A blank entry was added to {result['env_path']}.\n")
            indented = "\n".join(f"   {line}" for line in result["snippet"].split("\n"))
            print(f"3. Instrument\n\n{indented}\n")
            print("4. Verify\n\n   BENCH_KEY=… bench test\n")
            print(f"Portable manifest: {result['manifest_path']}")
        elif command == "doctor":
            result = diagnose(cwd)
            if not result["ok"]:
                for issue in result["issues"]:
                    print(f"✗ {issue}", file=sys.stderr)
                return 1
            print(f"✓ Bench configuration is valid for {result['manifest']['slug']}")
        elif command == "test":
            result = send_test_event(cwd)
            agent = result.get("agent")
            print(f"✓ Test event accepted{f' for {agent}' if agent else ''}")
        else:
            _help()
    except Exception as error:  # noqa: BLE001 - CLI boundary, report and exit non-zero
        print(f"Bench: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
