"""Extensible plugin / harness runtime for Puffin (pi & DeepSeek Harness inspired).

Plugins live in:
- User scope (trusted by default): ``<PUFFIN_HOME>/plugins/<name>/``
- Repo scope (untrusted by default, requires explicit trust): ``<repo>/.puffin/plugins/<name>/``

Each plugin directory contains:
- ``plugin.json``: metadata manifest (name, version, description, entry, enabled, tags, config)
- ``plugin.py``: Python module exporting ``setup(api)``
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

from .paths import is_within_workspace
from .tools import legal_tool_names

PLUGIN_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
TOOL_NAME = re.compile(r"^[a-z][a-z0-9_]{1,39}$")
COMMAND_NAME = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
VALID_EVENTS = frozenset(
    {
        "before_prompt",
        "before_tool",
        "after_tool",
        "before_model",
        "after_model",
        "on_run_start",
        "on_run_finish",
    }
)
MAX_PLUGINS = 24
MAX_PROMPT_PER_PLUGIN = 1200
MAX_TOTAL_PROMPT = 3200
MAX_FILE_BYTES = 128_000


class PluginError(ValueError):
    """Raised when a plugin manifest, registration, or lookup is invalid."""


@dataclass(frozen=True)
class PluginManifest:
    name: str
    version: str
    description: str
    entry: str = "plugin.py"
    author: str = ""
    enabled: bool = True
    tags: tuple[str, ...] = ()
    config: dict = field(default_factory=dict)


@dataclass
class PluginTool:
    plugin: str
    name: str
    schema: dict
    description: str
    run: object
    risky: bool = False
    validate: object = None


@dataclass
class PluginCommand:
    plugin: str
    name: str
    description: str
    template: str = ""
    handler: object = None


@dataclass
class PluginRecord:
    manifest: PluginManifest
    source: str  # "user" | "repo"
    directory: Path
    loaded: bool = False
    enabled: bool = True
    trusted: bool = True
    error: str = ""
    tools: list[str] = field(default_factory=list)
    hooks: list[str] = field(default_factory=list)
    commands: list[str] = field(default_factory=list)
    prompts: list[str] = field(default_factory=list)

    def to_dict(self):
        return {
            "name": self.manifest.name,
            "version": self.manifest.version,
            "description": self.manifest.description,
            "author": self.manifest.author,
            "entry": self.manifest.entry,
            "tags": list(self.manifest.tags),
            "config": dict(self.manifest.config),
            "source": self.source,
            "directory": str(self.directory),
            "loaded": self.loaded,
            "enabled": self.enabled,
            "trusted": self.trusted,
            "error": self.error,
            "tools": list(self.tools),
            "hooks": list(self.hooks),
            "commands": list(self.commands),
        }


def _repo_trust_key(root: Path, name: str) -> str:
    return f"{str(root.resolve()).lower()}:{name}"


def load_plugin_state(home: Path | None) -> dict:
    default = {"disabled": [], "trusted_repo_plugins": []}
    if home is None:
        return default
    state_path = home / "plugins" / "state.json"
    if not state_path.is_file():
        return default
    try:
        raw = json.loads(state_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return default
    if not isinstance(raw, dict):
        return default
    disabled = [str(x) for x in raw.get("disabled", []) if isinstance(x, str)]
    trusted = [str(x) for x in raw.get("trusted_repo_plugins", []) if isinstance(x, str)]
    return {"disabled": disabled, "trusted_repo_plugins": trusted}


def parse_manifest(raw_text: str, directory_name: str) -> PluginManifest:
    try:
        data = json.loads(raw_text)
    except ValueError as exc:
        raise PluginError(f"plugin.json 解析失败：{exc}") from exc
    if not isinstance(data, dict):
        raise PluginError("plugin.json 必须是 JSON 对象")
    name = str(data.get("name", "")).strip()
    if not PLUGIN_NAME.fullmatch(name) or name != directory_name:
        raise PluginError("插件名称无效或与目录名不一致")
    version = str(data.get("version", "0.1.0")).strip() or "0.1.0"
    description = str(data.get("description", "")).strip()
    if not 1 <= len(description) <= 240:
        raise PluginError("插件 description 长度须在 1-240 字符之间")
    entry = str(data.get("entry", "plugin.py")).strip() or "plugin.py"
    if "/" in entry or "\\" in entry or ".." in entry or not entry.endswith(".py"):
        raise PluginError("插件入口必须是当前目录下的 .py 文件")
    author = str(data.get("author", "")).strip()[:80]
    enabled = bool(data.get("enabled", True))
    raw_tags = data.get("tags", [])
    tags = tuple(str(t).strip()[:32] for t in raw_tags if isinstance(t, str) and t.strip())[:8] if isinstance(raw_tags, list) else ()
    config = data.get("config", {})
    if not isinstance(config, dict):
        raise PluginError("插件 config 必须是 JSON 对象")
    return PluginManifest(
        name=name,
        version=version[:32],
        description=description,
        entry=entry,
        author=author,
        enabled=enabled,
        tags=tags,
        config=dict(config),
    )


class PluginAPI:
    """Extension handle passed to each plugin's ``setup(api)`` function."""

    def __init__(self, registry: PluginRegistry, record: PluginRecord):
        self._registry = registry
        self._record = record
        self.name = record.manifest.name
        self.version = record.manifest.version
        self.config = dict(record.manifest.config)
        self.workspace_root = registry.root
        self.home = registry.home

    def resolve_path(self, rel_path: str = ".") -> Path:
        raw = Path(str(rel_path or "."))
        candidate = raw if raw.is_absolute() else (self.workspace_root / raw)
        resolved = candidate.resolve()
        if not is_within_workspace(self.workspace_root, resolved):
            raise ValueError(f"path escapes workspace: {rel_path}")
        return resolved

    def register_tool(self, name: str, *, schema: dict, description: str, run, risky: bool = False, validate=None):
        if not isinstance(name, str) or not TOOL_NAME.fullmatch(name):
            raise PluginError(f"无效的插件工具名：{name}")
        if name in legal_tool_names() or name == "load_skill":
            raise PluginError(f"插件不能覆盖内置工具：{name}")
        if name in self._registry.tools:
            raise PluginError(f"插件工具名冲突：{name}")
        if not isinstance(schema, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in schema.items()):
            raise PluginError(f"工具 {name} 的 schema 必须是 {{字段名: 类型说明}} 字典")
        if not isinstance(description, str) or not 1 <= len(description.strip()) <= 240:
            raise PluginError(f"工具 {name} 缺少有效 description")
        if not callable(run):
            raise PluginError(f"工具 {name} 的 run 必须可调用")
        if validate is not None and not callable(validate):
            raise PluginError(f"工具 {name} 的 validate 必须可调用")
        tool = PluginTool(
            plugin=self.name,
            name=name,
            schema=dict(schema),
            description=description.strip(),
            run=run,
            risky=bool(risky),
            validate=validate,
        )
        self._registry.tools[name] = tool
        self._record.tools.append(name)

    def on(self, event: str, handler):
        if event not in VALID_EVENTS:
            raise PluginError(f"不支持的钩子事件：{event}")
        if not callable(handler):
            raise PluginError(f"钩子 {event} 处理函数必须可调用")
        self._registry.hooks.setdefault(event, []).append((self.name, handler))
        if event not in self._record.hooks:
            self._record.hooks.append(event)

    def register_command(self, name: str, description: str, *, template: str = "", handler=None):
        clean = str(name or "").lstrip("/").strip()
        if not COMMAND_NAME.fullmatch(clean):
            raise PluginError(f"无效的斜杠命令名：{name}")
        if clean in self._registry.commands:
            raise PluginError(f"斜杠命令名冲突：/{clean}")
        if not isinstance(description, str) or not 1 <= len(description.strip()) <= 200:
            raise PluginError(f"命令 /{clean} 缺少有效 description")
        if not template and not callable(handler):
            raise PluginError(f"命令 /{clean} 必须提供 template 或 handler")
        cmd = PluginCommand(
            plugin=self.name,
            name=clean,
            description=description.strip(),
            template=str(template or ""),
            handler=handler,
        )
        self._registry.commands[clean] = cmd
        self._record.commands.append(clean)

    def add_prompt(self, text: str):
        body = str(text or "").strip()
        if not body:
            return
        clipped = body[:MAX_PROMPT_PER_PLUGIN]
        self._record.prompts.append(clipped)
        self._registry.prompts.append((self.name, clipped))


class PluginRegistry:
    """Discovers, validates, loads, and dispatches plugins for a Puffin run."""

    def __init__(
        self,
        root: Path,
        home: Path | None,
        *,
        enabled: bool = True,
        allow_repo_plugins: bool = False,
        only_plugins: tuple[str, ...] = (),
    ):
        self.root = Path(root).resolve()
        self.home = Path(home).resolve() if home is not None else None
        self.records: dict[str, PluginRecord] = {}
        self.tools: dict[str, PluginTool] = {}
        self.hooks: dict[str, list[tuple[str, object]]] = {}
        self.commands: dict[str, PluginCommand] = {}
        self.prompts: list[tuple[str, str]] = []
        self.notices: list[dict] = []
        if not enabled:
            return

        state = load_plugin_state(self.home)
        disabled_set = set(state.get("disabled", []))
        trusted_repo = set(state.get("trusted_repo_plugins", []))
        only_set = {str(x).strip() for x in only_plugins if str(x).strip()}

        sources: list[tuple[str, Path]] = []
        if self.home is not None:
            sources.append(("user", self.home / "plugins"))
        sources.append(("repo", self.root / ".puffin" / "plugins"))

        for source, folder in sources:
            if not folder.is_dir() or folder.resolve() != folder:
                continue
            for directory in sorted(folder.iterdir(), key=lambda p: p.name):
                if not directory.is_dir() or not PLUGIN_NAME.fullmatch(directory.name):
                    continue
                if only_set and directory.name not in only_set:
                    continue
                if directory.name in self.records:
                    self.notices.append({"plugin": directory.name, "source": source, "reason": "user_override"})
                    continue
                if len(self.records) >= MAX_PLUGINS:
                    self.notices.append({"plugin": directory.name, "source": source, "reason": "limit"})
                    continue
                manifest_path = directory / "plugin.json"
                if not manifest_path.is_file() or manifest_path.resolve() != manifest_path:
                    continue
                try:
                    raw = manifest_path.read_bytes()
                    if len(raw) > MAX_FILE_BYTES:
                        raise PluginError("plugin.json 过大")
                    manifest = parse_manifest(raw.decode("utf-8-sig"), directory.name)
                except (OSError, PluginError) as exc:
                    self.notices.append({"plugin": directory.name, "source": source, "reason": str(exc)})
                    continue

                is_trusted = source == "user" or allow_repo_plugins or (_repo_trust_key(self.root, manifest.name) in trusted_repo)
                is_enabled = manifest.enabled and (manifest.name not in disabled_set) and is_trusted
                record = PluginRecord(
                    manifest=manifest,
                    source=source,
                    directory=directory,
                    loaded=False,
                    enabled=is_enabled,
                    trusted=is_trusted,
                )
                self.records[manifest.name] = record
                if not is_trusted:
                    self.notices.append({"plugin": manifest.name, "source": source, "reason": "untrusted_repo_plugin"})
                    continue
                if not is_enabled:
                    continue
                self._load_plugin(record)

    def _load_plugin(self, record: PluginRecord):
        entry_path = record.directory / record.manifest.entry
        if not entry_path.is_file() or entry_path.resolve() != entry_path:
            record.error = f"找不到插件入口文件：{record.manifest.entry}"
            self.notices.append({"plugin": record.manifest.name, "source": record.source, "reason": record.error})
            return
        try:
            if entry_path.stat().st_size > MAX_FILE_BYTES:
                raise PluginError("插件源码文件过大")
            module_name = f"puffin_plugin_{record.source}_{record.manifest.name.replace('-', '_')}"
            spec = importlib.util.spec_from_file_location(module_name, entry_path)
            if spec is None or spec.loader is None:
                raise PluginError("无法加载插件模块")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            setup = getattr(module, "setup", None)
            if not callable(setup):
                raise PluginError("插件入口缺少 setup(api) 函数")
            api = PluginAPI(self, record)
            setup(api)
            record.loaded = True
        except Exception as exc:
            record.error = str(exc)
            self._rollback_plugin(record)
            self.notices.append({"plugin": record.manifest.name, "source": record.source, "reason": record.error})

    def _rollback_plugin(self, record: PluginRecord):
        name = record.manifest.name
        for tool_name in list(record.tools):
            self.tools.pop(tool_name, None)
        record.tools.clear()
        for cmd_name in list(record.commands):
            self.commands.pop(cmd_name, None)
        record.commands.clear()
        for event in list(self.hooks):
            self.hooks[event] = [(p, h) for p, h in self.hooks[event] if p != name]
            if not self.hooks[event]:
                del self.hooks[event]
        record.hooks.clear()
        self.prompts = [(p, text) for p, text in self.prompts if p != name]
        record.prompts.clear()

    def build_tool_specs(self) -> dict:
        specs = {}
        for name, tool in self.tools.items():
            def _make_runner(fn):
                def _run(args):
                    out = fn(dict(args or {}))
                    if isinstance(out, str):
                        return out
                    return json.dumps(out, ensure_ascii=False, indent=2)
                return _run

            specs[name] = {
                "schema": dict(tool.schema),
                "risky": tool.risky,
                "description": f"[plugin:{tool.plugin}] {tool.description}",
                "run": _make_runner(tool.run),
                "plugin": tool.plugin,
            }
        return specs

    def validate_tool(self, name: str, args: dict):
        tool = self.tools.get(name)
        if tool is None:
            return False
        if not isinstance(args, dict):
            raise ValueError("tool arguments must be a JSON object")
        if tool.validate is not None:
            tool.validate(args)
        return True

    def prompt_addition(self, ctx: dict | None = None) -> str:
        parts = [f"[plugin:{plugin}]\n{text}" for plugin, text in self.prompts]
        for plugin_name, handler in self.hooks.get("before_prompt", ()):
            try:
                res = handler(dict(ctx or {}))
                if isinstance(res, str) and res.strip():
                    parts.append(f"[plugin:{plugin_name}]\n{res.strip()[:MAX_PROMPT_PER_PLUGIN]}")
            except Exception as exc:
                self.notices.append({"plugin": plugin_name, "event": "before_prompt", "reason": str(exc)})
        if not parts:
            return ""
        joined = "\n\n".join(parts)
        return joined[:MAX_TOTAL_PROMPT]

    def run_before_tool(self, name: str, args: dict, risky: bool) -> tuple[dict, str | None, str | None]:
        """Returns ``(effective_args, blocked_reason, blocking_plugin)``."""
        current_args = dict(args or {})
        for plugin_name, handler in self.hooks.get("before_tool", ()):
            try:
                res = handler(
                    {
                        "name": name,
                        "args": dict(current_args),
                        "risky": risky,
                        "workspace_root": str(self.root),
                    }
                )
            except Exception as exc:
                self.notices.append({"plugin": plugin_name, "event": "before_tool", "reason": str(exc)})
                continue
            if isinstance(res, dict):
                if res.get("block"):
                    reason = str(res.get("reason") or f"blocked by plugin '{plugin_name}'")
                    return current_args, reason, plugin_name
                if isinstance(res.get("args"), dict):
                    current_args = dict(res["args"])
        return current_args, None, None

    def run_after_tool(self, name: str, args: dict, content: str, metadata: dict) -> str:
        current = content
        for plugin_name, handler in self.hooks.get("after_tool", ()):
            try:
                res = handler(
                    {
                        "name": name,
                        "args": dict(args or {}),
                        "content": current,
                        "status": metadata.get("tool_status", "ok"),
                        "affected_paths": list(metadata.get("affected_paths", [])),
                        "workspace_root": str(self.root),
                    }
                )
            except Exception as exc:
                self.notices.append({"plugin": plugin_name, "event": "after_tool", "reason": str(exc)})
                continue
            if isinstance(res, str) and res.strip():
                current = f"{current}\n\n[plugin:{plugin_name}] {res.strip()}"
            elif isinstance(res, dict):
                if isinstance(res.get("content"), str):
                    current = res["content"]
                elif isinstance(res.get("append"), str) and res["append"].strip():
                    current = f"{current}\n\n[plugin:{plugin_name}] {res['append'].strip()}"
        return current

    def emit(self, event: str, payload: dict):
        for plugin_name, handler in self.hooks.get(event, ()):
            try:
                handler(dict(payload))
            except Exception as exc:
                self.notices.append({"plugin": plugin_name, "event": event, "reason": str(exc)})

    def expand_command(self, text: str) -> tuple[str | None, str | None, str | None]:
        """If ``text`` starts with a registered ``/command``, return ``(prompt_or_none, direct_reply_or_none, plugin_name)``."""
        stripped = str(text or "").strip()
        if not stripped.startswith("/"):
            return None, None, None
        head, _, rest = stripped[1:].partition(" ")
        cmd = self.commands.get(head.strip())
        if cmd is None:
            return None, None, None
        arg_text = rest.strip()
        if cmd.handler is not None:
            out = cmd.handler(arg_text, {"workspace_root": str(self.root), "plugin": cmd.plugin})
            if isinstance(out, dict) and isinstance(out.get("reply"), str):
                return None, out["reply"], cmd.plugin
            return str(out or ""), None, cmd.plugin
        expanded = cmd.template.replace("{args}", arg_text).strip()
        return expanded, None, cmd.plugin

    def report(self) -> dict:
        return {
            "loaded": [r.to_dict() for r in self.records.values() if r.loaded],
            "discovered": [r.to_dict() for r in self.records.values()],
            "tools": sorted(self.tools),
            "commands": [
                {"name": c.name, "description": c.description, "plugin": c.plugin, "template": c.template}
                for c in self.commands.values()
            ],
            "notices": list(self.notices),
        }


def _cli_main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Inspect and dry-run Puffin plugins.")
    parser.add_argument("--cwd", default=".", help="Workspace root directory")
    parser.add_argument("--home", default=None, help="Override PUFFIN_HOME")
    parser.add_argument("--allow-repo-plugins", action="store_true", help="Allow loading untrusted repo plugins")
    parser.add_argument("--plugin", default=None, help="Inspect only a single plugin by name")
    args = parser.parse_args(argv)

    from .vcs.credentials import puffin_home

    home = Path(args.home) if args.home else puffin_home()
    only = (args.plugin,) if args.plugin else ()
    reg = PluginRegistry(
        Path(args.cwd),
        home,
        enabled=True,
        allow_repo_plugins=args.allow_repo_plugins,
        only_plugins=only,
    )
    payload = json.dumps(reg.report(), ensure_ascii=False)
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        print(payload)
    except (AttributeError, OSError, UnicodeEncodeError):
        print(json.dumps(reg.report(), ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli_main(sys.argv[1:]))
