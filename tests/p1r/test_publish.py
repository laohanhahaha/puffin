import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from puffin.vcs.credentials import remote_git
from puffin.vcs.git import GitError, git, git_text
from puffin.vcs.github import PublishError, create_pull_request
from puffin.vcs.publish import decision, push_branch
from puffin.vcs.remote import prepare_remote


@pytest.fixture
def api(monkeypatch):
    result = SimpleNamespace(code=201, requests=[], delay=0, message='Draft pull requests unsupported')

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            result.requests.append((self.path, self.headers, payload))
            time.sleep(result.delay)
            self.send_response(result.code)
            self.end_headers()
            try:
                self.wfile.write(json.dumps({'message': result.message, 'number': 7, 'html_url': result.url}).encode())
            except OSError:
                pass

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        root = f'http://127.0.0.1:{server.server_port}'
        result.url = root + '/demo-org/sample/pull/7'
        monkeypatch.setenv('PUFFIN_GITHUB_API', root)
        monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'offline-fixture-token')
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield result
        finally:
            server.shutdown()
            thread.join()


@pytest.mark.parametrize('code', [201, 403, 422, 'timeout'])
def test_api_posts_one_draft(api, code):
    api.delay = .3 if code == 'timeout' else 0
    api.code = 201 if code == 'timeout' else code
    def send():
        return create_pull_request('demo-org/sample', 'title', 'puffin/run', 'trunk', 'body', timeout=.08 if api.delay else 5)
    if code == 201:
        assert send() == (api.url, 7)
    else:
        with pytest.raises(PublishError, match='timed out' if api.delay else api.message):
            send()
    (path, headers, body), = api.requests
    assert path == '/repos/demo-org/sample/pulls'
    assert headers['Authorization'] == 'Bearer ' + os.environ['PUFFIN_GITHUB_OAUTH_TOKEN']
    assert headers['User-Agent'] == 'puffin' and headers['X-GitHub-Api-Version'] == '2022-11-28'
    assert headers['Accept'] == 'application/vnd.github+json'
    assert body == dict(title='title', head='puffin/run', base='trunk', body='body', draft=True)


@pytest.mark.parametrize('existing', ['absent', 'fast-forward', 'same'])
def test_push_only_creates_a_new_branch(remote_repo, existing):
    url, bare, base = remote_repo
    info = prepare_remote(url, 'publish')
    git(info.path, 'commit', '--allow-empty', '-m', 'updated', config=('user.name=puffin', 'user.email=a@b.invalid'))
    head = git_text(info.path, 'rev-parse', 'HEAD')
    ref = 'refs/heads/' + info.branch
    with remote_git():
        if existing == 'absent':
            push_branch(info, head)
            assert git_text(bare, 'rev-parse', ref) == head
        else:
            old = base if existing == 'fast-forward' else head
            git(info.source, 'push', 'origin', f'{old}:{ref}')
            with pytest.raises(GitError, match='Remote branch exists'):
                push_branch(info, head)
            assert git_text(bare, 'rev-parse', ref) == old


@pytest.mark.parametrize('mode,flag,approval,condition,expected', [
    ('ask', False, True, '', 'approved'), ('ask', True, False, '', 'rejected'),
    ('auto', True, None, '', 'approved'), ('auto', False, None, '', 'skipped'),
    ('never', True, None, '', 'skipped'), ('auto', True, None, 'failed', 'skipped'),
    ('auto', True, None, 'commit_error', 'skipped'), ('auto', True, None, 'no head', 'skipped'),
    ('ask', False, None, 'read-only', 'skipped'), ('auto', True, None, 'read-only', 'skipped'),
    ('auto', True, None, 'no token', 'skipped')])
def test_publish_policy(mode, flag, approval, condition, expected, monkeypatch):
    if condition == 'read-only':
        monkeypatch.setenv('PUFFIN_GITHUB_READ_ONLY', '1')
    if condition != 'no token':
        monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'fixture')
    calls = []
    def ask(*args):
        calls.append(args)
        return approval
    info = SimpleNamespace(remote='https://github.com/demo-org/sample', base='trunk', branch='puffin/id', publish=flag)
    summary = dict(head_sha='sha' if condition != 'no head' else None, diff_stat=dict(files=1, additions=2, deletions=3))
    if condition == 'commit_error':
        summary['commit_error'] = 'commit failed'
    state = SimpleNamespace(status=condition if condition == 'failed' else 'completed', stop_reason='failed')
    outcome, reason = decision(SimpleNamespace(approval_policy=mode, request_approval=ask), state, info, summary, 'TITLE')
    assert outcome == expected
    if approval is None:
        assert not calls
    else:
        (_, category, _, _, title, detail), = calls
        assert category == 'publish' and title == '发布到 demo-org/sample'
        assert all(s in detail for s in ('puffin/id', 'trunk', 'TITLE', '+2', '-3'))
    if condition == 'no token':
        assert reason == '缺少 GitHub App 会话凭据，请通过 Gateway 连接 GitHub App 后运行'


@pytest.mark.parametrize('scenario', ['success', 'reject', 'missing-token', '422', '403', 'timeout', 'collision'])
def test_remote_delivery_report_trace_and_secrets(remote_repo, api, tmp_path, monkeypatch, capsys, scenario):
    import io
    import sys
    from pathlib import Path

    from puffin import cli
    from puffin.vcs import publish as publishing

    url, bare, base = remote_repo
    secret = os.environ['PUFFIN_GITHUB_OAUTH_TOKEN']
    task = '记录演示 ' + secret + '\n第二行。'
    code = 422 if scenario == '422' else 403 if scenario == '403' else 201
    api.code = code
    if scenario == 'timeout':
        api.delay = .3
        monkeypatch.setattr(publishing, 'create_pull_request', lambda *a: create_pull_request(*a, timeout=.08))
    elif code != 201:
        api.message += ' ' + secret
    elif scenario == 'missing-token':
        monkeypatch.delenv('PUFFIN_GITHUB_OAUTH_TOKEN')
        assert cli.main(['--repo', url, '--json', '--', '没有凭据']) == 1
        assert json.loads(capsys.readouterr().out)['error'] == '缺少 GitHub App 会话凭据，请通过 Gateway 连接 GitHub App 后运行'
        assert not api.requests
        assert not list(Path(os.environ['PUFFIN_HOME']).rglob('report.json'))
        assert not list(Path(os.environ['PUFFIN_HOME']).rglob('trace.jsonl'))
        return
    elif scenario == 'collision':
        git(bare, 'update-ref', 'refs/heads/puffin/test-run', base)
    monkeypatch.setattr(cli.Puffin, 'new_run_id', staticmethod(lambda: 'test-run'))
    model = tmp_path / 'model.json'
    model.write_text(json.dumps(['<tool>{"name":"write_file","args":{"path":"hello.txt","content":"hello"}}</tool>',
                                 '<final>done</final>']))
    ask = scenario in ('reject', 'success')
    monkeypatch.setattr(sys, 'stdin', io.StringIO('y\n' + ('n\n' if scenario == 'reject' else 'y\n')))
    assert cli.main(['--repo', url, '--json', '--approval', 'ask' if ask else 'auto', '--publish', '--provider',
                     'scripted', '--script', str(model), '--', task]) == 0
    stdout, stderr = capsys.readouterr()
    start, finish = map(json.loads, stdout.splitlines())
    assert set(finish) == {'type','schema_version','status','run_id','report_path','change_summary','stop_reason','final_answer'}
    report_path = Path(finish['report_path'])
    report = json.loads(report_path.read_bytes())
    body_path = report_path.with_name('pr_body.md')
    body = body_path.read_text(encoding='utf-8')
    trace = [json.loads(line) for line in Path(start['trace_path']).read_bytes().splitlines()]
    events = [item['event'] for item in trace]
    assert events[-1] == 'run_finished' and events.index('worktree_commit') < events.index('publish_decision')
    assert report['change_summary'] == finish['change_summary']
    summary = report['change_summary']
    assert summary['remote'] == url and summary['branch'] == 'puffin/test-run'
    assert all(text in body for text in ('test-run', 'completed', 'hello.txt (+1 / -0)', '单阶段模式没有运行测试验证。'))
    assert '<redacted>' in body
    if ask:
        assert [item['category'] for item in trace if item['event'] == 'approval_requested'] == ['tool','publish']
    pushed = scenario in ('422', '403', 'timeout', 'success')
    assert ('branch_pushed' in events) == ('pushed_at' in summary) == pushed
    if pushed:
        assert git_text(bare, 'rev-parse', summary['branch']) == summary['head_sha']
    else:
        old = git(bare, 'rev-parse','--verify', summary['branch'], ok=(0,128))
        assert old.stdout.decode().strip() == (base if scenario == 'collision' else '')
    assert len(api.requests) == int(pushed)
    if scenario == 'success':
        assert report['delivery'] == {'kind':'pr'} and summary['pr_url'] == api.url and summary['pr_number'] == 7
        assert api.requests[0][2]['body'] == body and api.requests[0][2]['title'] == '记录演示 <redacted>'
        assert events[-3:] == ['branch_pushed','pr_created','run_finished']
    else:
        assert 'pr_url' not in summary and 'pr_number' not in summary
        delivery = report['delivery']
        assert delivery['kind'] == 'local' and f'--body-file "{body_path}"' in delivery['manualCommands'][1]
        reason = {'reject':'被拒绝', '422':'Draft pull requests unsupported',
                  '403':'Draft pull requests unsupported', 'timeout':'timed out', 'collision':'Remote branch exists'}[scenario]
        assert reason in delivery['reason']
    assert secret not in stdout + stderr
    home = Path(os.environ['PUFFIN_HOME'])
    assert all(secret.encode() not in p.read_bytes() for p in home.rglob('*') if p.is_file())
