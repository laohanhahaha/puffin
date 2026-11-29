import json

import pytest

from puffin.vcs.rounds import load_root, review_round


@pytest.fixture
def root_files(tmp_path, monkeypatch):
    home = tmp_path / 'puffin'
    monkeypatch.setenv('PUFFIN_HOME', str(home))
    remote = 'https://github.com/demo-org/sample'
    info = dict(run_id='root', branch='puffin/root', remote=remote)
    summary = dict(branch='puffin/root', remote=remote, head_sha='a'*40, pushed_at='2026-11-20T12:00:00Z', pr_number=4)
    report = dict(run_id='root', status='completed', delivery={'kind': 'pr'}, change_summary=summary,
                  phases=[{'id': s} for s in ('profile', 'plan', 'execute', 'verify')])
    def create(archived=False):
        work = home/'worktrees/root/.puffin/runs/root' if not archived else home/'archive/root/runs'
        control = home/'phase-runs/root' if not archived else home/'archive/root/control'
        work.mkdir(parents=True)
        control.mkdir(parents=True)
        (work/'report.json').write_text(json.dumps(report), encoding='utf8')
        (control/'launch.json').write_text(json.dumps({'info': info}), encoding='utf8')
    return home, report, create


@pytest.mark.parametrize('archived', [True, False])
def test_rounds_use_last_successful_push_even_after_failure(root_files, archived):
    home, _, create = root_files
    create(archived)
    root = load_root('root')
    assert root.repo == 'demo-org/sample' and root.number == 4
    with review_round(root, 'first') as first:
        assert first.record['round'] == 1 and first.record['expectedHead'] == root.head
        first.update(head='b'*40, pushedAt='2026-11-21T10:00:00Z', status='delivered')
    with pytest.raises(RuntimeError):
        with review_round(root, 'second'):
            raise RuntimeError('interrupted')
    with review_round(root, 'third') as third:
        assert third.record['round'] == 3 and third.record['expectedHead'] == 'b'*40
        assert third.record['since'] == '2026-11-21T10:00:00Z'
        third.update(status='no_new_feedback')
    records = json.loads((home/'follow-ups/root.json').read_bytes())
    assert [r['status'] for r in records] == ['delivered', 'failed', 'no_new_feedback']
    assert not (home/'follow-ups/root.lock').exists()


@pytest.mark.parametrize('bad', ['delivery','phases','remote','branch'])
def test_rejects_ineligible_root(root_files, bad):
    _, report, create = root_files
    if bad == 'delivery':
        report['delivery']['kind'] = 'local'
    elif bad == 'phases':
        report.pop('phases')
    else:
        report['change_summary'][bad] = 'other'
    create()
    with pytest.raises(ValueError, match='根 run'):
        load_root('root')


@pytest.mark.parametrize('case,reason', [('closed', 'pr_closed'), ('moved', 'pr_head_moved'),
                                         ('fork', 'pr_head_moved'), ('empty', 'no_new_feedback'), ('ready', None)])
def test_preflight_requires_open_same_repo_and_new_feedback(root_files, case, reason, monkeypatch):
    from puffin.vcs import feedback, github
    from puffin.vcs.rounds import preflight

    _, _, create = root_files
    create()
    root = load_root('root')
    remote = {'full_name': root.repo, 'owner': {'login': 'demo-org'}}
    pr = {'state': 'closed' if case == 'closed' else 'open', 'base': {'repo': remote},
          'head': {'ref': root.branch, 'repo': {'full_name': 'other/sample'} if case == 'fork' else remote,
                   'sha': 'b'*40 if case == 'moved' else root.head}}
    monkeypatch.setattr(github, 'get_pull_request', lambda *_: pr)
    def read(repo, number, *, owner, pushed_at):
        assert case in ('ready', 'empty')
        assert (repo, number, owner, pushed_at) == (root.repo, root.number, 'demo-org', root.pushed_at)
        return feedback.Feedback('', int(case == 'ready'), (), False)
    monkeypatch.setattr(feedback, 'read_feedback', read)
    stop, result = preflight(root, {'expectedHead':root.head, 'since':root.pushed_at})
    assert stop == reason
    assert (result is not None) == (case in ('ready', 'empty'))
