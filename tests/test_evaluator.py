import json
from collections import Counter
from pathlib import Path

import pytest

from puffin.evaluation import evaluator as evaluator_module
from puffin.evaluation.evaluator import (
    BenchmarkEvaluator,
    load_benchmark,
    run_fixed_benchmark,
    run_harness_regression_v2,
    summarize_rows,
)


def test_load_benchmark_validates_fixed_schema():
    benchmark = load_benchmark(Path("benchmarks/coding_tasks.json"))

    assert benchmark["schema_version"] == 1
    assert len(benchmark["tasks"]) == 12
    assert Counter(task["category"] for task in benchmark["tasks"]) == {
        "documentation": 2,
        "text-edit": 2,
        "tool-boundary": 3,
        "recovery": 3,
        "durable-contract": 2,
    }
    for task in benchmark["tasks"]:
        assert {"id", "prompt", "fixture_repo", "allowed_tools", "step_budget", "expected_artifact", "verifier", "category"} <= set(task)
        assert isinstance(task["allowed_tools"], list)
        assert task["step_budget"] > 0


def test_load_benchmark_rejects_missing_required_task_fields(tmp_path):
    benchmark_path = tmp_path / "bad-benchmark.json"
    benchmark_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "tasks": [
                    {
                        "id": "broken",
                        "prompt": "Missing required task keys.",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="required"):
        load_benchmark(benchmark_path)


def test_run_fixed_benchmark_uses_fresh_fixture_copy_and_fresh_run_directory(tmp_path):
    artifact_path = tmp_path / "benchmark-v1.json"
    evaluator = BenchmarkEvaluator(
        benchmark_path=Path("benchmarks/coding_tasks.json"),
        artifact_path=artifact_path,
        workspace_root=tmp_path / "workspaces",
    )

    original_fixture = Path("tests/fixtures/bench_repo_patch/sample.txt").read_text(encoding="utf-8")
    artifact = evaluator.run()

    row = next(item for item in artifact["rows"] if item["id"] == "sample_beta_locked")
    copied_fixture = (tmp_path / "workspaces" / row["fixture_copy_relpath"]).resolve()
    run_dir = (tmp_path / "workspaces" / row["run_dir_relpath"]).resolve()

    assert artifact_path.exists()
    assert copied_fixture.exists()
    assert run_dir.exists()
    assert not row["fixture_copy_relpath"].startswith("/")
    assert not row["run_dir_relpath"].startswith("/")
    assert row["initial_history_empty"] is True
    assert row["initial_memory_empty"] is True
    assert row["initial_task_summary_empty"] is True
    assert Path("tests/fixtures/bench_repo_patch/sample.txt").read_text(encoding="utf-8") == original_fixture
    assert "beta-locked" in (copied_fixture / "sample.txt").read_text(encoding="utf-8")


def test_run_fixed_benchmark_reports_metadata_and_success_definition(tmp_path, monkeypatch):
    # locale 随运行机器变化（POSIX 常见 C.UTF-8，中文 Windows 为 Chinese (Simplified)_China.936），固定后才能断言它被原样记录。
    monkeypatch.setattr(evaluator_module, "_current_locale", lambda: "pinned-locale")
    artifact_path = tmp_path / "benchmark-v1.json"
    artifact = run_fixed_benchmark(
        benchmark_path=Path("benchmarks/coding_tasks.json"),
        artifact_path=artifact_path,
        workspace_root=tmp_path / "workspaces",
    )

    assert artifact_path.exists()
    persisted = json.loads(artifact_path.read_text(encoding="utf-8"))
    assert persisted == artifact

    assert artifact["schema_version"] == 1
    assert artifact["summary"] == {
        "total_tasks": 12,
        "passed": 12,
        "failed": 0,
        "pass_rate": 1.0,
        "within_budget": 12,
        "verifier_passes": 12,
        "within_budget_rate": 1.0,
        "verifier_pass_rate": 1.0,
        "failure_category_counts": {},
    }
    assert artifact["failure_category_counts"] == {}

    reproducibility = artifact["reproducibility"]
    assert reproducibility["model_name"] == "FakeModelClient"
    assert reproducibility["model_version"] == "scripted-deterministic"
    assert reproducibility["fixture_snapshot_id"].startswith("sha256:")
    assert reproducibility["decoding"] == {
        "temperature": 0.0,
        "top_p": 1.0,
        "max_new_tokens": 64,
    }
    assert reproducibility["timezone"] == "UTC"
    assert reproducibility["locale"] == "pinned-locale"

    for row in artifact["rows"]:
        assert not row["fixture_copy_relpath"].startswith("/")
        assert not row["run_dir_relpath"].startswith("/")
        assert not row["task_state_relpath"].startswith("/")
        assert not row["report_relpath"].startswith("/")
        assert row["status"] == "pass"
        assert row["passed"] is True
        assert row["within_budget"] is True
        assert row["verifier_passed"] is True
        assert row["expected_artifact_exists"] is True
        assert row["non_failure_stop_reason"] is True
        assert row["stop_reason"] == "final_answer_returned"


def test_run_fixed_benchmark_covers_recovery_and_durable_contract_rows(tmp_path):
    artifact = run_fixed_benchmark(
        benchmark_path=Path("benchmarks/coding_tasks.json"),
        artifact_path=tmp_path / "benchmark-v1.json",
        workspace_root=tmp_path / "workspaces",
    )

    context_row = next(item for item in artifact["rows"] if item["id"] == "context_reduction_checkpoint")
    durable_row = next(item for item in artifact["rows"] if item["id"] == "durable_promotion_reject")

    trace_path = (tmp_path / "workspaces" / context_row["run_dir_relpath"] / "trace.jsonl").resolve()
    trace_events = [json.loads(line) for line in trace_path.read_text(encoding="utf-8").splitlines()]

    assert any(
        event.get("event") == "checkpoint_created" and event.get("trigger") == "context_reduction"
        for event in trace_events
    )
    assert durable_row["report"]["durable_rejections"] == [
        "dependency-facts:secret_shaped",
        "key-decisions:transient_task_state",
    ]


def test_run_harness_regression_v2_writes_named_artifact(tmp_path):
    artifact_path = tmp_path / "artifacts" / "harness-regression-v2.json"

    artifact = run_harness_regression_v2(
        benchmark_path=Path("benchmarks/coding_tasks.json"),
        artifact_path=artifact_path,
        workspace_root=tmp_path / "workspaces",
    )

    assert artifact_path.exists()
    assert artifact["summary"]["total_tasks"] == 12
    assert artifact["summary"]["pass_rate"] == 1.0
    assert artifact["summary"]["within_budget_rate"] == 1.0
    assert artifact["summary"]["verifier_pass_rate"] == 1.0


def test_run_task_anchors_paths_to_fixture_copy_even_inside_repo_workspace():
    evaluator = BenchmarkEvaluator(
        benchmark_path=Path("benchmarks/coding_tasks.json"),
        artifact_path=Path("docs/review-pack/benchmark-v1.json"),
        workspace_root=Path("."),
    )

    task = next(item for item in evaluator.load()["tasks"] if item["id"] == "readme_intro_locked")
    row = evaluator.run_task(task)

    assert row["status"] == "pass"
    fixture_copy = Path(row["fixture_copy_relpath"])
    readme_path = fixture_copy / "README.md"
    assert "This fixture is a locked benchmark workspace." in readme_path.read_text(encoding="utf-8")


def test_summarize_rows_counts_failure_categories():
    summary = summarize_rows(
        [
            {
                "status": "pass",
                "within_budget": True,
                "verifier_passed": True,
                "expected_artifact_exists": True,
                "non_failure_stop_reason": True,
            },
            {
                "status": "fail",
                "within_budget": False,
                "verifier_passed": False,
                "expected_artifact_exists": False,
                "non_failure_stop_reason": False,
                "failure_category": "verifier_failed",
            },
            {
                "status": "fail",
                "within_budget": False,
                "verifier_passed": True,
                "expected_artifact_exists": True,
                "non_failure_stop_reason": False,
                "failure_category": "budget_exceeded",
            },
        ]
    )

    assert summary["total_tasks"] == 3
    assert summary["passed"] == 1
    assert summary["failed"] == 2
    assert summary["pass_rate"] == pytest.approx(1 / 3)
    assert summary["within_budget"] == 1
    assert summary["verifier_passes"] == 2
    assert summary["failure_category_counts"] == {
        "budget_exceeded": 1,
        "verifier_failed": 1,
    }


def test_windows_verifier_argv_rewrites_single_python_command_only():
    import sys

    from puffin.evaluation.evaluator import _windows_python_verifier_argv

    assert _windows_python_verifier_argv("python3 -c \"print('a; b')\"") == [sys.executable, "-c", "print('a; b')"]
    assert _windows_python_verifier_argv("python -c 'import os'") == [sys.executable, "-c", "import os"]
    # 含 shell 运算符或不是 python 开头时交回 shell 执行
    assert _windows_python_verifier_argv("python3 -c 'x' && echo hi") is None
    assert _windows_python_verifier_argv("pytest -q") is None
    assert _windows_python_verifier_argv("python3 -c 'unterminated") is None


def test_current_locale_returns_non_empty_string():
    assert isinstance(evaluator_module._current_locale(), str)
    assert evaluator_module._current_locale()


def test_git_value_decodes_git_output_as_utf8(monkeypatch):
    # 中文 Windows 上 text=True 默认按 GBK 解码，git 的 UTF-8 中文输出会解码失败，_git_value 吞掉异常后静默返回空串。
    # 用假的 subprocess.run 模拟：没指定 encoding 时按 GBK 严格解码，确认 _git_value 显式要求 UTF-8。
    subject = "web: P1-W 前端控制台（演示数据）"

    def fake_run(args, **kwargs):
        encoding = kwargs.get("encoding") or "gbk"
        stdout = (subject + "\n").encode("utf-8").decode(encoding, kwargs.get("errors") or "strict")
        return evaluator_module.subprocess.CompletedProcess(args, 0, stdout, "")

    monkeypatch.setattr(evaluator_module.subprocess, "run", fake_run)

    assert evaluator_module._git_value(["log", "-1", "--format=%s"]) == subject


def _record_subprocess_calls(monkeypatch):
    calls = []

    def fake_run(args, **kwargs):
        calls.append((args, kwargs))
        return evaluator_module.subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(evaluator_module.subprocess, "run", fake_run)
    return calls


def test_run_verifier_on_windows_runs_python_command_without_shell(monkeypatch, tmp_path):
    import sys

    calls = _record_subprocess_calls(monkeypatch)

    evaluator_module._run_verifier("python3 -c 'print(1)'", cwd=tmp_path, platform="nt")

    assert len(calls) == 1
    args, kwargs = calls[0]
    assert args == [sys.executable, "-c", "print(1)"]
    assert kwargs.get("shell", False) is False
    assert kwargs["cwd"] == tmp_path


def test_run_verifier_on_windows_falls_back_to_shell_for_other_commands(monkeypatch, tmp_path):
    calls = _record_subprocess_calls(monkeypatch)

    evaluator_module._run_verifier("python3 -c 'x' && echo hi", cwd=tmp_path, platform="nt")

    assert calls == [("python3 -c 'x' && echo hi", {"cwd": tmp_path, "shell": True, "capture_output": True, "text": True})]


def test_run_verifier_on_posix_always_uses_shell(monkeypatch, tmp_path):
    calls = _record_subprocess_calls(monkeypatch)

    evaluator_module._run_verifier("python3 -c 'print(1)'", cwd=tmp_path, platform="posix")

    assert calls == [("python3 -c 'print(1)'", {"cwd": tmp_path, "shell": True, "capture_output": True, "text": True})]


def test_now_in_timezone_utc_works_without_tzdata(monkeypatch):
    def fail_zoneinfo(name):
        raise AssertionError(f"ZoneInfo should not be needed for {name}")

    monkeypatch.setattr(evaluator_module, "ZoneInfo", fail_zoneinfo)

    stamp = evaluator_module._now_in_timezone("UTC")

    assert stamp.endswith("+0000")
