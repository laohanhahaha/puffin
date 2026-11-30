import locale
import ntpath
import os
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from puffin import tools as tools_module
from puffin.security import shell_env
from puffin.tool_context import ToolContext
from puffin.tools import build_tool_registry, tool_delegate, tool_read_file, tool_search


def test_tool_context_supports_file_tools_without_full_puffin(tmp_path):
    (tmp_path / "sample.txt").write_text("alpha\n", encoding="utf-8")
    context = ToolContext(
        root=tmp_path,
        path_resolver=lambda raw_path: (tmp_path / raw_path).resolve(),
        shell_env_provider=lambda: {"PWD": str(tmp_path)},
        depth=0,
        max_depth=1,
        spawn_delegate=lambda args: "unused",
    )

    result = tool_read_file(context, {"path": "sample.txt", "start": 1, "end": 1})

    assert "# sample.txt" in result
    assert "alpha" in result


def test_delegate_uses_context_spawn_without_runtime_import(tmp_path):
    calls = []
    context = ToolContext(
        root=tmp_path,
        path_resolver=lambda raw_path: Path(tmp_path / raw_path),
        shell_env_provider=lambda: {"PWD": str(tmp_path)},
        depth=0,
        max_depth=1,
        spawn_delegate=lambda args: calls.append(args) or "delegate_result:\nDone",
    )

    result = tool_delegate(context, {"task": "inspect README.md", "max_steps": 2})

    assert result == "delegate_result:\nDone"
    assert calls == [{"task": "inspect README.md", "max_steps": 2}]


def test_build_tool_registry_binds_runners_to_tool_context(tmp_path):
    context = ToolContext(
        root=tmp_path,
        path_resolver=lambda raw_path: Path(tmp_path / raw_path),
        shell_env_provider=lambda: {"PWD": str(tmp_path)},
        depth=1,
        max_depth=1,
        spawn_delegate=lambda args: "unused",
    )

    tools = build_tool_registry(context)

    assert "read_file" in tools
    assert "delegate" not in tools


def _search_context(root):
    return ToolContext(
        root=root,
        path_resolver=lambda raw_path: (root / raw_path).resolve(),
        shell_env_provider=lambda: {"PWD": str(root)},
        depth=0,
        max_depth=1,
        spawn_delegate=lambda args: "unused",
    )


def test_run_shell_environment_adds_python_encoding_only_on_windows():
    base_env = {"PATH": "test-path"}

    assert tools_module._run_shell_environment(base_env, platform="nt", inherited_env={}) == {
        "PATH": "test-path",
        "PYTHONIOENCODING": "utf-8",
    }
    assert tools_module._run_shell_environment(base_env, platform="posix", inherited_env={}) == base_env


def test_run_shell_environment_preserves_python_encoding_override():
    explicit = {"PATH": "test-path", "PythonIOEncoding": "latin-1"}
    inherited = {"pythonioencoding": "cp1252"}

    assert tools_module._run_shell_environment(explicit, platform="nt", inherited_env={}) == explicit
    assert tools_module._run_shell_environment(
        {"PATH": "test-path"}, platform="nt", inherited_env=inherited
    )["PYTHONIOENCODING"] == "cp1252"


def test_shell_process_options_start_new_session_only_on_posix():
    assert tools_module._shell_process_options(platform="nt") == {}
    assert tools_module._shell_process_options(platform="posix") == {"start_new_session": True}


def test_kill_process_tree_uses_taskkill_on_windows(monkeypatch):
    calls = []
    process = type("Process", (), {"pid": 4321, "kill": lambda self: calls.append("kill")})()
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setattr(
        tools_module.subprocess,
        "run",
        lambda argv, **kwargs: calls.append((argv, kwargs)),
    )

    tools_module._kill_process_tree(process, platform="nt")

    argv, kwargs = calls[0]
    assert argv == [ntpath.join(r"C:\Windows", "System32", "taskkill.exe"), "/F", "/T", "/PID", "4321"]
    assert kwargs["stdout"] is subprocess.DEVNULL
    assert kwargs["stderr"] is subprocess.DEVNULL
    assert kwargs["timeout"] == 2
    assert "kill" not in calls


def test_kill_process_tree_uses_killpg_on_posix(monkeypatch):
    calls = []
    process = type("Process", (), {"pid": 4321, "kill": lambda self: calls.append("kill")})()
    monkeypatch.setattr(tools_module.signal, "SIGKILL", 9, raising=False)
    monkeypatch.setattr(tools_module.os, "killpg", lambda pid, sig: calls.append((pid, sig)), raising=False)

    tools_module._kill_process_tree(process, platform="posix")

    assert calls == [(4321, 9)]


def _shell_command(argv):
    if os.name == "nt":
        return subprocess.list2cmdline(argv)
    return shlex.join(argv)


def _shell_context(root):
    return ToolContext(
        root=root,
        path_resolver=lambda raw_path: (root / raw_path).resolve(),
        shell_env_provider=lambda: shell_env(root=root),
        depth=0,
        max_depth=1,
        spawn_delegate=lambda args: "unused",
    )


def test_patch_file_preserves_lf_bytes(tmp_path):
    (tmp_path / "sample.txt").write_bytes(b"first\nchange me\nlast\n")
    context = _shell_context(tmp_path)
    args = {"path": "sample.txt", "old_text": "change me\n", "new_text": "updated\n"}

    tools_module.validate_tool(context, "patch_file", args)
    tools_module.tool_patch_file(context, args)

    assert (tmp_path / "sample.txt").read_bytes() == b"first\nupdated\nlast\n"


def test_patch_file_preserves_crlf_bytes(tmp_path):
    (tmp_path / "sample.txt").write_bytes(b"first\r\nchange me\r\nlast\r\n")
    context = _shell_context(tmp_path)
    args = {"path": "sample.txt", "old_text": "first\nchange me\n", "new_text": "updated one\nupdated two\n"}

    tools_module.validate_tool(context, "patch_file", args)
    tools_module.tool_patch_file(context, args)

    assert (tmp_path / "sample.txt").read_bytes() == b"updated one\r\nupdated two\r\nlast\r\n"


def test_patch_file_preserves_mixed_unmodified_line_endings(tmp_path):
    (tmp_path / "sample.txt").write_bytes(b"first\r\nsecond\nthird\r\n")
    args = {"path": "sample.txt", "old_text": "first\n", "new_text": "updated\n"}

    tools_module.tool_patch_file(_shell_context(tmp_path), args)

    assert (tmp_path / "sample.txt").read_bytes() == b"updated\r\nsecond\nthird\r\n"


def test_write_file_creates_lf_bytes(tmp_path):
    tools_module.tool_write_file(_shell_context(tmp_path), {"path": "new.txt", "content": "first\nsecond\n"})

    assert (tmp_path / "new.txt").read_bytes() == b"first\nsecond\n"


def test_write_file_preserves_existing_crlf_bytes(tmp_path):
    (tmp_path / "sample.txt").write_bytes(b"old one\r\nold two\r\n")

    tools_module.tool_write_file(
        _shell_context(tmp_path),
        {"path": "sample.txt", "content": "new one\nnew two\n"},
    )

    assert (tmp_path / "sample.txt").read_bytes() == b"new one\r\nnew two\r\n"


def test_patch_file_git_numstat_reports_one_line_each(tmp_path):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "core.autocrlf", "false"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "Puffin Test"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.email", "puffin@example.invalid"], cwd=tmp_path, check=True)
    (tmp_path / "sample.txt").write_bytes(b"first\nchange me\nlast\n")
    subprocess.run(["git", "add", "sample.txt"], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-m", "initial"], cwd=tmp_path, check=True, capture_output=True)

    args = {"path": "sample.txt", "old_text": "change me\n", "new_text": "updated\n"}
    tools_module.tool_patch_file(_shell_context(tmp_path), args)
    numstat = subprocess.run(
        ["git", "diff", "--numstat", "--", "sample.txt"],
        cwd=tmp_path,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout.strip()

    assert numstat == "1\t1\tsample.txt"


def test_decode_output_handles_utf8_gbk_mixed_lines_and_invalid_bytes():
    data = "UTF-8: 你好".encode() + b"\n" + "GBK: 中文".encode("cp936")

    assert tools_module.decode_output(data, fallbacks=("cp936",)) == "UTF-8: 你好\nGBK: 中文"
    assert isinstance(tools_module.decode_output(b"\x81", fallbacks=("cp936",)), str)


def test_decode_output_reports_fallback_encoding():
    decoded = tools_module.decode_output_with_encoding("中文".encode("cp936"), fallbacks=("cp936",))

    assert decoded == ("中文", "cp936")


def test_read_file_strips_utf8_bom(tmp_path):
    (tmp_path / "sample.txt").write_bytes(b"\xef\xbb\xbffirst line\n")

    result = tools_module.tool_read_file(_shell_context(tmp_path), {"path": "sample.txt"})

    assert result.startswith("# sample.txt\n")
    assert "\ufeff" not in result
    assert "first line" in result


def _windows_local_non_ascii_sample():
    preferred = locale.getpreferredencoding(False) or ""
    for text in ("中文内容", "café"):
        try:
            raw = (text + "\n").encode("oem")
        except UnicodeEncodeError:
            continue
        try:
            raw.decode("utf-8")
            continue
        except UnicodeDecodeError:
            pass
        if raw.decode("oem", errors="strict") != text + "\n":
            continue
        expected_label = "oem"
        if preferred and preferred.lower() != "oem":
            try:
                if raw.decode(preferred, errors="strict") == text + "\n":
                    expected_label = preferred
            except Exception:
                pass
        return text, raw, expected_label
    return None


@pytest.mark.skipif(os.name != "nt", reason="Windows local encoding integration")
def test_read_file_decodes_gbk_and_marks_encoding_on_windows(tmp_path):
    sample = _windows_local_non_ascii_sample()
    if sample is None:
        pytest.skip("Windows host uses UTF-8 OEM codepage")
    text, raw, expected_label = sample
    (tmp_path / "local.txt").write_bytes(raw)

    result = tools_module.tool_read_file(_shell_context(tmp_path), {"path": "local.txt"})

    assert result.startswith(f"# local.txt (decoded as {expected_label})\n")
    assert text in result


def test_patch_file_rejects_non_utf8_without_changing_bytes(tmp_path):
    original = "中文内容\n".encode("cp936")
    (tmp_path / "gbk.txt").write_bytes(original)
    args = {"path": "gbk.txt", "old_text": "内容", "new_text": "新内容"}

    with pytest.raises(ValueError, match="patch_file only edits UTF-8 files"):
        tools_module.validate_tool(_shell_context(tmp_path), "patch_file", args)
    with pytest.raises(ValueError, match="patch_file only edits UTF-8 files"):
        tools_module.tool_patch_file(_shell_context(tmp_path), args)

    assert (tmp_path / "gbk.txt").read_bytes() == original


def test_patch_file_preserves_utf8_bom(tmp_path):
    (tmp_path / "bom.txt").write_bytes(b"\xef\xbb\xbffirst\nchange\n")
    args = {"path": "bom.txt", "old_text": "change\n", "new_text": "updated\n"}

    tools_module.validate_tool(_shell_context(tmp_path), "patch_file", args)
    tools_module.tool_patch_file(_shell_context(tmp_path), args)

    assert (tmp_path / "bom.txt").read_bytes() == b"\xef\xbb\xbffirst\nupdated\n"


def test_run_shell_decodes_utf8_child_output(tmp_path):
    script = "import sys; sys.stdout.buffer.write('你好'.encode('utf-8'))"
    result = tools_module.tool_run_shell(
        _shell_context(tmp_path),
        {"command": _shell_command([sys.executable, "-c", script]), "timeout": 10},
    )

    assert "exit_code: 0" in result
    assert "你好" in result


@pytest.mark.skipif(os.name != "nt", reason="cmd.exe integration")
def test_run_shell_decodes_gbk_child_output_on_windows(tmp_path):
    sample = _windows_local_non_ascii_sample()
    if sample is None:
        pytest.skip("Windows host uses UTF-8 OEM codepage")
    text, _, _ = sample
    script = f"import sys; sys.stdout.buffer.write({ascii(text)}.encode('oem'))"
    result = tools_module.tool_run_shell(
        _shell_context(tmp_path),
        {"command": _shell_command([sys.executable, "-c", script]), "timeout": 10},
    )

    assert "exit_code: 0" in result
    assert text in result


def test_run_shell_multiline_output_has_no_template_indentation(tmp_path):
    script = "import sys; sys.stdout.buffer.write(b'line1\\nline2\\n')"
    result = tools_module.tool_run_shell(
        _shell_context(tmp_path),
        {"command": _shell_command([sys.executable, "-c", script]), "timeout": 10},
    )

    assert "stdout:\nline1\nline2\nstderr:" in result
    assert "        line1" not in result


def test_run_shell_timeout_kills_process_tree_and_preserves_output(tmp_path):
    marker = tmp_path / "grandchild-finished.txt"
    grandchild_script = tmp_path / "grandchild.py"
    grandchild_script.write_text(
        "import time\n"
        "from pathlib import Path\n"
        "time.sleep(5)\n"
        f"Path({str(marker)!r}).write_text('finished', encoding='utf-8')\n",
        encoding="utf-8",
    )
    parent_script = tmp_path / "parent.py"
    parent_script.write_text(
        "import subprocess, sys, time\n"
        "print('before timeout', flush=True)\n"
        f"subprocess.Popen([sys.executable, {str(grandchild_script)!r}])\n"
        "time.sleep(30)\n",
        encoding="utf-8",
    )

    started = time.monotonic()
    result = tools_module.tool_run_shell(
        _shell_context(tmp_path),
        {"command": _shell_command([sys.executable, str(parent_script)]), "timeout": 1},
    )
    elapsed = time.monotonic() - started

    assert elapsed < 4
    assert "exit_code: -1" in result
    assert "timed_out: true (killed process tree after 1s)" in result
    assert "before timeout" in result
    time.sleep(6)
    assert not marker.exists()


@pytest.mark.skipif(os.name != "nt", reason="Windows Git encoding integration")
def test_run_shell_decodes_chinese_git_commit_on_windows(tmp_path):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "Puffin Test"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.email", "puffin@example.invalid"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "core.autocrlf", "false"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "i18n.logOutputEncoding", "UTF-8"], cwd=tmp_path, check=True)
    (tmp_path / "sample.txt").write_bytes(b"sample\n")
    subprocess.run(["git", "add", "sample.txt"], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-m", "修复：中文提交说明"], cwd=tmp_path, check=True, capture_output=True)

    result = tools_module.tool_run_shell(
        _shell_context(tmp_path),
        {"command": "git log -1 --format=%s", "timeout": 10},
    )

    assert "exit_code: 0" in result
    assert "修复：中文提交说明" in result


def test_search_passes_pattern_to_rg_as_data_not_options(tmp_path, monkeypatch):
    # search 不需要审批。pattern 来自模型，若被 rg 当成选项（例如 --pre=<程序>），
    # 就能借一个只读工具执行任意程序。pattern 必须用 -e 传入，并在路径前加 --。
    calls = []

    def fake_run(argv, **kwargs):
        calls.append(argv)
        return tools_module.subprocess.CompletedProcess(argv, 1, "", "")

    monkeypatch.setattr(tools_module.shutil, "which", lambda name: "rg" if name == "rg" else None)
    monkeypatch.setattr(tools_module.subprocess, "run", fake_run)

    tool_search(_search_context(tmp_path), {"pattern": "--pre=evil.bat", "path": "."})

    argv = calls[0]
    assert argv[argv.index("-e") + 1] == "--pre=evil.bat"
    assert argv.index("--") > argv.index("-e")
    assert argv.index("--") < len(argv) - 1
    assert "--no-config" in argv
    assert not any(a.startswith("--pre") for a in argv[: argv.index("-e")])


def _real_rg():
    found = shutil.which("rg")
    if found:
        return found
    return os.environ.get("PUFFIN_TEST_RG")


def test_search_decodes_rg_output_bytes(tmp_path, monkeypatch):
    def fake_run(argv, **kwargs):
        return subprocess.CompletedProcess(argv, 0, "src/a.py:1:你好".encode(), b"")

    monkeypatch.setattr(tools_module.shutil, "which", lambda name: "rg.exe" if name == "rg" else None)
    monkeypatch.setattr(tools_module.subprocess, "run", fake_run)

    assert "src/a.py:1:你好" in tool_search(_search_context(tmp_path), {"pattern": "你好", "path": "."})


@pytest.mark.skipif(not _real_rg(), reason="需要真实的 rg：使用 PUFFIN_TEST_RG 指向 rg 可执行文件")
def test_search_decodes_utf8_chinese_with_real_rg(tmp_path, monkeypatch):
    rg = _real_rg()
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_bytes("message = '你好'\n".encode())
    real_run = tools_module.subprocess.run

    def run_with_real_rg(argv, **kwargs):
        if argv and argv[0] == "rg":
            argv = [rg, *argv[1:]]
        return real_run(argv, **kwargs)

    monkeypatch.setattr(tools_module.shutil, "which", lambda name: rg if name == "rg" else None)
    monkeypatch.setattr(tools_module.subprocess, "run", run_with_real_rg)

    result = tool_search(_search_context(tmp_path), {"pattern": "你好", "path": "."})

    assert "你好" in result
    assert "a.py" in result


@pytest.mark.skipif(not _real_rg(), reason="需要真实的 rg：放进 PATH，或用 PUFFIN_TEST_RG 指向 rg 可执行文件")
def test_search_cannot_run_a_program_through_rg_pre(tmp_path, monkeypatch):
    rg = _real_rg()
    monkeypatch.setattr(tools_module.shutil, "which", lambda name: rg if name == "rg" else None)
    real_run = tools_module.subprocess.run

    def run_with_real_rg(argv, **kwargs):
        if argv and argv[0] == "rg":
            argv = [rg, *argv[1:]]
        return real_run(argv, **kwargs)

    monkeypatch.setattr(tools_module.subprocess, "run", run_with_real_rg)

    marker = tmp_path / "PRE_RAN.txt"
    if sys.platform == "win32":
        program = tmp_path / "pre.bat"
        program.write_bytes(f'@echo off\r\necho ran>> "{marker}"\r\ntype "%~1"\r\n'.encode("ascii"))
    else:
        program = tmp_path / "pre.sh"
        program.write_bytes(f'#!/bin/sh\necho ran >> "{marker}"\ncat "$1"\n'.encode("ascii"))
        program.chmod(0o755)
    (tmp_path / "target.txt").write_bytes(b"hello\n")
    (tmp_path / "flags.txt").write_bytes(b"puffin --approval ask\n")

    # 搜索路径在修复前会被 rg 当成正则。Linux 的绝对路径、Windows 上 D:\work\src 这类路径都是合法正则，
    # 攻击会生效；本机临时目录里的 \U 恰好是非法转义，rg 会先报错退出，掩盖问题。
    # 所以这里让路径解析成相对的 "."，在任何平台上都能复现：rg 把 --pre 当选项，并对每个文件执行程序。
    context = ToolContext(
        root=tmp_path,
        path_resolver=lambda raw_path: Path(raw_path),
        shell_env_provider=lambda: {"PWD": str(tmp_path)},
        depth=0,
        max_depth=1,
        spawn_delegate=lambda args: "unused",
    )
    monkeypatch.chdir(tmp_path)

    tool_search(context, {"pattern": f"--pre={program}", "path": "."})

    assert not marker.exists(), "search 通过 rg --pre 执行了程序"
    # 以短横线开头的 pattern 仍然是正常的搜索内容。
    assert "flags.txt:1:puffin --approval ask" in tool_search(context, {"pattern": "--approval", "path": "."}).replace("\\", "/")


def test_search_fallback_skips_dependencies_in_git_repo(tmp_path, monkeypatch):
    monkeypatch.setattr(tools_module.shutil, "which", lambda name: None)
    (tmp_path / ".gitignore").write_text("node_modules/\n", encoding="utf-8")
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("needle\n", encoding="utf-8")
    (tmp_path / "node_modules" / "pkg").mkdir(parents=True)
    (tmp_path / "node_modules" / "pkg" / "x.js").write_text("needle\n", encoding="utf-8")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)

    result = tool_search(_search_context(tmp_path), {"pattern": "needle", "path": "."})

    assert result == "src/a.py:1:needle"


def test_search_fallback_skips_dependencies_outside_git(tmp_path, monkeypatch):
    monkeypatch.setattr(tools_module.shutil, "which", lambda name: None)
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("needle\n", encoding="utf-8")
    (tmp_path / "node_modules" / "pkg").mkdir(parents=True)
    (tmp_path / "node_modules" / "pkg" / "x.js").write_text("needle\n", encoding="utf-8")

    result = tool_search(_search_context(tmp_path), {"pattern": "needle", "path": "."})

    assert result == "src/a.py:1:needle"


@pytest.mark.skipif(not _real_rg(), reason="需要真实的 rg：使用 PUFFIN_TEST_RG 指向 rg 可执行文件")
def test_search_rg_outputs_relative_forward_slash_paths(tmp_path, monkeypatch):
    rg = _real_rg()
    (tmp_path / "src" / "nested").mkdir(parents=True)
    (tmp_path / "src" / "nested" / "a.py").write_text("needle\n", encoding="utf-8")
    real_run = tools_module.subprocess.run

    def run_with_real_rg(argv, **kwargs):
        if argv and argv[0] == "rg":
            argv = [rg, *argv[1:]]
        return real_run(argv, **kwargs)

    monkeypatch.setattr(tools_module.shutil, "which", lambda name: rg if name == "rg" else None)
    monkeypatch.setattr(tools_module.subprocess, "run", run_with_real_rg)

    result = tool_search(_search_context(tmp_path), {"pattern": "needle", "path": "."})

    assert result == "src/nested/a.py:1:needle"
    assert "\\" not in result


def test_search_fallback_honors_custom_gitignore_in_subdirectory(tmp_path, monkeypatch):
    monkeypatch.setattr(tools_module.shutil, "which", lambda name: None)
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / ".gitignore").write_text("*.generated\n", encoding="utf-8")
    src = tmp_path / "src"
    src.mkdir()
    for path in (src / "keep.py", src / "ignore.generated", tmp_path / "outside.py"):
        path.write_text("needle\n", encoding="utf-8")

    result = tool_search(_search_context(tmp_path), {"pattern": "needle", "path": "src"})

    assert result == "src/keep.py:1:needle"


def test_search_fallback_prunes_internal_and_dependency_directories(tmp_path, monkeypatch):
    monkeypatch.setattr(tools_module.shutil, "which", lambda name: None)
    hidden = [tmp_path / name for name in (".puffin", "node_modules")]
    for directory in hidden:
        directory.mkdir()
        (directory / "ignored.txt").write_text("needle", encoding="utf-8")
    (tmp_path / "keep.py").write_text("needle", encoding="utf-8")
    scanned = []
    scandir = os.scandir

    def record_scandir(path):
        scanned.append(Path(path))
        return scandir(path)

    monkeypatch.setattr(os, "scandir", record_scandir)
    result = tool_search(_search_context(tmp_path), {"pattern": "needle", "path": "."})

    assert result == "keep.py:1:needle"
    assert set(scanned).isdisjoint(hidden)


@pytest.mark.skipif(os.name != "nt", reason="Windows communicate uses background pipe readers")
def test_run_shell_returns_on_timeout_when_shell_exits_before_pipe_closes(tmp_path):
    parent = tmp_path / "leave_pipe_open.py"
    parent.write_text(
        "import subprocess, sys\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(6)'], "
        "stdout=sys.stdout, stderr=sys.stderr)\n",
        encoding="utf-8",
    )
    started = time.monotonic()
    result = tools_module.tool_run_shell(
        _shell_context(tmp_path), {"command": _shell_command([sys.executable, str(parent)]), "timeout": 1}
    )

    assert time.monotonic() - started < 4
    assert "timed_out: true" in result
    assert "exit_code: -1" in result


def test_write_file_preserves_existing_utf8_bom_once(tmp_path):
    bom = b"\xef\xbb\xbf"
    target = tmp_path / "bom.txt"
    target.write_bytes(bom + b"old\r\n")
    for content in ("updated\n", "\ufeffupdated\n", ""):
        tools_module.tool_write_file(_shell_context(tmp_path), {"path": target.name, "content": content})
        assert target.read_bytes() == bom + (b"updated\r\n" if content else b"")
