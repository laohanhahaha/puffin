import os
import subprocess

import pytest

from puffin.vcs.worktree import create_worktree

from .conftest import git, make_agent, trace

WRITE = '<tool>{"name":"write_file","args":{"path":"new.txt","content":"new"}}</tool>'
FINAL = '<final>done</final>'


def build_run(repo, outputs, **options):
    info = create_worktree(repo, 'r1')
    agent = make_agent(info.path, outputs, approval_policy='auto', worktree=info, **options)
    return info, agent


@pytest.mark.parametrize('status,outputs,steps', [('completed', [WRITE, FINAL], 3), ('stopped', [WRITE, WRITE], 1), ('failed', [WRITE], 3)])
def test_all_exits_commit_redacted_message_before_finish(repo, monkeypatch, status, outputs, steps):
    monkeypatch.setenv('FIXTURE_API_KEY', 'private-fixture-value')
    info, agent = build_run(repo, outputs, max_steps=steps)
    (info.path / '.puffin/project.json').write_text('{}')
    if status == 'failed':
        with pytest.raises(RuntimeError, match='model'):
            agent.ask('private-fixture-value task', run_id='r1')
    else:
        agent.ask('private-fixture-value task', run_id='r1')
    events = trace(agent)
    assert [e['event'] for e in events[-2:]] == ['worktree_commit', 'run_finished']
    assert events[-2]['status'] == 'committed' and events[-1]['status'] == status
    assert events[-2]['head_sha'] == git(repo, 'rev-parse', info.branch)
    assert (events[-2]['files'], events[-2]['additions'], events[-2]['deletions']) == (2, 2, 0)
    assert set(git(info.path, 'diff', '--name-only', 'HEAD~', 'HEAD').splitlines()) == {'.puffin/project.json', 'new.txt'}
    message = git(info.path, 'log', '-1', '--format=%B')
    assert message.startswith('puffin: <redacted> task') and message.endswith('Puffin-Run-Id: r1')
    assert status in message and 'private-fixture-value' not in message


@pytest.mark.parametrize('source', ['fallback', 'config'])
def test_commit_identity_and_hooks(repo, source):
    if source == 'fallback':
        for key in ('user.name', 'user.email'):
            git(repo, 'config', '--unset', key)
    info, agent = build_run(repo, [WRITE, FINAL])
    hook = repo / '.git/hooks/prepare-commit-msg'
    hook.write_bytes(b'#!/bin/sh\nexit 1\n')
    hook.chmod(0o755)
    agent.ask('task', run_id='r1')
    expected = 'puffin <puffin@localhost>' if source == 'fallback' else 'Test Runner <test@example.invalid>'
    assert git(info.path, 'log', '-1', '--format=%an <%ae>') == expected
    assert agent.change_summary['author_source'] == source


def test_no_changes_and_delegate_do_not_commit(repo):
    info, agent = build_run(repo, [FINAL, FINAL])
    (info.path / 'pending').write_text('parent')
    assert 'done' in agent.spawn_delegate({'task':'read'})
    assert git(repo, 'rev-parse', info.branch) == info.base_sha
    (info.path / 'pending').unlink()
    agent.ask('task', run_id='r1')
    event = trace(agent)[-2]
    assert event['event'] == 'worktree_commit' and event['status'] == 'no_changes'
    assert git(repo, 'rev-parse', info.branch) == info.base_sha


def test_commit_error_still_finishes_and_persists_report(repo, monkeypatch):
    info, agent = build_run(repo, [WRITE, FINAL])
    real = subprocess.run

    def fail_commit(argv, **kw):
        if isinstance(argv, list) and 'commit' in argv:
            return subprocess.CompletedProcess(argv, 1, b'', b'signing failed')
        return real(argv, **kw)

    monkeypatch.setattr(subprocess, 'run', fail_commit)
    assert agent.ask('task', run_id='r1') == 'done'
    assert 'signing failed' in agent.change_summary['commit_error']
    assert trace(agent)[-2]['status'] == 'failed' and trace(agent)[-1]['event'] == 'run_finished'
    report = agent.run_store.load_report('r1')
    assert report['status'] == 'completed'
    assert 'signing failed' in report['change_summary']['commit_error']
    assert 'head_sha' not in report['change_summary']


@pytest.mark.skipif(os.name != 'nt', reason='Git for Windows autocrlf checkout')
def test_autocrlf_patch_commits_one_line(repo):
    git(repo, 'config', 'core.autocrlf', 'true')
    patch = '<tool>{"name":"patch_file","args":{"path":"example.txt","old_text":"old","new_text":"new"}}</tool>'
    info, agent = build_run(repo, [patch, FINAL])
    assert b'\r\n' in (info.path / 'example.txt').read_bytes()
    agent.ask('one line', run_id='r1')
    assert git(info.path, 'diff', '--numstat', info.base_sha, 'HEAD') == '1\t1\texample.txt'


def test_commit_identity_matches_recorded_source_with_inherited_author(repo, monkeypatch):
    for key, value in {'GIT_AUTHOR_NAME':'Inherited', 'GIT_AUTHOR_EMAIL':'env@example.invalid',
                       'GIT_COMMITTER_NAME':'Inherited', 'GIT_COMMITTER_EMAIL':'env@example.invalid'}.items():
        monkeypatch.setenv(key, value)
    info, agent = build_run(repo, [WRITE, FINAL])
    agent.ask('task', run_id='r1')
    assert agent.change_summary['author_source'] == 'config'
    assert git(info.path, 'log','-1','--format=%an <%ae> %cn <%ce>') == (
        'Test Runner <test@example.invalid> Test Runner <test@example.invalid>')
