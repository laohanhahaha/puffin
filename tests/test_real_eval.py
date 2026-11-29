import json
import shutil
import subprocess
import sys

import pytest

from scripts import run_real_eval as bench


@pytest.mark.parametrize(
    "task",
    json.loads((bench.DATA / "tasks.json").read_bytes()),
    ids=lambda task: task["id"],
)
def test_fixture_initial_state(task, tmp_path):
    repo = tmp_path / "repo"
    shutil.copytree(bench.DATA / "fixtures" / task["id"], repo)
    if task["id"] == "node-fix":
        node = shutil.which("node")
        if not node:
            pytest.skip("Install Node to run the Node fixture")
        command = [node, "--test"]
    else:
        command = [sys.executable, "-m", "pytest", "-q"]
    result = subprocess.run(command, cwd=repo, capture_output=True)
    assert result.returncode == (1 if task["baseline"] == "failed" else 0), (
        result.stdout
    )
    if result.returncode:
        assert b"1 failed" in result.stdout or b"fail 1" in result.stdout


def test_eval_artifact_audit(tmp_path):
    env = {"PUFFIN_DEEPSEEK_API_KEY": "credential-for-unit-test"}
    (tmp_path / "report.json").write_text(
        env["PUFFIN_DEEPSEEK_API_KEY"], encoding="utf-16-be"
    )
    with pytest.raises(RuntimeError, match="Credential match"):
        bench.audit(tmp_path, b"clean", env)


def test_scripted_eval_journal_restarts_and_budget(tmp_path):
    if not shutil.which("node"):
        pytest.skip("Install Node to run the Node fixture")
    for task, filename, old, new, cmd in [
        (
            "py-fix-bug",
            "statslib.py",
            "ordered[middle] + ordered[middle + 1]",
            "ordered[middle - 1] + ordered[middle]",
            "python -m pytest -q",
        ),
        (
            "node-fix",
            "math.js",
            "Math.max(low, x)",
            "Math.min(high, Math.max(low, x))",
            "npm test",
        ),
    ]:
        plan = dict(
            goal=task,
            subtasks=[
                dict(
                    id="s1",
                    title=task,
                    files=[filename],
                    acceptance="Tests pass",
                    status="pending",
                )
            ],
            test_command=cmd,
            docs_to_update=[],
        )
        text = (bench.DATA / "fixtures" / task / filename).read_text().replace(old, new)
        script = dict(
            plan=[json.dumps(plan)],
            execute={
                "s1": [
                    "<tool>"
                    + json.dumps(
                        dict(name="write_file", args=dict(path=filename, content=text))
                    )
                    + "</tool>",
                    "<final>done</final>",
                ]
            },
            sync=[
                '<final>{"tests_reason":"Existing assertion covers the fix"}</final>'
            ],
        )
        (tmp_path / (task + ".json")).write_text(json.dumps(script))
    out = tmp_path / "out"
    common = [
        sys.executable,
        str(bench.ROOT / "scripts/run_real_eval.py"),
        "--provider",
        "scripted",
        "--model",
        "fixture",
        "--script-dir",
        str(tmp_path),
        "--out",
        str(out),
    ]
    subprocess.run([*common, "--tasks", "py-fix-bug"], check=True)
    first = (out / "results.jsonl").read_bytes()
    subprocess.run(
        [*common, "--tasks", "py-fix-bug", "node-fix", "--max-total-tokens", "1"],
        check=True,
    )
    assert (out / "results.jsonl").read_bytes() == first
    subprocess.run([*common, "--tasks", "py-fix-bug", "node-fix"], check=True)
    rows = [
        json.loads(line) for line in (out / "results.jsonl").read_bytes().splitlines()
    ]
    assert [r["task"] for r in rows] == ["py-fix-bug", "node-fix"]
    assert all(
        r["verification"] == "passed" and r["delivered"] and r["run_duration_ms"] > 0
        for r in rows
    )
    assert json.loads((out / "summary.json").read_bytes())["deliveries"] == 2


def test_eval_readme_reports_partial_batch_metrics(tmp_path):
    meta = dict(date="2026-01-01", platform="fixture", provider="scripted", model="fixture", commit="abc")
    rows = [
        dict(task="task", delivered=True, suspicious=True, fix_rounds=1, failure_category=None,
             budget=dict(steps=2, tokens=30, estimated=False), run_duration_ms=1000),
        dict(task="task", delivered=False, suspicious=False, fix_rounds=0, failure_category="budget",
             budget=dict(steps=4, tokens=70, estimated=False), run_duration_ms=2000),
    ]
    bench.summarize(tmp_path, meta, rows)
    text = (tmp_path / "README.md").read_text(encoding="utf8")
    for value in ("50.0%", "suspicious 的次数 | 1", "步数中位数 | 3", "token 中位数 | 50",
                  "耗时中位数（秒） | 1.50", "0 → 1、1 → 1", "`budget` 1 次"):
        assert value in text


def test_eval_uses_selected_provider_endpoint(monkeypatch, tmp_path):
    monkeypatch.setenv("PUFFIN_DEEPSEEK_API_KEY", "fixture-key")
    monkeypatch.setenv("PUFFIN_DEEPSEEK_API_BASE", "https://fixture.invalid/v1")
    monkeypatch.setenv("PUFFIN_OPENAI_API_BASE", "https://other.invalid/v1")
    monkeypatch.setenv("PUFFIN_DEEPSEEK_PROTOCOL", "responses")
    env = bench.environment(tmp_path, "deepseek")
    assert env["PUFFIN_DEEPSEEK_PROTOCOL"] == "responses"
    assert env["PUFFIN_DEEPSEEK_API_BASE"] == "https://fixture.invalid/v1"
    assert "PUFFIN_OPENAI_API_BASE" not in env


def test_flash_uses_responses_with_deepseek_credentials(monkeypatch):
    from types import SimpleNamespace

    from puffin.cli import _build_model_client
    from puffin.providers.clients import OpenAICompatibleModelClient

    monkeypatch.setenv("PUFFIN_DEEPSEEK_PROTOCOL", "responses")
    monkeypatch.setenv("PUFFIN_DEEPSEEK_API_BASE", "https://example.invalid/v1")
    monkeypatch.setenv("PUFFIN_DEEPSEEK_API_KEY", "fixture-key")
    monkeypatch.setenv("PUFFIN_DEEPSEEK_MODEL", "deepseek-v4.1-flash")
    client = _build_model_client(SimpleNamespace(provider="deepseek", temperature=0))
    assert isinstance(client, OpenAICompatibleModelClient)
    assert client.model == "deepseek-v4.1-flash"
    assert client.base_url == "https://example.invalid/v1"
    assert client.api_key == "fixture-key"
