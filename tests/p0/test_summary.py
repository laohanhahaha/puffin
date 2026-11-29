import json

from .conftest import git, make_agent
from .test_delivery import FINAL, build_run


def test_summary_matches_git_and_redacts_diff(repo, monkeypatch):
    secret = 'fixture-not-for-report'
    monkeypatch.setenv('P0_FIXTURE_TOKEN', secret)
    (repo / 'remove').write_bytes(b'gone\n')
    git(repo, 'add', 'remove')
    git(repo, 'commit', '-qm', 'delete fixture')
    git(repo, 'config', 'diff.noprefix', 'true')
    info, agent = build_run(repo, [FINAL])
    path = info.path
    (path / 'remove').unlink()
    (path / 'example.txt').write_bytes(b'new\nsecond\n')
    (path / 'tests').mkdir()
    (path / 'tests/中文.py').write_bytes(('你好\n' + secret + '\n').encode())
    (path / 'data.bin').write_bytes(b'\0\xff')
    agent.ask('deliver', run_id=info.run_id)
    report = agent.run_store.load_report(info.run_id)
    summary = report['change_summary']
    head = git(path, 'rev-parse', 'HEAD')
    assert summary['base_sha'] == info.base_sha and summary['head_sha'] == head
    assert summary['branch'] == git(path, 'branch', '--show-current') and summary['worktree_path'] == str(path)
    assert summary['author_source'] == 'config' and summary['commit_message'] == git(path, 'log', '-1', '--format=%B')
    files = {f['path']: f for f in summary['changed_files']}
    for line in git(path, 'diff', '--numstat', info.base_sha, head).splitlines():
        a, d, name = line.split('\t')
        assert (files[name]['additions'], files[name]['deletions']) == tuple(0 if n == '-' else int(n) for n in (a,d))
    assert summary['diff_stat'] == {'files':4,'additions':3,'deletions':2}
    assert files['remove']['status'] == 'D' and files['data.bin']['status'] == 'A'
    assert files['data.bin']['binary'] and files['data.bin']['hunks'] == []
    assert files['tests/中文.py']['isTest'] and '你好' in str(files['tests/中文.py']['hunks'])
    f = files['example.txt']
    assert f['status'] == 'M' and f['isDoc'] and not f['isTest']
    assert f['hunks'] == [{'header':'@@ -1,2 +1,2 @@','lines':[
        {'kind':'-','text':'old','old':1},{'kind':'+','text':'new','new':1},
        {'kind':' ','text':'second','old':2,'new':2}]}]
    assert secret not in json.dumps(report) and '<redacted>' in str(files['tests/中文.py']['hunks'])
    assert not {'remote','pr_url','pr_number','pushed_at'}.intersection(summary)


def test_summary_hunk_budget_retains_all_file_counts(repo):
    info, agent = build_run(repo, [FINAL])
    (info.path / 'a').write_bytes(b'x\n' * 2000)
    (info.path / 'b').write_bytes(b'y\n')
    agent.ask('deliver', run_id=info.run_id)
    summary = agent.run_store.load_report(info.run_id)['change_summary']
    a,b = summary['changed_files']
    assert len(a['hunks'][0]['lines']) == 2000 and b['hunks'] == []
    assert summary['hunks_truncated'] and summary['diff_stat']['additions'] == 2001


def test_file_roles_follow_frontend_rules():
    from puffin.vcs.git import file_roles
    for name in ('tests/x', 'a/test/x', 'test_alpha.py', 'src/alpha_test.py', 'a.test.ts', 'a.spec.js'):
        assert file_roles(name) == (True, False)
    for name in ('notes.md', 'a.rst', 'b.txt', 'docs/file', 'x/README.zh'):
        assert file_roles(name) == (False, True)
    assert file_roles('src/contest.py') == (False, False)


def test_empty_delivery_omits_optional_fields(repo):
    info, agent = build_run(repo, [FINAL])
    agent.ask('done', run_id=info.run_id)
    summary = agent.run_store.load_report(info.run_id)['change_summary']
    assert summary['changed_files'] == [] and summary['diff_stat']['files'] == 0
    assert 'head_sha' not in summary and 'commit_message' not in summary


def test_normal_run_preserves_git_state_and_reports_null(repo):
    (repo / '.gitignore').write_bytes(b'.puffin/\n')
    before = git(repo, 'status', '--porcelain'), git(repo, 'branch', '--list'), git(repo, 'worktree','list')
    agent = make_agent(repo, [FINAL])
    agent.ask('normal')
    assert agent.run_store.load_report(agent.current_task_state.run_id)['change_summary'] is None
    assert before == (git(repo, 'status', '--porcelain'), git(repo,'branch','--list'), git(repo,'worktree','list'))
