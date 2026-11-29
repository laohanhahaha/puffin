"""工具定义与执行辅助逻辑。

可以把这个文件看成 agent 的能力白名单：模型能申请哪些动作、这些动作
如何做参数校验，以及最终如何执行，都是在这里定义的。
"""

import codecs
import locale
import ntpath
import os
import shutil
import signal
import subprocess
from functools import partial
from pathlib import Path

from .security import non_vcs_env
from .workspace import IGNORED_PATH_NAMES

SEARCH_FALLBACK_IGNORED_DIRS = IGNORED_PATH_NAMES | {
    "node_modules",
    "dist",
    "build",
    ".tox",
    ".mypy_cache",
}

BASE_TOOL_SPECS = {
    "list_files": {
        "schema": {"path": "str='.'"},
        "risky": False,
        "description": "List files in the workspace.",
    },
    "read_file": {
        "schema": {"path": "str", "start": "int=1", "end": "int=200"},
        "risky": False,
        "description": "Read a UTF-8 file by line range.",
    },
    "search": {
        "schema": {"pattern": "str", "path": "str='.'"},
        "risky": False,
        "description": "Search the workspace with rg or a simple fallback.",
    },
    "run_shell": {
        "schema": {"command": "str", "timeout": "int=20"},
        "risky": True,
        "description": "Run a shell command in the repo root.",
    },
    "write_file": {
        "schema": {"path": "str", "content": "str"},
        "risky": True,
        "description": "Write a text file.",
    },
    "patch_file": {
        "schema": {"path": "str", "old_text": "str", "new_text": "str"},
        "risky": True,
        "description": "Replace one exact text block in a file.",
    },
}

DELEGATE_TOOL_SPEC = {
    "schema": {"task": "str", "max_steps": "int=3"},
    "risky": False,
    "description": "Ask a bounded read-only child agent to investigate.",
}


def legal_tool_names():
    return set(BASE_TOOL_SPECS) | {"delegate"}

TOOL_EXAMPLES = {
    "list_files": '<tool>{"name":"list_files","args":{"path":"."}}</tool>',
    "read_file": '<tool>{"name":"read_file","args":{"path":"README.md","start":1,"end":80}}</tool>',
    "search": '<tool>{"name":"search","args":{"pattern":"binary_search","path":"."}}</tool>',
    "run_shell": '<tool>{"name":"run_shell","args":{"command":"python -m pytest -q","timeout":20}}</tool>',
    "write_file": '<tool name="write_file" path="binary_search.py"><content>def binary_search(nums, target):\n    return -1\n</content></tool>',
    "patch_file": '<tool name="patch_file" path="binary_search.py"><old_text>return -1</old_text><new_text>return mid</new_text></tool>',
    "delegate": '<tool>{"name":"delegate","args":{"task":"inspect README.md","max_steps":3}}</tool>',
}


def build_tool_registry(context):
    # 工具不是动态发现的，而是显式注册的。
    # 这样模型看到的是一个有边界、可审计的动作集合。
    tools = {
        name: {**spec, "run": partial(_TOOL_RUNNERS[name], context)}
        for name, spec in BASE_TOOL_SPECS.items()
    }
    # 子 agent 是刻意做成受限能力的：一旦深度耗尽，
    # 就连 delegate 这个工具都不再暴露给模型。
    if context.depth < context.max_depth:
        tools["delegate"] = {**DELEGATE_TOOL_SPEC, "run": partial(tool_delegate, context)}
    return tools


def tool_example(name):
    return TOOL_EXAMPLES.get(name, "")


def decode_output_with_encoding(data, fallbacks=None):
    if isinstance(data, str):
        return data, "utf-8"
    if data is None:
        return "", "utf-8"
    try:
        payload = bytes(data)
        if fallbacks is None:
            fallbacks = ["oem"] if os.name == "nt" else []
            preferred = locale.getpreferredencoding(False)
            if preferred:
                fallbacks.append(preferred)
        encodings = ["utf-8", *fallbacks]
        decoded = []
        used_encodings = []
        used_replacement = False
        for line in payload.splitlines(keepends=True):
            for encoding in encodings:
                try:
                    decoded_line = line.decode(encoding, errors="strict")
                    decoded.append(decoded_line)
                    label = encoding
                    if encoding.lower() == "oem":
                        for fallback in fallbacks:
                            if fallback.lower() == "oem":
                                continue
                            try:
                                if line.decode(fallback, errors="strict") == decoded_line:
                                    label = fallback
                                    break
                            except Exception:
                                continue
                    if label not in used_encodings:
                        used_encodings.append(label)
                    break
                except Exception:
                    continue
            else:
                decoded.append(line.decode("utf-8", errors="replace"))
                used_replacement = True
        if used_replacement:
            used_encodings.append("utf-8 (replacement)")
        return "".join(decoded), ", ".join(used_encodings) or "utf-8"
    except Exception:
        try:
            return bytes(data).decode("utf-8", errors="replace"), "utf-8 (replacement)"
        except Exception:
            return "", "utf-8 (replacement)"


def decode_output(data, fallbacks=None):
    return decode_output_with_encoding(data, fallbacks)[0]


def _decode_patch_text(data):
    has_bom = data.startswith(codecs.BOM_UTF8)
    content = data[3:] if has_bom else data
    try:
        return content.decode("utf-8"), has_bom
    except UnicodeDecodeError as exc:
        raise ValueError("this file is not UTF-8; patch_file only edits UTF-8 files") from exc


def _run_shell_environment(env, platform=None, inherited_env=None):
    platform = os.name if platform is None else platform
    result = dict(env or {})
    if platform != "nt":
        return result

    if any(str(name).upper() == "PYTHONIOENCODING" for name in result):
        return result

    inherited_env = os.environ if inherited_env is None else inherited_env
    for name, value in inherited_env.items():
        if str(name).upper() == "PYTHONIOENCODING":
            result["PYTHONIOENCODING"] = value
            break
    else:
        result["PYTHONIOENCODING"] = "utf-8"
    return result


def _shell_process_options(platform=None):
    platform = os.name if platform is None else platform
    return {"start_new_session": True} if platform != "nt" else {}


def _kill_process_tree(process, platform=None):
    platform = os.name if platform is None else platform
    try:
        if platform == "nt":
            taskkill = ntpath.join(os.environ["SYSTEMROOT"], "System32", "taskkill.exe")
            subprocess.run(
                [taskkill, "/F", "/T", "/PID", str(process.pid)],
                env=non_vcs_env(),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
                timeout=2,
            )
        else:
            os.killpg(process.pid, signal.SIGKILL)
        return True
    except (KeyError, OSError, subprocess.SubprocessError):
        try:
            process.kill()
        except OSError:
            pass
        return False


def _replace_patch_text(text, old_text, new_text):
    crlf_count = text.count("\r\n")
    lf_count = text.count("\n") - crlf_count
    if crlf_count > lf_count:
        old_text = old_text.replace("\r\n", "\n").replace("\n", "\r\n")
        new_text = new_text.replace("\r\n", "\n").replace("\n", "\r\n")
    count = text.count(old_text)
    if count != 1:
        raise ValueError(f"old_text must occur exactly once, found {count}")
    return text.replace(old_text, new_text, 1)


def validate_tool(context, name, args):
    args = args or {}

    if name == "list_files":
        path = context.path(args.get("path", "."))
        if not path.is_dir():
            raise ValueError("path is not a directory")
        return

    if name == "read_file":
        path = context.path(args["path"])
        if not path.is_file():
            raise ValueError("path is not a file")
        start = int(args.get("start", 1))
        end = int(args.get("end", 200))
        if start < 1 or end < start:
            raise ValueError("invalid line range")
        return

    if name == "search":
        pattern = str(args.get("pattern", "")).strip()
        if not pattern:
            raise ValueError("pattern must not be empty")
        context.path(args.get("path", "."))
        return

    if name == "run_shell":
        command = str(args.get("command", "")).strip()
        if not command:
            raise ValueError("command must not be empty")
        timeout = int(args.get("timeout", 20))
        if timeout < 1 or timeout > 120:
            raise ValueError("timeout must be in [1, 120]")
        return

    if name == "write_file":
        path = context.write_path(args["path"])
        if path.exists() and path.is_dir():
            raise ValueError("path is a directory")
        if "content" not in args:
            raise ValueError("missing content")
        return

    if name == "patch_file":
        # patch_file 故意做得很严格：old_text 必须精确命中且只能出现一次，
        # 这样修改行为才是确定的，失败原因也更容易解释。
        path = context.write_path(args["path"])
        if not path.is_file():
            raise ValueError("path is not a file")
        old_text = str(args.get("old_text", ""))
        if not old_text:
            raise ValueError("old_text must not be empty")
        if "new_text" not in args:
            raise ValueError("missing new_text")
        text, _ = _decode_patch_text(path.read_bytes())
        _replace_patch_text(text, old_text, str(args["new_text"]))
        return

    if name == "delegate":
        task = str(args.get("task", "")).strip()
        if not task:
            raise ValueError("task must not be empty")
        if context.depth >= context.max_depth:
            raise ValueError("delegate depth exceeded")
        return


def tool_list_files(context, args):
    path = context.path(args.get("path", "."))
    if not path.is_dir():
        raise ValueError("path is not a directory")
    entries = [
        item for item in sorted(path.iterdir(), key=lambda item: (item.is_file(), item.name.lower()))
        if item.name not in IGNORED_PATH_NAMES
    ]
    lines = []
    for entry in entries[:200]:
        kind = "[D]" if entry.is_dir() else "[F]"
        lines.append(f"{kind} {entry.relative_to(context.root)}")
    return "\n".join(lines) or "(empty)"


def tool_read_file(context, args):
    path = context.path(args["path"])
    if not path.is_file():
        raise ValueError("path is not a file")
    start = int(args.get("start", 1))
    end = int(args.get("end", 200))
    if start < 1 or end < start:
        raise ValueError("invalid line range")
    data = path.read_bytes()
    has_bom = data.startswith(codecs.BOM_UTF8)
    if has_bom:
        data = data[3:]
    try:
        text = data.decode("utf-8")
        encoding = "utf-8"
    except UnicodeDecodeError:
        text, encoding = decode_output_with_encoding(data)
    lines = text.splitlines()
    body = "\n".join(f"{number:>4}: {line}" for number, line in enumerate(lines[start - 1:end], start=start))
    title = f"# {path.relative_to(context.root)}"
    if encoding != "utf-8":
        title += f" (decoded as {encoding})"
    return f"{title}\n{body}"


def _fallback_search_files(root, path):
    if path.is_file():
        yield path
        return

    base = path.relative_to(root)
    if any(part.lower() in SEARCH_FALLBACK_IGNORED_DIRS for part in base.parts):
        return
    try:
        listing = subprocess.run(
            ["git", "ls-files", "-co", "--exclude-standard", "-z"],
            cwd=root,
            env=non_vcs_env(),
            capture_output=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        for directory, subdirs, names in os.walk(path):
            subdirs[:] = [name for name in subdirs if name.lower() not in SEARCH_FALLBACK_IGNORED_DIRS]
            for name in names:
                file_path = Path(directory) / name
                if file_path.is_file():
                    yield file_path
        return

    for item in listing.stdout.split(b"\0"):
        if item:
            relative = Path(item.decode("utf-8", errors="surrogateescape"))
            if relative.is_relative_to(base) and not any(
                part.lower() in SEARCH_FALLBACK_IGNORED_DIRS for part in relative.parts
            ):
                file_path = root / relative
                if file_path.is_file():
                    yield file_path


def tool_search(context, args):
    pattern = str(args.get("pattern", "")).strip()
    if not pattern:
        raise ValueError("pattern must not be empty")
    path = context.path(args.get("path", "."))

    if shutil.which("rg"):
        # 优先用 rg，因为搜索会非常频繁，搜索延迟会直接影响 agent 控制循环。
        # search 不需要审批，而 pattern 来自模型：必须用 -e 传入、路径前加 --，
        # 否则 "--pre=<程序>" 这类 pattern 会被 rg 当成选项，借只读工具执行任意程序。
        # --no-config 让 RIPGREP_CONFIG_PATH 指向的配置文件也无法加进选项。
        relative_path = os.path.relpath(path, context.root).replace(os.sep, "/")
        result = subprocess.run(
            [
                "rg",
                "--no-config",
                "-n",
                "--smart-case",
                "--max-count",
                "200",
                "--path-separator",
                "/",
                "-e",
                pattern,
                "--",
                relative_path,
            ],
            cwd=context.root,
            env=non_vcs_env(),
            capture_output=True,
        )
        stdout = decode_output(result.stdout).strip()
        stderr = decode_output(result.stderr).strip()
        if stdout:
            stdout = "\n".join(line[2:] if line.startswith("./") else line for line in stdout.splitlines())
        return stdout or stderr or "(no matches)"

    matches = []
    for file_path in _fallback_search_files(context.root, path):
        for number, line in enumerate(file_path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1):
            if pattern.lower() in line.lower():
                matches.append(f"{file_path.relative_to(context.root).as_posix()}:{number}:{line}")
                if len(matches) >= 200:
                    return "\n".join(matches)
    return "\n".join(matches) or "(no matches)"


def tool_run_shell(context, args):
    command = str(args.get("command", "")).strip()
    if not command:
        raise ValueError("command must not be empty")
    timeout = int(args.get("timeout", 20))
    if timeout < 1 or timeout > 120:
        raise ValueError("timeout must be in [1, 120]")
    exit_code, stdout, stderr, timed_out, tree_killed = run_shell_process(context, command, timeout)
    stdout, stderr = stdout or "(empty)", stderr or "(empty)"
    result = f"exit_code: {exit_code}\nstdout:\n{stdout}\nstderr:\n{stderr}"
    if timed_out:
        detail = "killed process tree" if tree_killed else "process tree termination unconfirmed"
        result += f"\ntimed_out: true ({detail} after {timeout}s)"
    return result


def run_shell_process(context, command, timeout, pycache_prefix=None):
    """Execute with the filtered runtime environment and kill the tree on timeout."""
    env = dict(context.shell_env())
    if pycache_prefix is not None:
        env["PYTHONPYCACHEPREFIX"] = pycache_prefix
    return context.shell_executor.run(command, timeout, env)


class HostExecutor:
    def __init__(self, root):
        self.root = root

    def run(self, command, timeout, env):
        return _run_host_process(self.root, command, timeout, env)


def _run_host_process(root, command, timeout, env):
    env = _run_shell_environment(env)
    process = subprocess.Popen(
        command,
        cwd=root,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        # 这里传入的是过滤后的环境变量，而不是直接继承整个父 shell 环境，
        # 目的是减少敏感信息被意外带进命令执行环境的风险。
        env=env,
        **_shell_process_options(),
    )
    tree_killed = False
    timed_out = False
    try:
        stdout_data, stderr_data = process.communicate(timeout=timeout)
        exit_code = process.returncode
    except subprocess.TimeoutExpired as timeout_error:
        timed_out = True
        tree_killed = _kill_process_tree(process)
        try:
            stdout_data, stderr_data = process.communicate(timeout=1)
        except subprocess.TimeoutExpired as finish_error:
            stdout_data = finish_error.output if finish_error.output is not None else timeout_error.output
            stderr_data = finish_error.stderr if finish_error.stderr is not None else timeout_error.stderr
            # Windows reader threads own the pipes until EOF. Calling close() here
            # can wait for those threads even after communicate timed out.
            if os.name != "nt":
                for stream in (process.stdout, process.stderr):
                    if stream is not None:
                        stream.close()
        except Exception:
            stdout_data = timeout_error.output
            stderr_data = timeout_error.stderr
        exit_code = -1

    stdout = decode_output(stdout_data).strip()
    stderr = decode_output(stderr_data).strip()
    return exit_code, stdout, stderr, timed_out, tree_killed


def tool_write_file(context, args):
    path = context.write_path(args["path"])
    content = str(args["content"])
    path.parent.mkdir(parents=True, exist_ok=True)
    content_bytes = content.encode("utf-8")
    if path.is_file():
        existing = path.read_bytes()
        if existing.startswith(codecs.BOM_UTF8) and not content_bytes.startswith(codecs.BOM_UTF8):
            content_bytes = codecs.BOM_UTF8 + content_bytes
        crlf_count = existing.count(b"\r\n")
        lf_count = existing.count(b"\n") - crlf_count
        if crlf_count > lf_count and b"\r\n" not in content_bytes:
            content_bytes = content_bytes.replace(b"\n", b"\r\n")
    path.write_bytes(content_bytes)
    return f"wrote {path.relative_to(context.root)} ({len(content)} chars)"


def tool_patch_file(context, args):
    path = context.write_path(args["path"])
    if not path.is_file():
        raise ValueError("path is not a file")
    old_text = str(args.get("old_text", ""))
    if not old_text:
        raise ValueError("old_text must not be empty")
    if "new_text" not in args:
        raise ValueError("missing new_text")
    text, has_bom = _decode_patch_text(path.read_bytes())
    updated = _replace_patch_text(text, old_text, str(args["new_text"]))
    prefix = codecs.BOM_UTF8 if has_bom else b""
    path.write_bytes(prefix + updated.encode("utf-8"))
    return f"patched {path.relative_to(context.root)}"


def tool_delegate(context, args):
    if context.depth >= context.max_depth:
        raise ValueError("delegate depth exceeded")
    task = str(args.get("task", "")).strip()
    if not task:
        raise ValueError("task must not be empty")
    return context.spawn_delegate(args)


_TOOL_RUNNERS = {
    "list_files": tool_list_files,
    "read_file": tool_read_file,
    "search": tool_search,
    "run_shell": tool_run_shell,
    "write_file": tool_write_file,
    "patch_file": tool_patch_file,
}
