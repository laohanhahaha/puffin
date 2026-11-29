import base64
import os
import shlex
import subprocess
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext
from puffin.vcs.credentials import remote_git
from puffin.vcs.git import GitError, git


def test_401_uses_askpass_from_clean_shell(tmp_path, monkeypatch, capsys):
    token = uuid.uuid4().hex
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', token)
    seen = []

    class Auth(BaseHTTPRequestHandler):
        def do_GET(self):
            header = self.headers.get('Authorization')
            seen.append(header)
            self.send_response(403 if header else 401)
            self.send_header('WWW-Authenticate', 'Basic realm="fixture"')
            self.end_headers()

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Auth) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with remote_git(), pytest.raises(GitError) as error:
                git(tmp_path, 'ls-remote', f'http://127.0.0.1:{server.server_port}/test')
        finally:
            server.shutdown()
            worker.join()
    assert seen == [None, 'Basic ' + base64.b64encode(f'x-access-token:{token}'.encode()).decode()]
    helper = (Path(os.environ['PUFFIN_HOME']) / 'bin/git-askpass.sh').read_bytes()
    assert helper.startswith(b'#!/bin/sh\n') and b'\r' not in helper and token.encode() not in helper
    assert token not in str(error.value) + ''.join(capsys.readouterr())


def test_git_credentials_scoped_to_runner_remote(tmp_path, monkeypatch):
    token = uuid.uuid4().hex
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', token)
    monkeypatch.setenv('SSH_ASKPASS', 'untrusted')
    captured = []

    def capture(argv, *, env, **kwargs):
        captured.append((argv, env))
        return subprocess.CompletedProcess(argv, 0, b'', b'')

    monkeypatch.setattr(subprocess, 'run', capture)
    with remote_git():
        for cmd in ('clone', 'fetch', 'ls-remote', 'worktree', 'diff', 'push'):
            git(tmp_path, cmd)
    git(tmp_path, 'status')
    for argv, env in captured:
        overrides = [argv[i+1] for i, arg in enumerate(argv) if arg == '-c']
        assert 'credential.helper=' in overrides and any(v.startswith('core.hooksPath=') for v in overrides)
        assert token not in ' '.join(argv)
        assert env['GIT_TERMINAL_PROMPT'] == '0' and env['GCM_INTERACTIVE'] == 'never'
        assert 'PUFFIN_GITHUB_OAUTH_TOKEN' not in env and 'SSH_ASKPASS' not in env
    assert all(env['PUFFIN_GIT_ASKPASS_TOKEN'] == token for _, env in captured[:-1])
    assert 'PUFFIN_GIT_ASKPASS_TOKEN' not in captured[-1][1]


def agent(tmp_path, **kw):
    return Puffin(FakeModelClient([]), WorkspaceContext.build(tmp_path), SessionStore(tmp_path / '.puffin/sessions'), **kw)


@pytest.mark.parametrize('name', ['PUFFIN_GITHUB_OAUTH_TOKEN', 'puffin_github_oauth_token', 'PUFFIN_GITHUB_TOKEN', 'puffin_github_token', 'Puffin_Git_AskPass_Token'])
def test_token_allowlist_rejected(tmp_path, name):
    with pytest.raises(ValueError, match='shell_env_allowlist'):
        agent(tmp_path, shell_env_allowlist=['PATH', name])


@pytest.mark.parametrize('prefix', ['ghu_', 'ghs_'])
def test_model_shell_environment_excludes_credentials(tmp_path, monkeypatch, prefix):
    token = prefix + uuid.uuid4().hex
    for name in ('PUFFIN_GITHUB_OAUTH_TOKEN', 'PUFFIN_GITHUB_TOKEN', 'PUFFIN_GIT_ASKPASS_TOKEN'):
        monkeypatch.setenv(name, token)
    argv = [sys.executable, '-c', 'import os,json;print(json.dumps(dict(os.environ)))']
    cmd = subprocess.list2cmdline(argv) if os.name == 'nt' else shlex.join(argv)
    output = agent(tmp_path, approval_policy='auto').run_tool('run_shell', {'command': cmd})
    assert 'PATH' in output and token not in output
    assert 'PUFFIN_GITHUB_OAUTH_TOKEN' not in output and 'PUFFIN_GITHUB_TOKEN' not in output and 'PUFFIN_GIT_ASKPASS_TOKEN' not in output


@pytest.mark.parametrize('prefix', ['ghu_', 'ghs_'])
def test_remote_text_cli_keeps_secret_out_of_all_artifacts(remote_repo, monkeypatch, tmp_path, capsys, prefix):
    from puffin import cli
    token = prefix + uuid.uuid4().hex
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', token)
    script = tmp_path / 'text-model.json'
    script.write_text('["<final>done</final>"]')
    assert cli.main(['--repo', remote_repo[0], '--provider', 'scripted', '--script', str(script),
                     '--approval', 'never', '--', 'text ' + token]) == 0
    assert token not in ''.join(capsys.readouterr())
    files = Path(os.environ['PUFFIN_HOME']).rglob('*')
    assert all(token.encode() not in path.read_bytes() for path in files if path.is_file())


def test_snapshot_and_search_children_do_not_inherit_credentials(tmp_path, monkeypatch):
    from puffin import tools
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', uuid.uuid4().hex)
    monkeypatch.setenv('PUFFIN_GIT_ASKPASS_TOKEN', uuid.uuid4().hex)
    child_env = []
    run = subprocess.run
    def capture(argv, **options):
        child_env.append(options.get('env', os.environ))
        return run(argv, **options)
    monkeypatch.setattr(subprocess, 'run', capture)
    git(tmp_path, 'init', '-b', 'main')
    instance = agent(tmp_path, approval_policy='auto')
    monkeypatch.setattr(tools.shutil, 'which', lambda name: None)
    instance.run_tool('search', {'pattern':'example'})
    assert len(child_env) >= 5
    assert all('PUFFIN_GITHUB_OAUTH_TOKEN' not in env and 'PUFFIN_GIT_ASKPASS_TOKEN' not in env for env in child_env)
