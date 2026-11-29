import json
from pathlib import Path

from puffin.vcs.worktree import WorktreeInfo, remove_worktree

from .conftest import git


def test_scripted_delivery_lifecycle_in_unicode_path(tmp_path):
    from .demo import run_demo
    root = tmp_path / '中文 demo'
    result = run_demo(root)
    start, finish = map(json.loads, result['stdout'].splitlines())
    summary = finish['change_summary']
    info = WorktreeInfo(root / 'repo', Path(start['workspace']), summary['branch'], summary['base_sha'], start['run_id'])
    assert Path(finish['report_path']).is_file() and summary['author_source'] == 'fallback'
    assert summary['diff_stat'] == {'files': 2, 'additions': 2, 'deletions': 1}
    remove_worktree(info)
    assert not info.path.exists() and info.path.as_posix() not in git(info.source, 'worktree','list','--porcelain')
    assert git(info.source, 'rev-parse', info.branch) == summary['head_sha']
    assert git(info.source, 'status','--porcelain') == ''
