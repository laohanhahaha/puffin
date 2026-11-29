"""Run the checked-in tasks against fresh local git repositories and journal each result."""

import argparse
import base64
import json
import os
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "benchmarks" / "real"


def write_json(path, data):
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )
    temp.replace(path)


def environment(work, provider):
    keys = "PATH PATHEXT SYSTEMROOT WINDIR COMSPEC USERPROFILE TEMP TMP APPDATA LOCALAPPDATA HOME LANG PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86)".split()
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env.update(
        PUFFIN_HOME=str(work),
        GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=str(work / "gitconfig"),
        PYTHONUTF8="1",
        PYTHONIOENCODING="utf-8",
    )
    env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + env["PATH"]
    if provider != "scripted":
        key = provider.upper() + "_API_KEY"
        secret = os.getenv("PUFFIN_" + key) or os.getenv(key)
        if not secret:
            raise ValueError("Missing credential for " + provider)
        env["PUFFIN_" + key] = secret
        base_key = provider.upper() + "_API_BASE"
        base = os.getenv("PUFFIN_" + base_key) or os.getenv(base_key)
        if base:
            env["PUFFIN_" + base_key] = base
    if provider == "deepseek" and os.getenv("PUFFIN_DEEPSEEK_PROTOCOL"):
        env["PUFFIN_DEEPSEEK_PROTOCOL"] = os.environ["PUFFIN_DEEPSEEK_PROTOCOL"]
    return env


def audit(work, captured, env):
    secrets = [value for key, value in env.items() if key.endswith("_API_KEY")]
    signatures = {
        encoded.encode(codec)
        for secret in secrets
        for encoded in (
            secret,
            *(
                base64.b64encode((user + ":" + secret).encode()).decode()
                for user in ("", "oauth2", "x-access-token", "puffin")
            ),
        )
        for codec in ("utf-8", "utf-16le", "utf-16be")
    }
    if not signatures:
        return

    def check(data):
        if any(value in data for value in signatures):
            raise RuntimeError(
                "Credential match in evaluation artifacts. Batch stopped."
            )

    check(captured)
    for path in work.rglob("*"):
        if path.is_file() and path.resolve().is_relative_to(work):
            check(path.read_bytes())


def classify(report, delivered):
    reason = report.get("stop_reason", "")
    if delivered:
        return None
    if "budget" in reason:
        return "budget"
    if reason in ("model_error", "plan_invalid", "timeout"):
        return reason
    if (report.get("verification") or {}).get("status") == "failed":
        return "test_failed"
    if "missing" in (report.get("sync_check") or {}).values():
        return "sync_missing"
    return "other"


def run_one(args, task, rep, limit, work):
    env = environment(work, args.provider)
    (work / "gitconfig").touch()
    repo = work / "fixture"
    shutil.copytree(
        DATA / "fixtures" / task["id"],
        repo,
        ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache"),
    )
    for git_args in (
        ["init", "-q", "-b", "main"],
        ["add", "--force", "."],
        [
            "-c",
            "user.name=puffin-eval",
            "-c",
            "user.email=fixture@puffin.local",
            "commit",
            "-qm",
            "fixture",
        ],
    ):
        subprocess.run(
            ["git", *git_args], cwd=repo, env=env, check=True, capture_output=True
        )
    command = [
        sys.executable,
        "-m",
        "puffin",
        "--json",
        "--worktree",
        "--phases",
        "--approval",
        "auto",
        "--provider",
        args.provider,
        "--model",
        args.model,
        "--cwd",
        str(repo),
        "--max-run-tokens",
        str(limit),
    ]
    if args.provider == "scripted":
        command.extend(
            ["--script", str(args.script_dir.resolve() / (task["id"] + ".json"))]
        )
    result = subprocess.run(
        [*command, "--", task["task"]], cwd=ROOT, env=env, capture_output=True
    )
    audit(work, result.stdout + result.stderr, env)
    (work / "stdout.jsonl").write_bytes(result.stdout)
    (work / "stderr.log").write_bytes(result.stderr)
    if result.returncode:
        raise RuntimeError(f"Runner exited {result.returncode}. Inspect {work}.")
    events = [json.loads(line) for line in result.stdout.splitlines()]
    last = events[-1]
    if last["type"] != "run_finished":
        raise RuntimeError("Missing terminal runner event")
    report_path = Path(last["report_path"]).resolve()
    if not report_path.is_relative_to(work):
        raise RuntimeError("Unexpected report location")
    report = json.loads(report_path.read_bytes())
    trace = [
        json.loads(line)
        for line in report_path.with_name("trace.jsonl").read_bytes().splitlines()
    ]
    verification = report.get("verification") or {}
    sync = report.get("sync_check") or {}
    delivered = verification.get("status") == "passed" and all(
        sync.get(k) not in (None, "missing") for k in ("tests", "docs")
    )
    row = dict(
        task=task["id"],
        rep=rep,
        run_id=report["run_id"],
        status=report["status"],
        stop_reason=report["stop_reason"],
        verification=verification.get("status"),
        fix_rounds=sum(
            r.get("purpose") == "fix" for r in verification.get("rounds", [])
        ),
        suspicious=verification.get("suspicious"),
        suspicious_reason=verification.get("suspiciousReason"),
        sync_check=sync,
        delivery=report.get("delivery"),
        delivered=delivered,
        phases=report.get("phases"),
        budget=report["budget"],
        run_duration_ms=next(
            e["run_duration_ms"]
            for e in reversed(trace)
            if e["event"] == "run_finished"
        ),
        failure_category=classify(report, delivered),
    )
    if report.get("stop_reason") == "model_error":
        row["provider_failure"] = any(
            token in report.get("final_answer", "").lower()
            for token in (
                "401",
                "402",
                "403",
                "429",
                "quota",
                "insufficient balance",
                "rate limit",
            )
        )
    return row


def summarize(out, meta, rows):
    if not rows:
        return
    n = len(rows)
    per_task = {
        task: sum(r["delivered"] for r in rows if r["task"] == task)
        for task in sorted({r["task"] for r in rows})
    }
    summary = dict(
        meta,
        runs=n,
        deliveries=sum(per_task.values()),
        by_task=per_task,
        delivery_rate=sum(per_task.values()) / n,
        suspicious=sum(bool(r["suspicious"]) for r in rows),
        fix_rounds=dict(Counter(r["fix_rounds"] for r in rows)),
        failures=dict(
            Counter(r["failure_category"] for r in rows if r["failure_category"])
        ),
        total_tokens=sum(r["budget"]["tokens"] for r in rows),
        estimated_runs=sum(bool(r["budget"]["estimated"]) for r in rows),
        median_steps=statistics.median(r["budget"]["steps"] for r in rows),
        median_tokens=statistics.median(r["budget"]["tokens"] for r in rows),
        median_duration_ms=statistics.median(r["run_duration_ms"] for r in rows),
    )
    write_json(out / "summary.json", summary)
    lines = [
        "# 本地样例评测",
        "",
        f"{meta['date']} 在 {meta['platform']} 上运行 {meta['provider']} / {meta['model']}，puffin 提交 `{meta['commit']}`。",
        f"共运行 {n} 次，交付 {summary['deliveries']} 次。交付要求验证通过且测试、文档同步检查均有结果并且均未标为 missing。",
        f"累计 {summary['total_tokens']} token，其中 {summary['estimated_runs']} 次运行包含估算。",
        "",
        "| 任务 | 运行次数 | 交付次数 |",
        "|---|---:|---:|",
    ]
    lines.extend(
        f"| {task} | {sum(r['task'] == task for r in rows)} | {count} |"
        for task, count in per_task.items()
    )
    lines.extend(
        [
            "",
            "| 汇总指标 | 结果 |",
            "|---|---:|",
            f"| 自动交付率 | {summary['delivery_rate']:.1%} |",
            f"| 标记 suspicious 的次数 | {summary['suspicious']} |",
            f"| 步数中位数 | {summary['median_steps']:g} |",
            f"| token 中位数 | {summary['median_tokens']:g} |",
            f"| 耗时中位数（秒） | {summary['median_duration_ms'] / 1000:.2f} |",
            "",
            "修复轮数分布（轮数 → 运行次数）：" + "、".join(
                f"{rounds} → {count}" for rounds, count in sorted(summary['fix_rounds'].items())
            ) + "。",
            "失败类别：" + ("、".join(
                f"`{category}` {count} 次" for category, count in sorted(summary['failures'].items())
            ) or "无") + "。",
            "",
            "这些小样例由项目作者编写，在宿主机上执行。统计范围限于表中的模型、任务与实际运行次数。逐次结果见 `results.jsonl`，机器可读汇总见 `summary.json`。",
        ]
    )
    (out / "README.md").write_text("\n".join(lines) + "\n", encoding="utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--provider",
        choices=("deepseek", "openai", "anthropic", "scripted"),
        required=True,
    )
    parser.add_argument("--model", required=True)
    parser.add_argument("--tasks", nargs="+")
    parser.add_argument("--repeat", type=int, default=1, help="Last repetition (inclusive)")
    parser.add_argument("--first-rep", type=int, default=1, help="First repetition (inclusive)")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--script-dir", type=Path)
    parser.add_argument("--max-run-tokens", type=int, default=100000)
    parser.add_argument("--max-total-tokens", type=int, default=1500000)
    args = parser.parse_args()
    if min(args.repeat, args.max_run_tokens, args.max_total_tokens) < 1 or (
        args.provider == "scripted" and not args.script_dir
    ):
        parser.error(
            "Positive limits and a script directory for scripted runs are required"
        )
    if not 1 <= args.first_rep <= args.repeat:
        parser.error("First repetition must be within the requested range")
    tasks = json.loads((DATA / "tasks.json").read_bytes())
    if args.tasks:
        if set(args.tasks) - {t["id"] for t in tasks}:
            parser.error("Unknown task ID")
        tasks = [t for t in tasks if t["id"] in args.tasks]
    args.out.mkdir(parents=True, exist_ok=True)
    metadata = args.out / "provenance.json"
    commit = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    identity = dict(
        provider=args.provider,
        model=args.model,
        commit=commit,
        max_run_tokens=args.max_run_tokens,
    )
    if metadata.exists():
        meta = json.loads(metadata.read_bytes())
        if any(meta[key] != value for key, value in identity.items()):
            parser.error("This output belongs to a different evaluation configuration")
    else:
        meta = dict(
            identity,
            date=datetime.now().astimezone().date().isoformat(),
            platform=platform.platform(),
        )
        write_json(metadata, meta)
    journal = args.out / "results.jsonl"
    rows = (
        [json.loads(line) for line in journal.read_bytes().splitlines()]
        if journal.exists()
        else []
    )
    done = {(r["task"], r["rep"]) for r in rows}
    stash = ROOT / "tmp"
    stash.mkdir(exist_ok=True)
    for rep in range(args.first_rep, args.repeat + 1):
        for task in tasks:
            remaining = args.max_total_tokens - sum(r["budget"]["tokens"] for r in rows)
            if remaining <= 0 or any(r.get("provider_failure") for r in rows):
                summarize(args.out, meta, rows)
                return
            if (task["id"], rep) in done:
                continue
            work = Path(tempfile.mkdtemp(prefix="m-eval-", dir=stash))
            row = run_one(args, task, rep, min(args.max_run_tokens, remaining), work)
            rows.append(row)
            with journal.open("a", encoding="utf8", newline="\n") as stream:
                stream.write(json.dumps(row, ensure_ascii=False) + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            summarize(args.out, meta, rows)
            print(
                task["id"], rep, row["stop_reason"], row["budget"]["tokens"], flush=True
            )
    summarize(args.out, meta, rows)


if __name__ == "__main__":
    main()
