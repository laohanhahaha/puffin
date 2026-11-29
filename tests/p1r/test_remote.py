import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from puffin import cli
from puffin.vcs.git import GitError, git, git_text
from puffin.vcs.remote import cache_lock, prepare_remote, repository


@pytest.mark.parametrize('suffix', ['', '/', '.git', '.git/'])
def test_normalize_github_url(suffix):
    assert repository('https://github.com/owner-2/sample.a_b' + suffix) == ('owner-2', 'sample.a_b')


@pytest.mark.parametrize('url', ['http://github.com/a/b', 'https://example.com/a/b', 'https://user:pass@github.com/a/b',
                                 'https://github.com/a/b?q', 'https://github.com/a/b#x', 'https://github.com/a/..',
                                 'https://github.com/a/.', 'https://github.com/a', 'https://github.com/a/x/y'])
def test_reject_invalid_url(url):
    with pytest.raises(ValueError):
        repository(url)


@pytest.mark.parametrize('args', [['--repo', 'a', '--cwd', '.'], ['--worktree', '--repo', 'a'], ['--publish']])
def test_remote_cli_constraints(args):
    with pytest.raises(SystemExit) as err:
        cli.main([*args, 'task'])
    assert err.value.code == 2


def test_partial_cache_reuse_fetch_and_default_branch(remote_repo, tmp_path):
    url, bare, sha = remote_repo
    a = prepare_remote(url + '.git/', 'one')
    assert a.source == Path(os.environ['PUFFIN_HOME']) / 'repos/github.com/demo-org/sample.git'
    assert git_text(a.source, 'config', '--get', 'remote.origin.url') == a.remote == url
    assert git_text(a.source, 'config', '--get', 'remote.origin.partialclonefilter') == 'blob:none'
    assert a.base == 'trunk' and a.base_sha == sha
    (a.source / 'reuse-proof').touch()
    seed = tmp_path / 'seed'
    git(seed, 'commit', '--allow-empty', '-m', 'next', config=('user.name=fixture', 'user.email=f@example.invalid'))
    git(seed, 'push', bare.as_uri(), 'trunk')
    b = prepare_remote(url, 'two', 'trunk')
    assert (b.source / 'reuse-proof').exists()
    assert b.base_sha == git_text(a.source, 'rev-parse', 'refs/remotes/origin/trunk') != sha
    assert git_text(b.path, 'branch', '--show-current') == b.branch == 'puffin/two'
    assert git_text(a.path, 'rev-parse', 'HEAD') == sha


def test_missing_remote_branch_leaves_no_cache(remote_repo):
    url, _, _ = remote_repo
    with pytest.raises(GitError):
        prepare_remote(url, 'missing', 'missing-branch')
    assert not (Path(os.environ['PUFFIN_HOME']) / 'repos/github.com/demo-org/sample.git').exists()
    info = prepare_remote(url, 'retry', 'trunk')
    assert git_text(info.source, 'for-each-ref', '--format=%(refname)', 'refs/heads') == 'refs/heads/puffin/retry'


def test_two_processes_share_cache(remote_repo):
    url, _, sha = remote_repo
    code = 'from puffin.vcs.remote import prepare_remote; import sys; print(prepare_remote(*sys.argv[1:]).base_sha)'
    children = [subprocess.Popen([sys.executable, '-c', code, url, run], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                for run in ('first', 'second')]
    for child in children:
        stdout, stderr = child.communicate(timeout=60)
        assert child.returncode == 0, stderr
        assert stdout.decode().strip() == sha


def test_cache_lock_timeout_keeps_holder(tmp_path):
    lock = tmp_path / 'held.lock'
    with cache_lock(lock):
        with pytest.raises(GitError, match='超时'):
            with cache_lock(lock, .05):
                pytest.fail('second writer acquired lock')
        assert lock.exists()
    assert not lock.exists()


def test_existing_cache_lock_reports_owner_without_removing_it(tmp_path):
    path = tmp_path / 'repo.lock'
    record = {'pid': os.getpid(), 'created_at': '2026-11-21T12:00:00+00:00', 'run_id': 'run_a'}
    path.write_text(json.dumps(record), encoding='utf-8')
    with pytest.raises(GitError) as error:
        with cache_lock(path, timeout=0):
            pytest.fail('lock must remain held')
    for expected in [str(os.getpid()), '存活', record['created_at'], str(path)]:
        assert expected in str(error.value)
    assert json.loads(path.read_bytes()) == record


def test_cache_lock_writes_current_run(tmp_path):
    path = tmp_path / 'repo.lock'
    with cache_lock(path, run_id='run_a'):
        record = json.loads(path.read_bytes())
        assert record['pid'] == os.getpid() and record['run_id'] == 'run_a'
        assert record['created_at'].endswith('+00:00')
    assert not path.exists()


def test_remote_cli_creates_worktree(remote_repo, capsys, tmp_path):
    url, _, sha = remote_repo
    script = tmp_path / 'model.json'
    script.write_text(json.dumps(['<final>ok</final>']))
    assert cli.main(['--json', '--repo', url, '--provider', 'scripted', '--script', str(script), '--', 'task']) == 0
    start, finish = map(json.loads, capsys.readouterr().out.splitlines())
    assert start['worktree']['base_sha'] == sha and finish['status'] == 'completed'
