import os
from pathlib import Path

import pytest

from puffin import FakeModelClient, cli

from .conftest import git, make_agent


def test_cli_worktree_uses_requested_base_source_env_and_run_id(repo, monkeypatch, capsys):
    base = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'commit', '--allow-empty', '-qm', 'later')
    head = git(repo, 'rev-parse', 'HEAD')
    (repo / '.env').write_text('P0_SAMPLE_SETTING=source_value\n', encoding='utf-8')
    monkeypatch.delenv('P0_SAMPLE_SETTING', raising=False)
    (repo / 'example.txt').write_bytes(b'dirty\n')
    before = git(repo, 'status', '--porcelain')
    monkeypatch.setattr(cli, '_build_model_client', lambda args: FakeModelClient(['<final>done</final>']))
    assert cli.main(['--worktree', '--cwd', str(repo), '--base', base, 'task']) == 0
    assert os.environ['P0_SAMPLE_SETTING'] == 'source_value'
    path, = (Path(os.environ['PUFFIN_HOME']) / 'worktrees').iterdir()
    assert (path / '.puffin/runs' / path.name / 'report.json').is_file()
    assert git(path, 'branch', '--show-current') == 'puffin/' + path.name
    assert git(path, 'rev-parse', 'HEAD') == base and not (path / '.env').exists()
    assert git(repo, 'rev-parse', 'HEAD') == head and git(repo, 'branch', '--show-current') == 'main'
    assert git(repo, 'status', '--porcelain') == before and (repo / 'example.txt').read_bytes() == b'dirty\n'
    assert 'uncommitted' in capsys.readouterr().err


@pytest.mark.parametrize('case', ['nonrepo', 'unborn', 'bad-base'])
def test_invalid_source_leaves_no_worktree(repo, tmp_path, case):
    from puffin.vcs.worktree import create_worktree
    source = repo if case == 'bad-base' else tmp_path / 'empty'
    source.mkdir(exist_ok=True)
    if case == 'unborn':
        git(source, 'init', '-q')
    with pytest.raises(RuntimeError, match='git'):
        create_worktree(source, 'example', base='unknown' if case == 'bad-base' else 'HEAD')
    assert not Path(os.environ['PUFFIN_HOME']).exists()
    if case != 'nonrepo':
        assert not git(source, 'branch', '--list', 'puffin/*')


def test_invalid_run_id_rejected_before_artifacts(repo):
    agent = make_agent(repo)
    for invalid in ('', '../escape', 'a/b', 'a\\b', 'has space', 'x\n'):
        with pytest.raises(ValueError, match='run_id'):
            agent.ask('task', run_id=invalid)
    assert not list((repo / '.puffin/runs').iterdir())


@pytest.mark.parametrize('args', [['--worktree'], ['--base','HEAD','task'], ['--worktree','--resume','latest','task']])
def test_worktree_argument_constraints(args):
    with pytest.raises(SystemExit) as exc:
        cli.main(args)
    assert exc.value.code == 2


def test_runner_git_uses_private_empty_hooks_directory(repo, monkeypatch):
    import subprocess

    from puffin.vcs.worktree import create_worktree, remove_worktree
    real = subprocess.run
    observed = []

    def record(argv, **kwargs):
        hookarg, = [part for part in argv if part.startswith('core.hooksPath=')]
        directory = Path(hookarg.split('=', 1)[1])
        assert directory.is_dir() and not list(directory.iterdir())
        assert kwargs['env']['GIT_TERMINAL_PROMPT'] == '0' and kwargs['timeout'] > 0
        observed.append(argv)
        return real(argv, **kwargs)

    monkeypatch.setattr(subprocess, 'run', record)
    info = create_worktree(repo, 'hook-check')
    remove_worktree(info)
    assert any('add' in argv for argv in observed) and any('remove' in argv for argv in observed)
