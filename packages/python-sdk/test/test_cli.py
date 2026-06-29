"""Tests for bench.cli — run with: PYTHONPATH=src python3 -m unittest test.test_cli -v"""
from __future__ import annotations

import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path

from bench import cli


def temp_project() -> Path:
    return Path(tempfile.mkdtemp(prefix="bench-cli-py-"))


class SlugifyTests(unittest.TestCase):
    def test_slugify_produces_a_stable_agent_slug(self):
        self.assertEqual(cli.slugify(" My Research Agent! "), "my-research-agent")


class DetectProjectTests(unittest.TestCase):
    def test_detects_langchain_and_repository(self):
        dir_ = temp_project()
        (dir_ / "pyproject.toml").write_text(
            '\n'.join([
                "[project]",
                'name = "research-agent"',
                'version = "0.3.0"',
                'license = "MIT"',
                "dependencies = [\"langchain-core>=0.2.0\"]",
                "",
                "[project.urls]",
                'Repository = "https://github.com/demo/research-agent"',
            ]),
            encoding="utf-8",
        )
        project = cli.detect_project(dir_)
        self.assertEqual(project["language"], "python")
        self.assertEqual(project["framework"], "langchain")
        self.assertEqual(project["adapter"], "bench-langchain")
        self.assertEqual(project["version"], "0.3.0")
        self.assertEqual(project["license"], "MIT")
        self.assertEqual(project["repository"], "https://github.com/demo/research-agent")
        self.assertEqual(
            cli.install_command(project), "pip install bench-observe bench-langchain"
        )

    def test_defaults_to_custom_framework_without_langchain(self):
        dir_ = temp_project()
        (dir_ / "pyproject.toml").write_text(
            '[project]\nname = "demo"\nversion = "0.1.0"\n', encoding="utf-8"
        )
        project = cli.detect_project(dir_)
        self.assertEqual(project["framework"], "custom")
        self.assertIsNone(project["adapter"])
        self.assertEqual(cli.install_command(project), "pip install bench-observe")


class InitProjectTests(unittest.TestCase):
    def test_init_writes_manifest_and_idempotent_env_example(self):
        dir_ = temp_project()
        (dir_ / "pyproject.toml").write_text(
            '[project]\nname = "My Agent"\nversion = "1.0.0"\n', encoding="utf-8"
        )

        first = cli.init_project(dir_)
        second = cli.init_project(dir_)

        manifest = json.loads((dir_ / "bench.agent.json").read_text(encoding="utf-8"))
        env = (dir_ / ".env.example").read_text(encoding="utf-8")

        self.assertEqual(first["agent"], "my-agent")
        self.assertTrue(first["manifest_created"])
        self.assertFalse(second["manifest_created"])
        self.assertEqual(manifest["invocation"]["mode"], "disabled")
        self.assertEqual(manifest["capability"]["schema_version"], "1")
        self.assertEqual(manifest["capability"]["skills"][0]["id"], "general")
        self.assertEqual(manifest["bench_extension"]["schema_version"], "1")
        self.assertEqual(
            manifest["bench_extension"]["source_visibility"], "not_declared"
        )
        self.assertEqual(
            manifest["bench_extension"]["invocation_policy"]["mode"], "disabled"
        )
        self.assertEqual(env, "BENCH_KEY=\n")

    def test_force_rewrites_an_existing_manifest(self):
        dir_ = temp_project()
        cli.init_project(dir_, agent="first-name")
        result = cli.init_project(dir_, agent="second-name", force=True)
        manifest = json.loads((dir_ / "bench.agent.json").read_text(encoding="utf-8"))
        self.assertTrue(result["manifest_created"])
        self.assertEqual(manifest["slug"], "second-name")


class DiagnoseTests(unittest.TestCase):
    def test_doctor_requires_both_manifest_and_key(self):
        dir_ = temp_project()
        self.assertFalse(cli.diagnose(dir_, {})["ok"])
        cli.init_project(dir_, agent="demo")
        self.assertFalse(cli.diagnose(dir_, {})["ok"])
        self.assertTrue(cli.diagnose(dir_, {"BENCH_KEY": "bka_test"})["ok"])


class SendTestEventTests(unittest.TestCase):
    def test_posts_only_synthetic_setup_data(self):
        dir_ = temp_project()
        cli.init_project(dir_, agent="demo")

        captured = {}

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return json.dumps({"accepted": 2, "agent": "demo"}).encode("utf-8")

        def fake_urlopen(request, timeout=10):
            captured["url"] = request.full_url
            captured["headers"] = dict(request.header_items())
            captured["body"] = json.loads(request.data.decode("utf-8"))
            return FakeResponse()

        original = cli.urllib.request.urlopen
        cli.urllib.request.urlopen = fake_urlopen
        try:
            result = cli.send_test_event(
                dir_, {"BENCH_KEY": "bka_test", "BENCH_ENDPOINT": "https://bench.example"}
            )
        finally:
            cli.urllib.request.urlopen = original

        self.assertEqual(result["accepted"], 2)
        self.assertEqual(captured["url"], "https://bench.example/ingest")
        self.assertEqual(captured["headers"]["X-bench-key"], "bka_test")
        self.assertTrue(captured["body"]["events"][0]["input"]["safe_test"])
        self.assertEqual(captured["body"]["events"][1]["cost_usd"], 0)

    def test_raises_with_response_detail_on_http_error(self):
        dir_ = temp_project()
        cli.init_project(dir_, agent="demo")

        def fake_urlopen(request, timeout=10):
            raise urllib.error.HTTPError(
                request.full_url, 401, "unauthorized", {}, io.BytesIO(b"unauthorized")
            )

        original = cli.urllib.request.urlopen
        cli.urllib.request.urlopen = fake_urlopen
        try:
            with self.assertRaises(RuntimeError):
                cli.send_test_event(dir_, {"BENCH_KEY": "bka_bad"})
        finally:
            cli.urllib.request.urlopen = original


if __name__ == "__main__":
    unittest.main()
