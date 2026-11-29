from puffin.prompt_prefix import build_prompt_prefix, tool_signature
from puffin.tools import build_tool_registry, tool_example
from puffin.workspace import WorkspaceContext


class _Agent:
    depth = 0
    max_depth = 1

    def __init__(self, root):
        self.root = root


def test_tool_signature_is_stable_across_registry_insertion_order(tmp_path):
    tools = {
        "b": {"schema": {"path": "str"}, "risky": False, "description": "B", "run": object()},
        "a": {"schema": {"command": "str"}, "risky": True, "description": "A", "run": object()},
    }
    reordered = {"a": tools["a"], "b": tools["b"]}

    assert tool_signature(tools) == tool_signature(reordered)


def test_build_prompt_prefix_renders_tools_and_workspace_metadata(tmp_path):
    (tmp_path / "README.md").write_text("demo\n", encoding="utf-8")
    workspace = WorkspaceContext.build(tmp_path)
    tools = build_tool_registry(_Agent(tmp_path))

    prefix = build_prompt_prefix(workspace=workspace, tools=tools, built_at="2026-06-02T00:00:00+08:00")

    assert "You are puffin" in prefix.text
    assert "Tools:" in prefix.text
    assert "- read_file(" in prefix.text
    assert "Workspace:" in prefix.text
    assert prefix.hash
    assert prefix.workspace_fingerprint == workspace.fingerprint()
    assert prefix.tool_signature == tool_signature(tools)
    assert prefix.built_at == "2026-06-02T00:00:00+08:00"


def test_build_prompt_prefix_includes_platform_shell_guidance(tmp_path):
    workspace = WorkspaceContext.build(tmp_path)
    tools = build_tool_registry(_Agent(tmp_path))

    windows_prefix = build_prompt_prefix(workspace, tools, platform="nt").text
    posix_prefix = build_prompt_prefix(workspace, tools, platform="posix").text

    assert "Windows" in windows_prefix
    assert "cmd.exe" in windows_prefix
    for command in ("ls", "cat", "grep", "rm", "export", "which", "touch"):
        assert command in windows_prefix
    assert "Use / in paths" in windows_prefix
    assert "/bin/sh" in posix_prefix
    assert "Use / in paths" in posix_prefix
    assert "uv run" not in windows_prefix
    assert "uv run" not in posix_prefix
    assert "uv run" not in tool_example("run_shell")
