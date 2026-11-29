import json
import subprocess

import pytest

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext


@pytest.fixture(autouse=True)
def isolated_env(tmp_path, monkeypatch):
    config = tmp_path / 'global.gitconfig'
    config.touch()
    monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(config))
    monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))


def git(repo, *args):
    return subprocess.check_output(['git', '-c', 'core.quotepath=false', *args], cwd=repo).decode('utf-8').strip()


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / '样例 repo'
    root.mkdir()
    git(root, 'init', '-q', '-b', 'main')
    git(root, 'config', 'core.autocrlf', 'false')
    git(root, 'config', 'user.name', 'Test Runner')
    git(root, 'config', 'user.email', 'test@example.invalid')
    (root / 'example.txt').write_bytes(b'old\nsecond\n')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'base')
    return root


def make_agent(root, outputs=(), **options):
    return Puffin(model_client=FakeModelClient(list(outputs)), workspace=WorkspaceContext.build(root),
                session_store=SessionStore(root / '.puffin/sessions'), **options)


def trace(agent):
    return [json.loads(line) for line in (agent.current_run_dir / 'trace.jsonl').read_text(encoding='utf-8').splitlines()]
