import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest

from demo.fake_github import FakeGitHubState, fake_github
from puffin.vcs import github
from puffin.vcs.feedback import read_feedback

REPO = 'demo-owner/sample'
SINCE = '2026-11-20T00:00:00Z'
LATER = '2026-11-20T00:01:00Z'


@pytest.fixture
def review_pr(monkeypatch):
    state = FakeGitHubState()
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'offline-fixture')
    monkeypatch.delenv('PUFFIN_REVIEWERS', raising=False)
    with fake_github(state) as (url, _):
        monkeypatch.setenv('PUFFIN_GITHUB_API', url)
        github.create_pull_request(REPO, 'title', 'puffin/root', 'main', '')
        pull = state.pulls[REPO, 1]
        pull.sha = 'a' * 40
        yield state, pull


def test_read_and_comment(review_pr):
    state, pull = review_pr
    pull.state = 'closed'
    detail = github.get_pull_request(REPO, 1)
    assert (detail['state'], detail['head']['sha'], detail['head']['ref'], detail['base']['ref']) == (
        'closed', 'a' * 40, 'puffin/root', 'main')
    assert detail['base']['repo']['owner']['login'] == 'demo-owner'
    url = github.create_issue_comment(REPO, 1, 'done offline-fixture')
    [saved] = github.list_issue_comments(REPO, 1)
    assert saved['body'] == 'done <redacted>' and url == saved['html_url']
    assert all(r['authorized_header'] for r in state.requests)
    assert 'offline-fixture' not in json.dumps(state.requests)


def test_fetches_at_most_five_pages(review_pr):
    state, pull = review_pr
    pull.inline.extend({'id': i} for i in range(501))
    assert [c['id'] for c in github.list_review_comments(REPO, 1)] == list(range(500))
    assert len(state.requests) == 6
    assert state.requests[-1]['path'].endswith('per_page=100&page=5')


def test_review_filter_and_quote(review_pr, monkeypatch):
    _, pull = review_pr
    def item(body, who='demo-owner', **extra):
        return dict({'body': body, 'user': {'login': who}, 'created_at': LATER}, **extra)
    pull.inline.extend([item('split\nline', path='a.py', line=7, diff_hunk='@@'), item('untrusted', 'other')])
    pull.reviews.extend([item('fix', state='CHANGES_REQUESTED', created_at=None, submitted_at=LATER),
                         item('approved', state='APPROVED'), item('  ', state='COMMENTED')])
    pull.comments.extend([item('old', created_at=SINCE, updated_at=LATER),
                          item('generated-reply <!-- puffin:follow-up root=r run=s -->'), item('comment')])
    result = read_feedback(REPO, 1, owner='Demo-Owner', pushed_at=SINCE)
    assert result.count == 3 and result.authors == ('demo-owner',) and not result.truncated
    assert 'a.py:7' in result.text and '> @@' in result.text and '> line' in result.text
    assert all(not line or line.startswith('> ') for line in result.text.splitlines())
    assert all(s not in result.text for s in ('old', 'untrusted', 'approved', 'generated-reply'))
    monkeypatch.setenv('PUFFIN_REVIEWERS', 'other, second')
    result = read_feedback(REPO, 1, owner='demo-owner', pushed_at=SINCE)
    assert result.count == 1 and 'untrusted' in result.text


def test_feedback_size_limits(review_pr):
    _, pull = review_pr
    pull.comments.extend({'body': 'z' * 5000, 'user': {'login': 'demo-owner'}, 'created_at': LATER} for _ in range(8))
    result = read_feedback(REPO, 1, owner='demo-owner', pushed_at=SINCE)
    assert result.count == 8 and result.truncated
    assert '[已截断]' in result.text and len(result.text) <= 20000
    assert max(map(len, result.text.split('\n\n'))) <= 4000


@pytest.mark.parametrize('response', ['next', 'redirect', 'forbidden', 'unavailable'])
def test_refuses_cross_origin_and_redacts_errors(monkeypatch, response):
    secret = 'local-test-credential'
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            calls.append(self.path)
            target = f'http://localhost:{self.server.server_port}/unexpected'
            code = {'next': 200, 'redirect': 302, 'forbidden': 403, 'unavailable': 503}[response]
            self.send_response(code)
            if response == 'next':
                self.send_header('Link', f'<{target}>; rel="next"')
            if response == 'redirect':
                self.send_header('Location', target)
            self.end_headers()
            self.wfile.write(json.dumps([] if code == 200 else {'message': secret}).encode())

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', secret)
        monkeypatch.setenv('PUFFIN_GITHUB_API', f'http://127.0.0.1:{server.server_port}')
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with pytest.raises(github.PublishError) as failure:
                github.list_reviews(REPO, 1)
            assert secret not in str(failure.value)
            assert ('同源' if response == 'next' else '<redacted>') in str(failure.value)
            assert calls == ['/repos/demo-owner/sample/pulls/1/reviews?per_page=100']
        finally:
            server.shutdown()
            worker.join()


def test_comment_redaction_preserves_follow_up_marker_when_password_is_root(monkeypatch):
    monkeypatch.setenv('PGPASSWORD', 'root')
    body = 'secret root value\n\n<!-- puffin:follow-up root=run_1 run=run_2 -->\n'
    redacted = github._redact_comment_body(body)
    assert 'secret <redacted> value' in redacted
    assert '<!-- puffin:follow-up root=run_1 run=run_2 -->' in redacted
