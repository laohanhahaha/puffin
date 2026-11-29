from puffin import security as security_module
from puffin.security import (
    REDACTED_VALUE,
    detected_secret_env_items,
    looks_sensitive_env_name,
    redact_artifact,
    shell_env,
)


def test_sensitive_env_name_detection_matches_runtime_policy():
    assert looks_sensitive_env_name("OPENAI_API_KEY")
    assert looks_sensitive_env_name("SERVICE_TOKEN")
    assert looks_sensitive_env_name("PASSWORD")
    assert not looks_sensitive_env_name("PATH")


def test_detected_secret_env_items_include_configured_and_sensitive_names():
    env = {
        "PATH": "/bin",
        "CUSTOM_SECRET_NAME": "custom-value",
        "OPENAI_API_KEY": "api-value",
    }

    items = detected_secret_env_items(env=env, secret_env_names={"CUSTOM_SECRET_NAME"})

    assert items == [("CUSTOM_SECRET_NAME", "custom-value"), ("OPENAI_API_KEY", "api-value")]


def test_redact_artifact_recurses_through_values_and_secret_keys():
    artifact = {
        "OPENAI_API_KEY": "api-value",
        "payload": ["api-value", {"nested": "custom-value"}],
    }

    redacted = redact_artifact(
        artifact,
        env={"OPENAI_API_KEY": "api-value", "CUSTOM_SECRET_NAME": "custom-value"},
        secret_env_names={"CUSTOM_SECRET_NAME"},
    )

    assert redacted["OPENAI_API_KEY"] == REDACTED_VALUE
    assert redacted["payload"] == [REDACTED_VALUE, {"nested": REDACTED_VALUE}]


def test_shell_env_uses_allowlist_and_sets_pwd_with_path_fallback(tmp_path):
    env = {"PATH": "/usr/bin", "HOME": "/home/user", "SECRET": "nope"}

    filtered = shell_env(env=env, allowlist=("HOME",), root=tmp_path)

    assert filtered == {"HOME": "/home/user", "PWD": str(tmp_path), "PATH": "/usr/bin"}


def test_shell_env_keeps_windows_system_vars_but_still_drops_secrets(tmp_path):
    env = {
        "Path": "C:\\Windows",
        "SystemRoot": "C:\\Windows",
        "ComSpec": "C:\\Windows\\system32\\cmd.exe",
        "PATHEXT": ".COM;.EXE",
        "windir": "C:\\Windows",
        "OPENAI_API_KEY": "nope",
        "PUFFIN_GITHUB_OAUTH_TOKEN": "never",
        "PUFFIN_SERVICE_API_KEY": "never",
    }

    filtered = shell_env(env=env, allowlist=("PATH",), root=tmp_path, platform="nt")

    assert filtered["SYSTEMROOT"] == "C:\\Windows"
    assert filtered["COMSPEC"] == "C:\\Windows\\system32\\cmd.exe"
    assert filtered["PATHEXT"] == ".COM;.EXE"
    assert filtered["WINDIR"] == "C:\\Windows"
    assert "nope" not in filtered.values()
    assert "never" not in filtered.values()


def test_shell_env_includes_windows_user_vars_and_home_fallback(tmp_path):
    additional_vars = security_module.WINDOWS_ADDITIONAL_SHELL_ENV
    env = {name.lower(): f"value-{name}" for name in additional_vars}
    env["UserProfile"] = "C:\\Users\\alice"
    env["APPDATA"] = "C:\\Users\\alice\\AppData\\Roaming"
    env["Path"] = "C:\\Windows"
    env["SystemRoot"] = "C:\\Windows"

    filtered = shell_env(env=env, allowlist=("HOME", "PATH"), root=tmp_path, platform="nt")

    assert filtered["USERPROFILE"] == "C:\\Users\\alice"
    assert filtered["APPDATA"] == "C:\\Users\\alice\\AppData\\Roaming"
    assert filtered["HOME"] == filtered["USERPROFILE"]
    assert filtered["PATH"] == "C:\\Windows"
    expected = {name: f"value-{name}" for name in additional_vars}
    expected.update({"USERPROFILE": "C:\\Users\\alice", "APPDATA": "C:\\Users\\alice\\AppData\\Roaming"})
    assert all(filtered[name] == value for name, value in expected.items())


def test_shell_env_preserves_explicit_home(tmp_path):
    env = {"home": "D:\\custom-home", "UserProfile": "C:\\Users\\alice"}

    filtered = shell_env(env=env, allowlist=("HOME",), root=tmp_path, platform="nt")

    assert filtered["HOME"] == "D:\\custom-home"


def test_windows_shell_env_names_are_not_sensitive():
    names = (*security_module.WINDOWS_REQUIRED_SHELL_ENV, *security_module.WINDOWS_ADDITIONAL_SHELL_ENV)

    assert all(not security_module.looks_sensitive_env_name(name) for name in names)


def test_shell_env_does_not_add_windows_vars_on_posix(tmp_path):
    env = {
        "PATH": "/usr/bin",
        "SystemRoot": "C:\\Windows",
        "ComSpec": "cmd.exe",
        "UserProfile": "C:\\Users\\alice",
        "APPDATA": "C:\\Users\\alice\\AppData\\Roaming",
    }

    filtered = shell_env(env=env, allowlist=(), root=tmp_path, platform="posix")

    assert filtered == {"PWD": str(tmp_path), "PATH": "/usr/bin"}


def test_rotated_github_credentials_are_redacted_without_their_env_value():
    for prefix in ('ghu_', 'ghs_', 'ghr_', 'ghp_', 'github_pat_'):
        assert redact_artifact(['Bearer ' + prefix + 'fixture123'], env={}) == ['Bearer ' + REDACTED_VALUE]


def test_project_env_cannot_replace_gateway_session(tmp_path, monkeypatch):
    import os

    from puffin.config import load_project_env

    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'session')
    monkeypatch.setenv('PUFFIN_GITHUB_READ_ONLY', '1')
    monkeypatch.delenv('PUFFIN_GITLAB_TOKEN', raising=False)
    (tmp_path / '.env').write_text('PUFFIN_GITHUB_OAUTH_TOKEN=override\nPUFFIN_GITHUB_READ_ONLY=0\n'
                                   'PUFFIN_GITLAB_TOKEN=fixture\n', encoding='utf-8')
    assert load_project_env(tmp_path) == {'PUFFIN_GITLAB_TOKEN': 'fixture'}
    assert os.environ['PUFFIN_GITHUB_OAUTH_TOKEN'] == 'session'
    assert os.environ['PUFFIN_GITHUB_READ_ONLY'] == '1'
