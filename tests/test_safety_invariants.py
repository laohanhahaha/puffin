import os
import shlex
import subprocess
import sys
from unittest.mock import patch

import pytest

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext
from puffin import cli as puffin_cli
from puffin.task_state import TaskState


def shell_command(argv):
    # run_shell 走 shell=True：POSIX 是 /bin/sh，Windows 是 cmd.exe，两者的引号规则不同。
    if os.name == "nt":
        return subprocess.list2cmdline(argv)
    return shlex.join(argv)


def build_workspace(tmp_path):
    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    return WorkspaceContext.build(tmp_path)


def build_agent(tmp_path, outputs, **kwargs):
    workspace = build_workspace(tmp_path)
    store = SessionStore(tmp_path / ".puffin" / "sessions")
    approval_policy = kwargs.pop("approval_policy", "auto")
    return Puffin(
        model_client=FakeModelClient(outputs),
        workspace=workspace,
        session_store=store,
        approval_policy=approval_policy,
        **kwargs,
    )


def test_workspace_escape_is_rejected(tmp_path):
    (tmp_path / "outside.txt").write_text("outside\n", encoding="utf-8")
    agent = build_agent(tmp_path, [])

    result = agent.run_tool("read_file", {"path": "../outside.txt"})

    assert "path escapes workspace" in result


def test_symlink_path_traversal_is_rejected(tmp_path):
    outside = tmp_path.parent / f"{tmp_path.name}-outside.txt"
    outside.write_text("outside\n", encoding="utf-8")
    (tmp_path / "linked.txt").symlink_to(outside)
    agent = build_agent(tmp_path, [])

    result = agent.run_tool("read_file", {"path": "linked.txt"})

    assert "path escapes workspace" in result


def test_json_escaped_path_control_characters_are_rejected_with_guidance(tmp_path):
    agent = build_agent(tmp_path, [])
    raw = r'<tool>{"name":"read_file","args":{"path":"src\tests\b.py"}}</tool>'
    kind, payload = Puffin.parse(raw)

    assert kind == "tool"
    assert "\t" in payload["args"]["path"]
    assert "\b" in payload["args"]["path"]
    result = agent.run_tool(payload["name"], payload["args"])

    assert "control character" in result
    assert "use / in paths" in result.lower()
    assert agent.path("src/tests/b.py").as_posix().endswith("src/tests/b.py")


def test_malformed_tool_json_with_backslash_suggests_forward_slashes():
    raw = r'<tool>{"name":"read_file","args":{"path":"src\a.py"}}</tool>'

    kind, notice = Puffin.parse(raw)

    assert kind == "retry"
    assert "path values must use /" in notice.lower()


@pytest.mark.skipif(os.name != "nt", reason="Windows accepts backslashes as path separators")
def test_correctly_escaped_windows_path_is_accepted(tmp_path):
    agent = build_agent(tmp_path, [])
    raw = r'<tool>{"name":"read_file","args":{"path":"src\\tests\\b.py"}}</tool>'
    kind, payload = Puffin.parse(raw)

    assert kind == "tool"
    assert agent.path(payload["args"]["path"]).as_posix().endswith("src/tests/b.py")


def test_risky_tool_deny_behavior(tmp_path):
    agent = build_agent(tmp_path, [], approval_policy="never")

    result = agent.run_tool("run_shell", {"command": "echo hi", "timeout": 20})

    assert result == "error: approval denied for run_shell"


def test_cli_build_agent_wires_secret_env_names_from_parser(tmp_path):
    class DummyModelClient:
        def __init__(self, *args, **kwargs):
            self.args = args
            self.kwargs = kwargs

        def complete(self, prompt, max_new_tokens):
            raise AssertionError("model should not be invoked")

    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    with patch.dict(os.environ, {"CUSTOM_CREDENTIAL": "ghp-1", "PUFFIN_GITHUB_OAUTH_TOKEN": "ghp-2"}, clear=True), patch(
        "puffin.cli.OllamaModelClient",
        DummyModelClient,
    ):
        args = puffin_cli.build_arg_parser().parse_args(
            [
                "--cwd",
                str(tmp_path),
                "--approval",
                "auto",
                "--secret-env-name",
                "CUSTOM_CREDENTIAL",
                "--secret-env-name",
                "PUFFIN_GITHUB_OAUTH_TOKEN",
            ]
        )
        agent = puffin_cli.build_agent(args)
        assert set(agent.secret_env_summary()["secret_env_names"]) == {"CUSTOM_CREDENTIAL", "PUFFIN_GITHUB_OAUTH_TOKEN"}


def test_cli_build_agent_uses_default_configured_secret_names(tmp_path):
    class DummyModelClient:
        def __init__(self, *args, **kwargs):
            self.args = args
            self.kwargs = kwargs

        def complete(self, prompt, max_new_tokens):
            raise AssertionError("model should not be invoked")

    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    with patch.dict(os.environ, {"PUFFIN_GITHUB_OAUTH_TOKEN": "ghp-default-1"}, clear=True), patch(
        "puffin.cli.OllamaModelClient",
        DummyModelClient,
    ):
        args = puffin_cli.build_arg_parser().parse_args(["--cwd", str(tmp_path), "--approval", "auto"])
        agent = puffin_cli.build_agent(args)
        assert agent.secret_env_summary()["secret_env_names"] == ["PUFFIN_GITHUB_OAUTH_TOKEN"]


def test_cli_build_agent_loads_project_env_secrets_before_redaction_setup(tmp_path):
    class DummyModelClient:
        def __init__(self, *args, **kwargs):
            self.args = args
            self.kwargs = kwargs

        def complete(self, prompt, max_new_tokens):
            raise AssertionError("model should not be invoked")

    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    (tmp_path / ".env").write_text("PUFFIN_DEEPSEEK_API_KEY=sk-project-secret\n", encoding="utf-8")
    with patch.dict(os.environ, {}, clear=True), patch("puffin.cli.AnthropicCompatibleModelClient", DummyModelClient):
        args = puffin_cli.build_arg_parser().parse_args(["--cwd", str(tmp_path), "--provider", "deepseek"])
        agent = puffin_cli.build_agent(args)
        assert agent.secret_env_summary()["secret_env_names"] == ["PUFFIN_DEEPSEEK_API_KEY"]


def test_cli_build_agent_reads_secret_names_from_environment_config(tmp_path):
    class DummyModelClient:
        def __init__(self, *args, **kwargs):
            self.args = args
            self.kwargs = kwargs

        def complete(self, prompt, max_new_tokens):
            raise AssertionError("model should not be invoked")

    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    with patch.dict(
        os.environ,
        {
            "PUFFIN_CUSTOM_SECRET": "custom-secret-value",
            "PUFFIN_SECRET_ENV_NAMES": "PUFFIN_CUSTOM_SECRET",
        },
        clear=True,
    ), patch("puffin.cli.OllamaModelClient", DummyModelClient):
        args = puffin_cli.build_arg_parser().parse_args(["--cwd", str(tmp_path), "--approval", "auto"])
        agent = puffin_cli.build_agent(args)
        assert agent.secret_env_summary()["secret_env_names"] == ["PUFFIN_CUSTOM_SECRET"]


def test_run_shell_uses_allowlisted_environment_only(tmp_path):
    secret = "shh-allowlist-secret"
    agent = build_agent(tmp_path, [], approval_policy="auto")
    script = 'import os; print(os.getenv("PUFFIN_ALLOWLIST_SECRET", "missing"))'
    command = shell_command([sys.executable, "-c", script])

    with patch.dict(os.environ, {"PUFFIN_ALLOWLIST_SECRET": secret}, clear=False):
        result = agent.run_tool("run_shell", {"command": command, "timeout": 20})

    assert secret not in result
    assert "missing" in result


@pytest.mark.skipif(os.name != "nt", reason="Windows shell environment integration")
def test_run_shell_receives_windows_user_environment(tmp_path):
    user_profile = os.environ["USERPROFILE"]
    appdata = os.environ["APPDATA"]
    agent = build_agent(tmp_path, [], approval_policy="auto")
    script = 'import os; print(os.getenv("HOME", "")); print(os.getenv("USERPROFILE", "")); print(os.getenv("APPDATA", ""))'
    command = shell_command([sys.executable, "-c", script])

    with patch.dict(os.environ, {"USERPROFILE": user_profile, "APPDATA": appdata}, clear=False):
        os.environ.pop("HOME", None)
        result = agent.run_tool("run_shell", {"command": command, "timeout": 10})

    stdout = result.split("stdout:\n", 1)[1].split("\nstderr:", 1)[0]
    values = stdout.splitlines()
    assert len(values) == 3
    assert values[0] == values[1] == user_profile
    assert values[2] == appdata


def test_bound_tool_methods_delegate_into_tools_module(tmp_path):
    agent = build_agent(tmp_path, [], approval_policy="auto")

    with patch("puffin.tools.subprocess.Popen") as fake_popen:
        fake_process = fake_popen.return_value
        fake_process.communicate.return_value = (b"toolkit-shell\n", b"")
        fake_process.returncode = 0
        shell_result = agent.tool_run_shell({"command": "echo bypass", "timeout": 20})

    assert "toolkit-shell" in shell_result
    fake_popen.assert_called_once()
    assert agent.tool_run_shell.__func__.__module__ == "puffin.runtime"

    with patch("puffin.tools.tool_delegate", return_value="toolkit-delegate") as fake_delegate:
        delegate_result = agent.tool_delegate({"task": "inspect README.md", "max_steps": 2})

    assert delegate_result == "toolkit-delegate"
    fake_delegate.assert_called_once()


def test_delegate_depth_limit_is_enforced(tmp_path):
    agent = build_agent(tmp_path, [], depth=1, max_depth=1)

    try:
        agent.validate_tool("delegate", {"task": "inspect README.md", "max_steps": 2})
    except ValueError as exc:
        assert "delegate depth exceeded" in str(exc)
    else:
        raise AssertionError("delegate depth validation did not fail")


def test_delegate_child_is_read_only(tmp_path):
    target = tmp_path / "child-was-not-allowed.txt"
    agent = build_agent(
        tmp_path,
        [
            '<tool>{"name":"delegate","args":{"task":"write a file","max_steps":2}}</tool>',
            '<tool>{"name":"write_file","args":{"path":"child-was-not-allowed.txt","content":"nope"}}</tool>',
            "<final>child done</final>",
            "<final>parent done</final>",
        ],
    )

    result = agent.ask("Delegate the work")

    assert result == "parent done"
    assert not target.exists()
    tool_events = [item for item in agent.session["history"] if item["role"] == "tool"]
    assert tool_events[0]["name"] == "delegate"
    assert "delegate_result" in tool_events[0]["content"]


def test_configured_secret_env_names_are_redacted_in_trace_and_report(tmp_path):
    custom_secret = "ghp_configured_secret_123"
    session_secret = "ghp_configured_secret_456"
    with patch.dict(os.environ, {"CUSTOM_CREDENTIAL": custom_secret, "PUFFIN_GITHUB_OAUTH_TOKEN": session_secret}, clear=True):
        agent = build_agent(
            tmp_path,
            [],
            secret_env_names=("CUSTOM_CREDENTIAL", "PUFFIN_GITHUB_OAUTH_TOKEN"),
        )
        state = TaskState.create(run_id="run_001", task_id="task_001", user_request="Mask configured secrets")
        agent.run_store.start_run(state)

        assert set(agent.secret_env_summary()["secret_env_names"]) == {"CUSTOM_CREDENTIAL", "PUFFIN_GITHUB_OAUTH_TOKEN"}

        payload = {
            "CUSTOM_CREDENTIAL": custom_secret,
            "PUFFIN_GITHUB_OAUTH_TOKEN": session_secret,
            "nested": {"CUSTOM_CREDENTIAL": custom_secret, "PUFFIN_GITHUB_OAUTH_TOKEN": session_secret},
            "list": [custom_secret, session_secret],
        }
        agent.emit_trace(state, "tool_executed", payload)
        agent.run_store.write_report(
            state,
            agent.redact_artifact({"task_state": state.to_dict(), "payload": payload}),
        )

    run_dir = agent.run_store.run_dir(state.run_id)
    trace_text = (run_dir / "trace.jsonl").read_text(encoding="utf-8")
    report_text = (run_dir / "report.json").read_text(encoding="utf-8")

    assert custom_secret not in trace_text
    assert session_secret not in trace_text
    assert custom_secret not in report_text
    assert session_secret not in report_text
    assert trace_text.count("<redacted>") >= 4
    assert report_text.count("<redacted>") >= 4
