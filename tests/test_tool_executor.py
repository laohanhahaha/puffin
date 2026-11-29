import ntpath
import os
import shutil
import string
import subprocess

import pytest

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext
from puffin.tool_executor import ToolExecutionResult, ToolExecutor


def build_agent(tmp_path):
    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    workspace = WorkspaceContext.build(tmp_path)
    store = SessionStore(tmp_path / ".puffin" / "sessions")
    return Puffin(
        model_client=FakeModelClient([]),
        workspace=workspace,
        session_store=store,
        approval_policy="auto",
    )


def test_tool_executor_returns_content_and_metadata_without_side_channel(tmp_path):
    agent = build_agent(tmp_path)

    result = ToolExecutor(agent).execute("read_file", {"path": "README.md", "start": 1, "end": 1})

    assert isinstance(result, ToolExecutionResult)
    assert "# README.md" in result.content
    assert result.metadata["tool_status"] == "ok"
    assert result.metadata["read_only"] is True
    assert result.metadata["workspace_changed"] is False


def test_puffin_run_tool_keeps_compatibility_metadata(tmp_path):
    agent = build_agent(tmp_path)

    content = agent.run_tool("read_file", {"path": "README.md", "start": 1, "end": 1})

    assert "# README.md" in content
    assert agent._last_tool_result_metadata["tool_status"] == "ok"


def test_absolute_path_inside_workspace_is_accepted(tmp_path):
    agent = build_agent(tmp_path)
    readme = tmp_path / "README.md"

    result = agent.run_tool("read_file", {"path": str(readme), "start": 1, "end": 1})

    assert "# README.md" in result
    assert agent._last_tool_result_metadata["tool_status"] == "ok"


@pytest.mark.skipif(os.name != "nt", reason="Windows cross-drive and device path integration")
def test_windows_outside_paths_are_recorded_as_path_escape(tmp_path):
    agent = build_agent(tmp_path)
    other_drive = next(f"{letter}:" for letter in string.ascii_uppercase if f"{letter}:" != tmp_path.drive)
    outside = ntpath.join(other_drive + "\\", "outside.txt")
    device_path = "\\\\?\\" + outside

    for path in (outside, device_path):
        result = agent.run_tool("read_file", {"path": path, "start": 1, "end": 1})

        assert "path escapes workspace" in result
        assert agent._last_tool_result_metadata["security_event_type"] == "path_escape"


@pytest.mark.skipif(os.name != "nt", reason="Windows reserved names and path length integration")
def test_windows_invalid_paths_are_not_recorded_as_path_escape(tmp_path):
    agent = build_agent(tmp_path)

    for path, message in (("CON", "invalid Windows path segment"), ("a" * 300, "path too long for Windows")):
        result = agent.run_tool("read_file", {"path": path, "start": 1, "end": 1})

        assert message in result
        assert agent._last_tool_result_metadata["security_event_type"] == ""


@pytest.mark.skipif(os.name != "nt", reason="Windows junction integration")
def test_junction_to_outside_workspace_is_rejected(tmp_path):
    outside = tmp_path.parent / f"{tmp_path.name}-outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("outside\n", encoding="utf-8")
    junction = tmp_path / "outside-link"
    try:
        subprocess.run(
            ["cmd.exe", "/c", "mklink", "/J", str(junction), str(outside)],
            check=True,
            capture_output=True,
        )
        agent = build_agent(tmp_path)

        result = agent.run_tool("read_file", {"path": "outside-link/secret.txt", "start": 1, "end": 1})

        assert "path escapes workspace" in result
        assert agent._last_tool_result_metadata["security_event_type"] == "path_escape"
    finally:
        shutil.rmtree(outside, ignore_errors=True)


@pytest.mark.skipif(os.name != "nt", reason="Windows expands NUL to a device during absolute path resolution")
def test_write_file_rejects_nul_before_device_resolution(tmp_path):
    agent = build_agent(tmp_path)
    for path in ("NUL", str(tmp_path / "NUL")):
        result = ToolExecutor(agent).execute("write_file", {"path": path, "content": "demo"})

        assert "choose a name that is not a reserved device name" in result.content
        assert result.metadata["security_event_type"] == ""
