import json

import pytest

from puffin import cli
from puffin.vcs.archive import archive_worktree
from puffin.vcs.credentials import puffin_home
from puffin.vcs.git import git_text
from puffin.vcs.worktree import create_worktree


def test_archive_finished_run_verifies_copy_and_keeps_branch(repo):
    info = create_worktree(repo, 'run_archive')
    folder = info.path / '.puffin' / 'runs' / info.run_id
    folder.mkdir(parents=True)
    (folder / 'report.json').write_text(json.dumps(dict(run_id=info.run_id,status='completed')))
    (folder / 'trace.jsonl').write_bytes(b'one\r\ntwo\n')
    expected = {p.name:p.read_bytes() for p in folder.iterdir()}
    control = puffin_home() / 'phase-runs' / info.run_id
    control.mkdir(parents=True)
    (control / 'boundary.json').write_text(json.dumps(dict(state=dict(run_id=info.run_id,status='completed'))))
    assert cli.main(['--remove-worktree',info.run_id]) == 0
    archive = puffin_home() / 'archive' / info.run_id
    assert {p.name:p.read_bytes() for p in (archive/'runs').iterdir()} == expected
    assert (archive/'control/boundary.json').exists() and not control.exists()
    assert not info.path.exists() and git_text(repo,'rev-parse',info.branch) == info.base_sha
    with pytest.raises(ValueError,match='已有归档'):
        archive_worktree(info.run_id)


@pytest.mark.parametrize('run_id', ['..', 'a/b', 'a\\b'])
def test_archive_refuses_invalid_ids(run_id):
    with pytest.raises(ValueError):
        archive_worktree(run_id)


def test_archive_requires_finished_nonresumable_run(repo):
    info = create_worktree(repo,'run_hold')
    with pytest.raises(ValueError,match='最终报告'):
        archive_worktree(info.run_id)
    folder = info.path / '.puffin/runs' / info.run_id
    folder.mkdir(parents=True)
    (folder/'report.json').write_text(json.dumps(dict(run_id=info.run_id,status='stopped',stop_reason='run_budget_exhausted')))
    control = puffin_home() / 'phase-runs' / info.run_id
    control.mkdir(parents=True)
    (control/'boundary.json').write_text(json.dumps(dict(state=dict(run_id=info.run_id,status='stopped',stop_reason='run_budget_exhausted'))))
    with pytest.raises(ValueError,match='可续跑'):
        archive_worktree(info.run_id)
    assert info.path.exists() and not (puffin_home()/'archive'/info.run_id).exists()
    with pytest.raises(SystemExit):
        cli.main(['--remove-worktree',info.run_id,'--json'])
