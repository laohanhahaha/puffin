"""Security and redaction helpers for runtime artifacts."""

import os
import re

SENSITIVE_ENV_NAME_MARKERS = ("API_KEY", "TOKEN", "SECRET", "PASSWORD")
REDACTED_VALUE = "<redacted>"


# Include obsolete credential names defensively: never forward them to tools.
VCS_CREDENTIAL_ENV = frozenset({'PUFFIN_GITHUB_OAUTH_TOKEN', 'PUFFIN_GITHUB_TOKEN', 'GITHUB_PAT', 'GH_PAT',
                                'PUFFIN_GITLAB_TOKEN', 'PUFFIN_GIT_ASKPASS_TOKEN'})


def non_vcs_env():
    """Keep GitHub publication credentials out of ordinary helper processes."""
    return {k: v for k, v in os.environ.items() if k.upper() not in VCS_CREDENTIAL_ENV}


def _normalized_secret_names(secret_env_names):
    return {str(name).upper() for name in (secret_env_names or ())}


def looks_sensitive_env_name(name):
    upper = str(name).upper()
    return upper in VCS_CREDENTIAL_ENV or any(upper == marker or upper.endswith(marker) or upper.endswith(f"_{marker}") for marker in SENSITIVE_ENV_NAME_MARKERS)


def is_secret_env_name(name, secret_env_names=None):
    upper = str(name).upper()
    return upper in _normalized_secret_names(secret_env_names) or looks_sensitive_env_name(upper)


def configured_secret_env_items(env=None, secret_env_names=None):
    env = os.environ if env is None else env
    configured_names = _normalized_secret_names(secret_env_names)
    items = [
        (name, value)
        for name, value in env.items()
        if str(name).upper() in configured_names and value
    ]
    items.sort(key=lambda item: item[0])
    return items


def detected_secret_env_items(env=None, secret_env_names=None):
    env = os.environ if env is None else env
    items = [
        (name, value)
        for name, value in env.items()
        if is_secret_env_name(name, secret_env_names=secret_env_names) and value
    ]
    items.sort(key=lambda item: item[0])
    return items


def secret_env_summary(env=None, secret_env_names=None):
    names = [name for name, _ in configured_secret_env_items(env=env, secret_env_names=secret_env_names)]
    return {
        "secret_env_count": len(names),
        "secret_env_names": names,
    }


def detected_secret_env_summary(env=None, secret_env_names=None):
    names = [name for name, _ in detected_secret_env_items(env=env, secret_env_names=secret_env_names)]
    return {
        "secret_env_count": len(names),
        "secret_env_names": names,
    }


def redact_text(text, env=None, secret_env_names=None):
    text = str(text)
    for _, value in sorted(
        detected_secret_env_items(env=env, secret_env_names=secret_env_names),
        key=lambda item: len(item[1]),
        reverse=True,
    ):
        text = text.replace(value, REDACTED_VALUE)
    return re.sub(r"(?:gh[usrp]_|github_pat_)[A-Za-z0-9_]+", REDACTED_VALUE, text)


def redact_artifact(value, key=None, env=None, secret_env_names=None):
    if key and is_secret_env_name(key, secret_env_names=secret_env_names):
        return REDACTED_VALUE
    if isinstance(value, dict):
        return {
            str(item_key): redact_artifact(item_value, key=item_key, env=env, secret_env_names=secret_env_names)
            for item_key, item_value in value.items()
        }
    if isinstance(value, list):
        return [redact_artifact(item, key=key, env=env, secret_env_names=secret_env_names) for item in value]
    if isinstance(value, tuple):
        return [redact_artifact(item, key=key, env=env, secret_env_names=secret_env_names) for item in value]
    if isinstance(value, str):
        return redact_text(value, env=env, secret_env_names=secret_env_names)
    return value


# Windows 上 cmd.exe 与多数程序启动必需的系统变量，不含用户数据，不受白名单控制。
WINDOWS_REQUIRED_SHELL_ENV = ("SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR")
WINDOWS_ADDITIONAL_SHELL_ENV = (
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERNAME",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "SYSTEMDRIVE",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "PUBLIC",
)


def shell_env(env=None, allowlist=(), root=".", platform=None):
    env = os.environ if env is None else env
    allowlist = tuple(k for k in allowlist if str(k).upper() not in VCS_CREDENTIAL_ENV)
    platform = os.name if platform is None else platform
    if platform != "nt":
        filtered = {
            name: env[name]
            for name in allowlist
            if name in env
        }
        filtered["PWD"] = str(root)
        if "PATH" not in filtered and env.get("PATH"):
            filtered["PATH"] = env["PATH"]
        return filtered

    upper_env = {str(name).upper(): value for name, value in env.items()}
    filtered = {
        str(name).upper(): upper_env[str(name).upper()]
        for name in allowlist
        if str(name).upper() in upper_env
    }
    if "PATH" not in filtered and "PATH" in upper_env:
        filtered["PATH"] = upper_env["PATH"]
    for name in (*WINDOWS_REQUIRED_SHELL_ENV, *WINDOWS_ADDITIONAL_SHELL_ENV):
        if name in upper_env:
            filtered.setdefault(name, upper_env[name])
    if "HOME" not in filtered and "USERPROFILE" in upper_env:
        filtered["HOME"] = upper_env["USERPROFILE"]
    filtered["PWD"] = str(root)
    return filtered
