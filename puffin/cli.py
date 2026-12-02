"""命令行入口。

这个模块负责把“用户怎么启动 puffin”翻译成 runtime 能理解的对象：
解析参数、挑模型后端、构建工作区快照、恢复或新建 session，
最后进入 one-shot 或交互式循环。
"""

import argparse
import json
import os
import shutil
import sys
import textwrap
from pathlib import Path

from .config import load_project_env, provider_env
from .providers.clients import (
    REASONING_EFFORT_CHOICES,
    AnthropicCompatibleModelClient,
    FakeModelClient,
    OllamaModelClient,
    OpenAICompatibleModelClient,
)
from .runtime import Puffin, SessionStore
from .security import redact_text
from .vcs.remote import prepare_remote
from .vcs.worktree import create_worktree
from .workspace import WorkspaceContext, middle

DEFAULT_SECRET_ENV_NAMES = (
    "PUFFIN_OPENAI_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_API_TOKEN",
    "PUFFIN_ANTHROPIC_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "PUFFIN_DEEPSEEK_API_KEY",
    "DEEPSEEK_API_KEY",
    "PUFFIN_RIGHT_CODES_API_KEY",
    "RIGHT_CODES_API_KEY",
    "PUFFIN_REFEREE_API_KEY",
    "PUFFIN_GITHUB_OAUTH_TOKEN",
)

WELCOME_ART = (
    "        /\\___/\\\\",
    "       (  o o  )",
    "       /   ^   \\\\",
    "      /|       |\\\\",
)
WELCOME_NAME = "puffin"
WELCOME_SUBTITLE = "local coding agent"
WELCOME_STATUS = "calm shell, ready for work"
HELP_DETAILS = textwrap.dedent(
    """\
    Commands:
    /help    Show this help message.
    /memory  Show the agent's distilled working memory.
    /session Show the path to the saved session file.
    /reset   Clear the current session history and memory.
    /exit    Exit the agent.
    """
).strip()


DEFAULT_OLLAMA_MODEL = "qwen3.5:4b"
DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434"
DEFAULT_OPENAI_MODEL = "gpt-5.4"
DEFAULT_OPENAI_BASE_URL = "https://www.right.codes/codex/v1"
DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6"
DEFAULT_ANTHROPIC_BASE_URL = "https://www.right.codes/claude/v1"
DEFAULT_DEEPSEEK_MODEL = "deepseek-v4-pro"
DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com/anthropic"
DEFAULT_PROVIDER = "deepseek"
PROVIDER_CHOICES = ("ollama", "openai", "anthropic", "deepseek", "scripted")
SECRET_ENV_NAMES_VAR = "PUFFIN_SECRET_ENV_NAMES"


def _effective_provider(args):
    # Provider 选择优先级：
    # 1. 用户显式传入 --provider
    # 2. 项目 .env / shell 里的 PUFFIN_PROVIDER
    # 3. 代码里的默认 provider
    provider = getattr(args, "provider", None) or provider_env(
        "PUFFIN_PROVIDER", default=DEFAULT_PROVIDER
    )
    if provider not in PROVIDER_CHOICES:
        choices = ", ".join(PROVIDER_CHOICES)
        raise ValueError(f"unknown provider: {provider}. expected one of: {choices}")
    return provider


def _effective_model(args, provider):
    # 模型选择优先级：
    # 1. 用户显式传入 --model
    # 2. provider 对应的环境变量
    # 3. 代码里的默认值
    explicit_model = getattr(args, "model", None)
    if explicit_model:
        return explicit_model
    if provider == "openai":
        model = provider_env("PUFFIN_OPENAI_MODEL", ("OPENAI_MODEL",))
        if model:
            return model
        return DEFAULT_OPENAI_MODEL
    if provider == "anthropic":
        model = provider_env("PUFFIN_ANTHROPIC_MODEL", ("ANTHROPIC_MODEL",))
        if model:
            return model
        return DEFAULT_ANTHROPIC_MODEL
    if provider == "deepseek":
        model = provider_env("PUFFIN_DEEPSEEK_MODEL", ("DEEPSEEK_MODEL",))
        if model:
            return model
        return DEFAULT_DEEPSEEK_MODEL
    return DEFAULT_OLLAMA_MODEL


def _configured_secret_names(args):
    configured_secret_names = set(DEFAULT_SECRET_ENV_NAMES)
    configured_secret_names.update(str(name).upper() for name in args.secret_env_names)
    extra_names = os.environ.get(SECRET_ENV_NAMES_VAR, "")
    if extra_names.strip():
        configured_secret_names.update(
            item.strip().upper()
            for item in extra_names.split(",")
            if item.strip()
        )
    return sorted(configured_secret_names)


def _effective_reasoning_effort(args):
    value = getattr(args, "reasoning_effort", None) or provider_env("PUFFIN_REASONING_EFFORT")
    if not value:
        return None
    normalized = str(value).strip().lower()
    if normalized not in REASONING_EFFORT_CHOICES:
        choices = ", ".join(REASONING_EFFORT_CHOICES)
        raise ValueError(f"unknown reasoning effort: {value}. expected one of: {choices}")
    return normalized


def _build_model_client(args):
    provider = _effective_provider(args)
    reasoning_effort = _effective_reasoning_effort(args)
    # CLI 只负责把 provider 选择翻译成具体 client。
    # 真正的提示词格式、缓存支持、HTTP 协议差异，都封装在 models.py 里。
    if provider == "scripted":
        delay_ms = getattr(args, 'script_delay_ms', 0)
        if delay_ms < 0:
            raise ValueError('--script-delay-ms must be nonnegative')
        if not args.script:
            raise ValueError("scripted provider requires --script <json-file>")
        try:
            outputs = json.loads(Path(args.script).read_text(encoding="utf-8-sig"))
        except (ValueError, OSError) as exc:
            raise ValueError(f"Cannot read script {args.script}: {exc}") from exc
        if isinstance(outputs, dict) and getattr(args, 'phases', False):
            from .providers.phase_script import PhaseScript
            spec = getattr(args, 'child', None)
            return PhaseScript(outputs, delay_ms=delay_ms, child_id=Path(spec).stem if spec else None)
        if not isinstance(outputs, list) or not outputs or not all(isinstance(item, str) for item in outputs):
            raise ValueError("script must contain a nonempty JSON array of strings")
        client = FakeModelClient(outputs, delay_ms=delay_ms)
        client.model = "scripted"
        return client
    if provider == "openai":
        model = _effective_model(args, provider)
        base_url = getattr(args, "base_url", None) or provider_env("PUFFIN_OPENAI_API_BASE", ("OPENAI_API_BASE",), DEFAULT_OPENAI_BASE_URL)
        api_key = provider_env(
            "PUFFIN_OPENAI_API_KEY",
            ("OPENAI_API_KEY", "PUFFIN_RIGHT_CODES_API_KEY", "RIGHT_CODES_API_KEY", "PUFFIN_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY"),
        )
        api_mode = provider_env("PUFFIN_OPENAI_PROTOCOL", default="responses")
        if api_mode not in ("responses", "chat"):
            raise ValueError("PUFFIN_OPENAI_PROTOCOL must be responses or chat")
        return OpenAICompatibleModelClient(
            model=model,
            base_url=base_url,
            api_key=api_key,
            temperature=args.temperature,
            timeout=getattr(args, "openai_timeout", getattr(args, "ollama_timeout", 300)),
            reasoning_effort=reasoning_effort,
            api_mode=api_mode,
        )
    if provider == "anthropic":
        model = _effective_model(args, provider)
        base_url = getattr(args, "base_url", None) or provider_env("PUFFIN_ANTHROPIC_API_BASE", ("ANTHROPIC_API_BASE",), DEFAULT_ANTHROPIC_BASE_URL)
        api_key = provider_env(
            "PUFFIN_ANTHROPIC_API_KEY",
            ("ANTHROPIC_API_KEY", "PUFFIN_RIGHT_CODES_API_KEY", "RIGHT_CODES_API_KEY", "PUFFIN_OPENAI_API_KEY", "OPENAI_API_KEY"),
        )
        return AnthropicCompatibleModelClient(
            model=model,
            base_url=base_url,
            api_key=api_key,
            temperature=args.temperature,
            timeout=getattr(args, "openai_timeout", getattr(args, "ollama_timeout", 300)),
            reasoning_effort=reasoning_effort,
        )
    if provider == "deepseek":
        model = _effective_model(args, provider)
        base_url = getattr(args, "base_url", None) or provider_env("PUFFIN_DEEPSEEK_API_BASE", ("DEEPSEEK_API_BASE",), DEFAULT_DEEPSEEK_BASE_URL)
        api_key = provider_env("PUFFIN_DEEPSEEK_API_KEY", ("DEEPSEEK_API_KEY",))
        protocol = provider_env("PUFFIN_DEEPSEEK_PROTOCOL", default="messages")
        if protocol in ("responses", "chat"):
            return OpenAICompatibleModelClient(
                model=model,
                base_url=base_url,
                api_key=api_key,
                temperature=args.temperature,
                timeout=getattr(args, "openai_timeout", getattr(args, "ollama_timeout", 300)),
                reasoning_effort=reasoning_effort,
                api_mode=protocol,
            )
        if protocol != "messages":
            raise ValueError("PUFFIN_DEEPSEEK_PROTOCOL must be messages, responses, or chat")
        return AnthropicCompatibleModelClient(
            model=model,
            base_url=base_url,
            api_key=api_key,
            temperature=args.temperature,
            timeout=getattr(args, "openai_timeout", getattr(args, "ollama_timeout", 300)),
            # Puffin currently uses text-encoded tool calls and does not replay
            # provider-native thinking blocks. Keep the default transport mode
            # deterministic until that protocol is implemented end to end.
            thinking={"type": "disabled"},
            reasoning_effort=reasoning_effort,
        )

    model = _effective_model(args, provider)
    host = getattr(args, "host", DEFAULT_OLLAMA_HOST)
    return OllamaModelClient(
        model=model,
        host=host,
        temperature=args.temperature,
        top_p=args.top_p,
        timeout=args.ollama_timeout,
        reasoning_effort=reasoning_effort,
    )


def _build_referee_client(args):
    provider = getattr(args, "referee_provider", None)
    script_path = getattr(args, "referee_script", None)
    if not provider and script_path:
        provider = "scripted"
    if not provider:
        return None, None
    if provider not in PROVIDER_CHOICES:
        raise ValueError(f"unknown referee provider: {provider}")
    timeout = getattr(args, "openai_timeout", getattr(args, "ollama_timeout", 300))
    if provider == "scripted":
        if not script_path:
            raise ValueError("scripted referee requires --referee-script <json-file>")
        outputs = json.loads(Path(script_path).read_text(encoding="utf-8-sig"))
        if not isinstance(outputs, list) or not outputs or not all(isinstance(x, str) for x in outputs):
            raise ValueError("referee script must contain a nonempty JSON array of strings")
        client = FakeModelClient(outputs)
        client.model = getattr(args, "referee_model", None) or "referee-scripted"
        return client, provider
    if provider == "openai":
        model = getattr(args, "referee_model", None) or DEFAULT_OPENAI_MODEL
        base_url = getattr(args, "referee_base_url", None) or provider_env("PUFFIN_OPENAI_API_BASE", ("OPENAI_API_BASE",), DEFAULT_OPENAI_BASE_URL)
        api_key = provider_env("PUFFIN_REFEREE_API_KEY", ("PUFFIN_OPENAI_API_KEY", "OPENAI_API_KEY", "PUFFIN_RIGHT_CODES_API_KEY"))
        return OpenAICompatibleModelClient(model=model, base_url=base_url, api_key=api_key, temperature=0.1, timeout=timeout), provider
    if provider == "anthropic":
        model = getattr(args, "referee_model", None) or DEFAULT_ANTHROPIC_MODEL
        base_url = getattr(args, "referee_base_url", None) or provider_env("PUFFIN_ANTHROPIC_API_BASE", ("ANTHROPIC_API_BASE",), DEFAULT_ANTHROPIC_BASE_URL)
        api_key = provider_env("PUFFIN_REFEREE_API_KEY", ("PUFFIN_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY", "PUFFIN_RIGHT_CODES_API_KEY"))
        return AnthropicCompatibleModelClient(model=model, base_url=base_url, api_key=api_key, temperature=0.1, timeout=timeout), provider
    if provider == "deepseek":
        model = getattr(args, "referee_model", None) or DEFAULT_DEEPSEEK_MODEL
        base_url = getattr(args, "referee_base_url", None) or provider_env("PUFFIN_DEEPSEEK_API_BASE", ("DEEPSEEK_API_BASE",), DEFAULT_DEEPSEEK_BASE_URL)
        api_key = provider_env("PUFFIN_REFEREE_API_KEY", ("PUFFIN_DEEPSEEK_API_KEY", "DEEPSEEK_API_KEY"))
        protocol = provider_env("PUFFIN_REFEREE_PROTOCOL", ("PUFFIN_DEEPSEEK_PROTOCOL",), default="messages")
        if protocol == "responses":
            return OpenAICompatibleModelClient(model=model, base_url=base_url, api_key=api_key, temperature=0.1, timeout=timeout), provider
        return AnthropicCompatibleModelClient(model=model, base_url=base_url, api_key=api_key, temperature=0.1, timeout=timeout, thinking={"type": "disabled"}), provider
    model = getattr(args, "referee_model", None) or DEFAULT_OLLAMA_MODEL
    host = getattr(args, "referee_host", None) or getattr(args, "host", DEFAULT_OLLAMA_HOST)
    return OllamaModelClient(model=model, host=host, temperature=0.1, top_p=args.top_p, timeout=args.ollama_timeout), provider


def build_welcome(agent, model, host):
    width = max(68, min(shutil.get_terminal_size((80, 20)).columns, 84))
    inner = width - 4
    gap = 3
    left_width = (inner - gap) // 2
    right_width = inner - gap - left_width

    def row(text):
        body = middle(text, width - 4)
        return f"| {body.ljust(width - 4)} |"

    def divider(char="-"):
        return "+" + char * (width - 2) + "+"

    def center(text):
        body = middle(text, inner)
        return f"| {body.center(inner)} |"

    def cell(label, value, size):
        body = middle(f"{label:<9} {value}", size)
        return body.ljust(size)

    def pair(left_label, left_value, right_label, right_value):
        left = cell(left_label, left_value, left_width)
        right = cell(right_label, right_value, right_width)
        return f"| {left}{' ' * gap}{right} |"

    line = divider("=")
    rows = [center(text) for text in WELCOME_ART]
    rows.extend(
        [
            center(WELCOME_NAME),
            center(WELCOME_SUBTITLE),
            center(WELCOME_STATUS),
            divider("-"),
            row(""),
            row("WORKSPACE  " + middle(agent.workspace.cwd, inner - 11)),
            pair("MODEL", model, "BRANCH", agent.workspace.branch),
            pair("APPROVAL", agent.approval_policy, "SESSION", agent.session["id"]),
            row(""),
        ]
    )
    return "\n".join([line, *rows, line])


def build_agent(args, *, worktree=None, approval_handler=None):
    """根据 CLI 参数装配出一个可运行的 Puffin 实例。

    为什么存在：
    命令行参数只是字符串和开关，runtime 需要的是已经装配好的对象图：
    model client、workspace snapshot、session store、secret 配置等。
    这个函数负责把“启动参数”翻译成“agent 运行现场”。

    输入 / 输出：
    - 输入：`argparse` 解析后的 `args`
    - 输出：一个新的 `Puffin`，或一个从旧 session 恢复出来的 `Puffin`

    在 agent 链路里的位置：
    它是整个程序启动链路里最靠近 runtime 的装配点。`main()` 先调它，
    得到 agent 后，后面无论是 one-shot 还是 REPL 模式，都会落到 `ask()`。
    """
    # 这里是 CLI 到 runtime 的装配点：
    # 先采集工作区快照和加载项目级环境，再整理 secret 名单、模型后端和 session。
    workspace = WorkspaceContext.build(worktree.path if worktree else (args.cwd or "."))
    if not getattr(args, 'child', None) and not (worktree and worktree.remote):
        load_project_env(worktree.source if worktree else workspace.repo_root)
    configured_secret_names = _configured_secret_names(args)
    store = SessionStore(workspace.repo_root + "/.puffin/sessions")
    model = _build_model_client(args)
    session_id = args.resume
    if session_id == "latest":
        session_id = store.latest()
    if session_id:
        agent = Puffin.from_session(
            model_client=model,
            workspace=workspace,
            session_store=store,
            session_id=session_id,
            sandbox=getattr(args, "sandbox", "none"),
            worktree=worktree,
            approval_handler=approval_handler,
            approval_policy=args.approval,
            max_steps=args.max_steps,
            max_new_tokens=args.max_new_tokens,
            secret_env_names=configured_secret_names, preload_skills=getattr(args, "skill", ()) or (),
            plugins_enabled=not getattr(args, "no_plugins", False),
            allow_repo_plugins=bool(getattr(args, "allow_repo_plugins", False)),
            only_plugins=tuple(getattr(args, "plugin", ()) or ()),
        )
    else:
        agent = Puffin(
            sandbox=getattr(args, "sandbox", "none"),
            worktree=worktree,
            approval_handler=approval_handler,
            model_client=model,
            workspace=workspace,
            session_store=store,
            approval_policy=args.approval,
            max_steps=args.max_steps,
            max_new_tokens=args.max_new_tokens,
            secret_env_names=configured_secret_names, preload_skills=getattr(args, "skill", ()) or (),
            plugins_enabled=not getattr(args, "no_plugins", False),
            allow_repo_plugins=bool(getattr(args, "allow_repo_plugins", False)),
            only_plugins=tuple(getattr(args, "plugin", ()) or ()),
        )
    agent.test_lock_mode = getattr(args, "test_lock", None)
    agent.blind_review_mode = getattr(args, "blind_review", None)
    agent.plan_with_referee = bool(getattr(args, "plan_with_referee", False))
    referee_client, referee_provider = _build_referee_client(args)
    agent.referee_client = referee_client
    agent.referee_provider = referee_provider
    return agent


def build_arg_parser():
    parser = argparse.ArgumentParser(
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
        description="Minimal coding agent for DeepSeek, OpenAI-compatible, Anthropic-compatible, or Ollama models.",
    )
    parser.add_argument("prompt", nargs="*", help="Optional one-shot prompt.")
    parser.add_argument("--json", action="store_true", help="Emit one-shot run events as ASCII JSON Lines.")
    parser.add_argument("--follow-up", metavar="ROOT_RUN_ID", help="Apply review feedback to an existing draft PR.")
    parser.add_argument("--remove-worktree", metavar="RUN_ID", help="Archive a finished run and remove its worktree.")
    parser.add_argument("--child", help=argparse.SUPPRESS)
    parser.add_argument("--team", type=int, choices=(2, 3, 4), help="Maximum parallel subtasks in a phased run.")
    parser.add_argument("--issue", type=int, help="Reference this issue in the draft PR.")
    parser.add_argument("--sandbox", choices=("none", "docker"), default="none", help="Execution environment for worktree commands.")
    parser.add_argument("--worktree", action="store_true", help="Run in a separate local Git worktree.")
    parser.add_argument("--phases", action="store_true", help="Run profile, plan, execution and verification in one checkout.")
    parser.add_argument(
        "--test-lock",
        choices=("audit", "strict", "off"),
        default=None,
        help="Experimental zero-trust test lock policy (default off; audit warns, strict blocks PR).",
    )
    parser.add_argument(
        "--blind-review",
        choices=("audit", "strict", "off"),
        default=None,
        help="Experimental cross-model blind referee policy (default off; audit warns, strict blocks PR on reject).",
    )
    parser.add_argument("--referee-provider", choices=PROVIDER_CHOICES, default=None, help="Experimental referee/architect model provider.")
    parser.add_argument("--referee-model", default=None, help="Experimental referee/architect model name.")
    parser.add_argument("--referee-base-url", default=None, help="Experimental referee API base URL.")
    parser.add_argument("--referee-host", default=None, help="Experimental referee Ollama host.")
    parser.add_argument("--referee-script", default=None, help="JSON script array for scripted referee testing.")
    parser.add_argument("--plan-with-referee", action="store_true", help="Experimental heterogeneous routing: use referee model for plan phase.")
    parser.add_argument("--max-run-steps", type=int, default=None, help="Total model calls (default 120) for a four-phase run.")
    parser.add_argument("--max-run-tokens", type=int, default=None, help="Total model tokens (default 400000) for a four-phase run.")
    parser.add_argument("--base", help="Starting commit for --worktree (default: HEAD).")
    parser.add_argument("--repo", help="GitHub repository HTTPS URL.")
    parser.add_argument("--publish", action="store_true", help="Allow automatic draft PR publication with --repo.")
    parser.add_argument("--cwd", help="Workspace directory.")
    parser.add_argument(
        "--provider",
        choices=PROVIDER_CHOICES,
        default=None,
        help="Model backend to use. Defaults to PUFFIN_PROVIDER or deepseek.",
    )
    parser.add_argument(
        "--model",
        default=None,
        help="Model name override. Defaults to qwen3.5:4b for Ollama, PUFFIN_OPENAI_MODEL for openai, PUFFIN_ANTHROPIC_MODEL for anthropic, and PUFFIN_DEEPSEEK_MODEL for deepseek when set.",
    )
    parser.add_argument("--skill", action="append", default=[], help="Preload a named project or user skill.")
    parser.add_argument("--plugin", action="append", default=[], help="Load only the specified plugin name(s).")
    parser.add_argument("--no-plugins", action="store_true", help="Disable loading plugins for this run.")
    parser.add_argument("--allow-repo-plugins", action="store_true", help="Trust and execute repository plugins in .puffin/plugins.")
    parser.add_argument("--list-plugins", action="store_true", help="List discovered plugins and exit.")
    parser.add_argument("--script-delay-ms", type=int, default=0, help="Delay per scripted model response in milliseconds.")
    parser.add_argument("--script", help="JSON file containing scripted model outputs.")
    parser.add_argument("--host", default=DEFAULT_OLLAMA_HOST, help="Ollama server URL.")
    parser.add_argument("--base-url", default=None, help="Provider API base URL for deepseek, openai, or anthropic.")
    parser.add_argument(
        "--reasoning-effort",
        choices=REASONING_EFFORT_CHOICES,
        default=None,
        help="Reasoning / thinking effort level (off, minimal, low, medium, high, xhigh).",
    )
    parser.add_argument("--ollama-timeout", type=int, default=300, help="Ollama request timeout in seconds.")
    parser.add_argument("--openai-timeout", type=int, default=300, help="OpenAI-compatible request timeout in seconds.")
    parser.add_argument("--resume", default=None, help="Session id to resume or 'latest'.")
    parser.add_argument("--approval", choices=("ask", "auto", "never"), default="ask", help="Approval policy for risky tools.")
    parser.add_argument(
        "--secret-env-name",
        dest="secret_env_names",
        action="append",
        default=[],
        help="Extra environment variable names to treat as secrets for trace/report redaction.",
    )
    parser.add_argument("--max-steps", type=int, default=6, help="Maximum tool/model iterations per request.")
    parser.add_argument("--max-new-tokens", type=int, default=512, help="Maximum model output tokens per step.")
    parser.add_argument("--temperature", type=float, default=0.2, help="Sampling temperature sent to Ollama.")
    parser.add_argument("--top-p", type=float, default=0.9, help="Top-p sampling value sent to Ollama.")
    return parser


def _json_event(kind, **fields):
    print(json.dumps({"type": kind, "schema_version": 1, **fields}, ensure_ascii=True), flush=True)


def _json_approval(request):
    print(f"{request['title']} {request['detail']}? [y/N] ", end="", file=sys.stderr, flush=True)
    return sys.stdin.readline().strip().lower() in {"y", "yes"}


def _delivery_line(summary):
    stat = summary['diff_stat']
    result = summary.get('commit_error') or summary.get('head_sha', 'no changes')
    return (f"delivery: {result} {summary['branch']} {stat['files']} files "
            f"+{stat['additions']} -{stat['deletions']} {summary['worktree_path']}")


def main(argv=None):
    from .skills import UnknownSkill
    parser = build_arg_parser()
    tokens = list(sys.argv[1:] if argv is None else argv)
    args = parser.parse_args(tokens)
    if args.child is not None:
        if tokens != ['--json', '--child', args.child]:
            parser.error('child mode requires only --json --child SPEC')
        from .phases.team_child import execute_child
        try:
            return execute_child(args.child)
        except (OSError, KeyError, ValueError, TypeError, RuntimeError) as exc:
            _json_event('error', error=redact_text(str(exc)))
            return 1
    if args.remove_worktree is not None:
        if tokens not in (["--remove-worktree", args.remove_worktree], ["--remove-worktree=" + args.remove_worktree]):
            parser.error("--remove-worktree must be used on its own")
        from .vcs.archive import archive_worktree
        try:
            archive, branch = archive_worktree(args.remove_worktree)
        except (ValueError, OSError, RuntimeError, KeyError) as exc:
            print(str(exc), file=sys.stderr)
            return 1
        print(f"归档：{archive}；保留分支：{branch}")
        return 0
    if args.list_plugins:
        from .plugins import PluginRegistry
        from .vcs.credentials import puffin_home

        try:
            home = puffin_home()
        except RuntimeError:
            home = None
        reg = PluginRegistry(
            Path(args.cwd or "."),
            home,
            enabled=not args.no_plugins,
            allow_repo_plugins=args.allow_repo_plugins,
            only_plugins=tuple(args.plugin or ()),
        )
        print(json.dumps(reg.report(), ensure_ascii=False, indent=2))
        return 0
    prompt = " ".join(args.prompt).strip()
    if args.team and not (args.phases or args.resume):
        parser.error("--team requires --phases")
    if args.issue is not None and (args.issue < 1 or not args.repo):
        parser.error("--issue requires a positive issue number and --repo")
    if args.follow_up is not None:
        if any(x is not None for x in (args.repo, args.cwd, args.resume, args.base)) or args.worktree:
            parser.error("--follow-up cannot be combined with --repo, --cwd, --resume, --base or --worktree")
        if len(prompt) > 2000 or (args.prompt and '--' not in tokens):
            parser.error("pass a note of at most 2000 characters after --")
        if any(x is not None and x < 1 for x in (args.max_run_steps, args.max_run_tokens)):
            parser.error("four-phase run budgets must be positive")
        from .vcs.review import run_review
        try:
            return run_review(args, prompt)
        except (ValueError, OSError, RuntimeError) as exc:
            message = redact_text(str(exc), secret_env_names=_configured_secret_names(args))
            if args.json:
                _json_event('error', error=message)
            else:
                print(message, file=sys.stderr)
            return 1
    if args.repo is not None and (args.cwd is not None or args.worktree):
        parser.error("--repo cannot be combined with --cwd or --worktree")
    if args.publish and args.repo is None:
        parser.error("--publish requires --repo")
    use_worktree = args.worktree or args.repo is not None
    resume_run = args.resume if args.resume and args.resume.startswith('run_') else None
    if resume_run and (prompt or use_worktree):
        parser.error("resuming a phase run cannot be combined with a prompt, --worktree or --repo")
    if resume_run:
        args.phases = True
    if args.sandbox == "docker" and not (use_worktree or resume_run):
        parser.error("--sandbox docker requires --worktree or --repo")
    if args.phases and not (use_worktree or resume_run):
        parser.error("--phases requires --worktree or --repo")
    if args.phases and any(x is not None and x < 1 for x in (args.max_run_steps, args.max_run_tokens)):
        parser.error("four-phase run budgets must be positive")
    if args.base is not None and not use_worktree:
        parser.error("--base requires --worktree")
    if use_worktree and (args.resume is not None or not prompt):
        parser.error("--worktree requires a one-shot prompt and cannot be combined with --resume")
    if args.json and not (prompt or resume_run):
        parser.error("--json requires a one-shot prompt")
    run_id = resume_run or (Puffin.new_run_id() if use_worktree or args.json else None)
    worktree = None
    if args.json or use_worktree or resume_run:
        try:
            if resume_run:
                from .phases.budget import exhausted_limits
                from .phases.resume import load_boundary
                worktree, record, saved_state, boundary = load_boundary(resume_run)
                from .vcs.credentials import SESSION_REQUIRED, github_session
                if (worktree.remote or '').startswith('https://github.com/') and not github_session():
                    raise ValueError(SESSION_REQUIRED)
                run_id, prompt, args.resume = resume_run, saved_state.user_request, record['session']
                saved_sandbox = record['launch'].get('sandbox', 'none')
                if any(t == '--sandbox' or t.startswith('--sandbox=') for t in tokens) and args.sandbox != saved_sandbox:
                    raise ValueError('续跑必须沿用原来的 sandbox 设置')
                args.sandbox = saved_sandbox
                for option, value in record['launch'].items():
                    setattr(args, option, value)
                limits = saved_state.phase_data['budget']
                args.max_run_steps = args.max_run_steps if args.max_run_steps is not None else limits['stepLimit']
                args.max_run_tokens = args.max_run_tokens if args.max_run_tokens is not None else limits['tokenLimit']
                problem = exhausted_limits(limits, {'steps': args.max_run_steps, 'tokens': args.max_run_tokens})
                if problem:
                    raise ValueError(problem)
            elif args.repo is not None:
                worktree = prepare_remote(args.repo, run_id, args.base, args.publish)
            elif args.worktree:
                base = "HEAD" if args.base is None else args.base
                worktree = create_worktree(args.cwd or ".", run_id, base)
            agent = build_agent(args, worktree=worktree, approval_handler=_json_approval if args.json else None)
            agent.team_size = args.team
            agent.issue_number = args.issue
            if args.phases:
                agent.phase_limits = (args.max_run_steps or 120, args.max_run_tokens or 400000)
                if resume_run:
                    agent.phase_resume = (saved_state, boundary)
                else:
                    from .phases.resume import register
                    register(agent, args, _effective_provider(args))
            if args.repo is not None:
                prompt = agent.redact_text(prompt)
            if args.json:
                store = agent.run_store
                _json_event("run_started", run_id=run_id, workspace=str(agent.root),
                            run_dir=str(store.run_dir(run_id)), trace_path=str(store.trace_path(run_id)),
                            worktree=({"path": str(worktree.path), "branch": worktree.branch,
                                       "base_sha": worktree.base_sha} if worktree else None))
                agent.ask(prompt, run_id=run_id)
                report = store.load_report(run_id)
                _json_event("run_finished", run_id=run_id, report_path=str(store.report_path(run_id)),
                            **{k: report[k] for k in ("status", "stop_reason", "final_answer", "change_summary")})
                return 0
        except UnknownSkill as exc:
            parser.error(str(exc))
        except Exception as exc:
            message = redact_text(str(exc), secret_env_names=_configured_secret_names(args))
            if args.json:
                _json_event("error", run_id=run_id, error=message)
            else:
                print(message, file=sys.stderr)
            return 1
    else:
        try:
            agent = build_agent(args)
        except UnknownSkill as exc:
            parser.error(str(exc))

    model = getattr(agent.model_client, "model", getattr(args, "model", DEFAULT_OLLAMA_MODEL))
    host = getattr(agent.model_client, "host", getattr(agent.model_client, "base_url", getattr(args, "host", DEFAULT_OLLAMA_HOST)))
    print(build_welcome(agent, model=model, host=host))

    if args.prompt or resume_run:
        # 复用已经在远程模式脱敏的任务文本。
        if prompt:
            print()
            try:
                answer = agent.ask(prompt, run_id=run_id) if worktree else agent.ask(prompt)
                print(agent.redact_text(answer) if args.repo else answer)
                if worktree:
                    summary = agent.redact_artifact(agent.change_summary)
                    print(_delivery_line(summary))
                    if agent.delivery:
                        print(summary.get("pr_url") or agent.redact_text(agent.delivery.get("reason", "")))
            except RuntimeError as exc:
                print(agent.redact_text(str(exc)) if args.repo else str(exc), file=sys.stderr)
                return 1
        return 0

    while True:
        # 交互模式：每次读取一条用户输入，交给同一个 agent，
        # 因此 session history 和 working memory 会跨轮延续。
        try:
            user_input = input("\npuffin> ").strip()
        except (EOFError, KeyboardInterrupt):
            print("")
            return 0

        if not user_input:
            continue
        if user_input in {"/exit", "/quit"}:
            return 0
        if user_input == "/help":
            print(HELP_DETAILS)
            continue
        if user_input == "/memory":
            print(agent.memory_text())
            continue
        if user_input == "/session":
            print(agent.session_path)
            continue
        if user_input == "/plugins":
            rep = agent.plugins.report()
            if not rep["discovered"]:
                print("当前未发现已安装插件（用户插件目录：~/.puffin/plugins）。")
            else:
                for p in rep["discovered"]:
                    status = "已加载" if p["loaded"] else ("未信任" if not p["trusted"] else ("已禁用" if not p["enabled"] else f"加载失败: {p['error']}"))
                    print(f"- {p['name']} v{p['version']} [{p['source']}] ({status}) — {p['description']}")
            continue
        if user_input == "/reset":
            agent.reset()
            print("session reset")
            continue

        print()
        try:
            print(agent.ask(user_input))
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
