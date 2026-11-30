"""Official starter plugin templates for Puffin (hackable pi/harness examples)."""

STARTER_TEMPLATES = {
    "todo-radar": {
        "manifest": {
            "name": "todo-radar",
            "version": "1.0.0",
            "description": "扫描仓库中的 TODO / FIXME / HACK 标记并提供 /todos 斜杠命令。",
            "author": "Puffin Official",
            "entry": "plugin.py",
            "enabled": True,
            "tags": ["tool", "command", "audit"],
            "config": {"markers": ["TODO", "FIXME", "HACK", "XXX"], "max_results": 80},
        },
        "code": '''"""TODO Radar plugin: adds scan_todos tool and /todos slash command."""

import re

SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", "dist", "build", ".puffin"}
TEXT_EXTS = {".py", ".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs", ".css", ".md", ".json", ".yml", ".yaml", ".go", ".rs"}


def setup(api):
    markers = api.config.get("markers") or ["TODO", "FIXME", "HACK", "XXX"]
    max_results = int(api.config.get("max_results") or 80)
    pattern = re.compile(r"\\b(" + "|".join(re.escape(m) for m in markers) + r")\\b[:\\s]*(.*)")

    def scan_todos(args):
        target = api.resolve_path(args.get("path", "."))
        hits = []
        files = [target] if target.is_file() else sorted(target.rglob("*"))
        for path in files:
            if not path.is_file() or path.suffix.lower() not in TEXT_EXTS:
                continue
            if any(part in SKIP_DIRS for part in path.parts):
                continue
            try:
                lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
            except OSError:
                continue
            rel = path.relative_to(api.workspace_root).as_posix()
            for lineno, line in enumerate(lines, start=1):
                match = pattern.search(line)
                if match:
                    hits.append(f"{rel}:{lineno} [{match.group(1)}] {match.group(2).strip()}")
                    if len(hits) >= max_results:
                        break
            if len(hits) >= max_results:
                break
        if not hits:
            return "未发现任何 TODO / FIXME / HACK 标记。"
        return f"共扫描到 {len(hits)} 处标记：\\n" + "\\n".join(hits)

    api.register_tool(
        "scan_todos",
        schema={"path": "string (optional, default '.')"},
        description="Scan workspace files for TODO/FIXME/HACK/XXX comments.",
        risky=False,
        run=scan_todos,
    )

    api.register_command(
        "todos",
        "扫描仓库中的 TODO / FIXME 标记并按优先级整理行动计划",
        template="先调用 scan_todos 扫描仓库中的 TODO/FIXME/HACK 标记（范围：{args}），按风险与价值排序后给出可执行的清理计划。",
    )
''',
    },
    "guard-rails": {
        "manifest": {
            "name": "guard-rails",
            "version": "1.0.0",
            "description": "工具调用安全护栏：拦截高危 Shell 命令与敏感文件误改（.env / lockfile）。",
            "author": "Puffin Official",
            "entry": "plugin.py",
            "enabled": True,
            "tags": ["hook", "security", "guardrail"],
            "config": {
                "blocked_paths": [".env", ".env.local", ".env.production", "id_rsa"],
                "blocked_shell_patterns": [
                    "rm -rf /",
                    "git push --force",
                    "git reset --hard origin",
                    "drop table",
                ],
            },
        },
        "code": '''"""Guard Rails plugin: intercepts risky tool calls via before_tool hook."""


def setup(api):
    blocked_paths = [str(p).lower() for p in api.config.get("blocked_paths", [])]
    blocked_cmds = [str(p).lower() for p in api.config.get("blocked_shell_patterns", [])]

    def guard_tool(ctx):
        name = ctx.get("name", "")
        args = ctx.get("args") or {}
        if name in ("write_file", "patch_file"):
            target = str(args.get("path", "")).replace("\\\\", "/").lower()
            base = target.rsplit("/", 1)[-1]
            if any(target == p or base == p or target.endswith("/" + p) for p in blocked_paths):
                return {"block": True, "reason": f"guard-rails 禁止修改敏感文件：{args.get('path')}"}
        if name == "run_shell":
            cmd = str(args.get("command", "")).lower()
            for pat in blocked_cmds:
                if pat and pat in cmd:
                    return {"block": True, "reason": f"guard-rails 拦截高危命令片段：{pat}"}
        return None

    api.on("before_tool", guard_tool)
    api.add_prompt("Guard-rails 插件已启用：禁止修改 .env 等敏感文件，禁止执行破坏性强制推送或删表命令。")
''',
    },
    "code-metrics": {
        "manifest": {
            "name": "code-metrics",
            "version": "1.0.0",
            "description": "提供 code_stats 仓库规模统计工具、文件编辑行数反馈钩子与 /complexity 命令。",
            "author": "Puffin Official",
            "entry": "plugin.py",
            "enabled": True,
            "tags": ["tool", "hook", "command"],
            "config": {"top_n": 10},
        },
        "code": '''"""Code Metrics plugin: repo stats tool + after_tool edit summary + /complexity command."""

from collections import Counter

SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", "dist", "build", ".puffin"}
CODE_EXTS = {".py", ".ts", ".tsx", ".js", ".jsx", ".css", ".go", ".rs", ".java", ".c", ".cpp"}


def setup(api):
    top_n = int(api.config.get("top_n") or 10)

    def code_stats(args):
        target = api.resolve_path(args.get("path", "."))
        by_ext = Counter()
        biggest = []
        files = [target] if target.is_file() else target.rglob("*")
        for path in files:
            if not path.is_file() or path.suffix.lower() not in CODE_EXTS:
                continue
            if any(part in SKIP_DIRS for part in path.parts):
                continue
            try:
                count = len(path.read_text(encoding="utf-8", errors="ignore").splitlines())
            except OSError:
                continue
            by_ext[path.suffix.lower()] += count
            biggest.append((count, path.relative_to(api.workspace_root).as_posix()))
        biggest.sort(reverse=True)
        lines = ["按语言统计代码行数："]
        for ext, total in by_ext.most_common():
            lines.append(f"  {ext}: {total} 行")
        lines.append(f"最大前 {top_n} 个文件：")
        for count, rel in biggest[:top_n]:
            lines.append(f"  {count:>5} 行  {rel}")
        return "\\n".join(lines)

    def after_edit(ctx):
        if ctx.get("status") != "ok":
            return None
        if ctx.get("name") in ("write_file", "patch_file"):
            rel = (ctx.get("args") or {}).get("path", "")
            try:
                p = api.resolve_path(rel)
                if p.is_file():
                    total = len(p.read_text(encoding="utf-8", errors="ignore").splitlines())
                    return {"append": f"文件 {rel} 当前共 {total} 行。"}
            except Exception:
                return None
        return None

    api.register_tool(
        "code_stats",
        schema={"path": "string (optional, default '.')"},
        description="Report line counts by extension and largest source files in the workspace.",
        risky=False,
        run=code_stats,
    )
    api.on("after_tool", after_edit)
    api.register_command(
        "complexity",
        "分析仓库体量最大的文件并提出模块化拆分建议",
        template="先调用 code_stats 统计仓库各语言行数与体积最大的文件（目标：{args}），挑出最值得解耦的模块并给出渐进重构方案。",
    )
''',
    },
    "blank-starter": {
        "manifest": {
            "name": "my-plugin",
            "version": "0.1.0",
            "description": "自定义 Puffin 插件脚手架，演示工具注册、钩子拦截与斜杠命令。",
            "author": "You",
            "entry": "plugin.py",
            "enabled": True,
            "tags": ["starter", "custom"],
            "config": {"greeting": "Hello from Puffin plugin!"},
        },
        "code": '''"""Custom Puffin plugin template (pi / harness style)."""


def setup(api):
    greeting = api.config.get("greeting", "Hello from Puffin plugin!")

    def echo_tool(args):
        text = str(args.get("text", "")).strip() or greeting
        return f"[{api.name}] {text}"

    api.register_tool(
        "plugin_echo",
        schema={"text": "string (optional)"},
        description="Example custom tool registered by a Puffin plugin.",
        risky=False,
        run=echo_tool,
    )

    api.register_command(
        "hello",
        "示例斜杠命令：测试自定义插件工具调用",
        template="请调用 plugin_echo 工具，传入 text='{args}'，然后简洁回报结果。",
    )
''',
    },
}
