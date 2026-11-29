"""Loopback GitHub fixture used by the demo and PR review tests."""
import json
import re
import secrets
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Thread
from urllib.parse import parse_qs, urlencode, urlsplit


@dataclass
class FakePull:
    payload: dict
    state: str = 'open'
    sha: str = ''
    inline: list = field(default_factory=list)
    reviews: list = field(default_factory=list)
    comments: list = field(default_factory=list)


class FakeGitHubState:
    def __init__(self):
        self.issues = {}
        self.comments = {}
        self.events = {}
        self.throttle = {}
        self.pulls = {}
        self.preview = {}
        self.requests = []
        self.drafts = []
        self.lock = Lock()


@contextmanager
def fake_github(state=None, *, demo_repos=None):
    state = state or FakeGitHubState()

    # A demo instance accepts only the grant it issued. API-only unit fixtures
    # inject a deterministic test session without starting a device flow.
    access = None if demo_repos is not None else 'offline-fixture'
    device = None

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, data, link=None, headers=None):
            body = json.dumps(data, ensure_ascii=False).encode()
            if status == 304:
                body = b''
            self.send_response(status)
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            if link:
                self.send_header('Link', link)
            self.end_headers()
            self.wfile.write(body)

        def handle_api(self):
            nonlocal access, device
            parts = urlsplit(self.path)
            with state.lock:
                if demo_repos is not None:
                    if self.command == 'POST' and parts.path in ('/login/device/code', '/login/oauth/access_token'):
                        size = int(self.headers.get('Content-Length', 0))
                        if not 0 < size <= 4096:
                            return self.reply(400, {})
                        form = parse_qs(self.rfile.read(size).decode())
                        if form.get('client_id') != ['puffin-offline-demo']:
                            return self.reply(400, {})
                        if parts.path.endswith('/device/code'):
                            device = secrets.token_hex(24)
                            return self.reply(200, dict(device_code=device, user_code=secrets.token_hex(4).upper(),
                                                        verification_uri=url+'/login/device', interval=1, expires_in=60))
                        if (not device or form.get('device_code') != [device] or
                                form.get('grant_type') != ['urn:ietf:params:oauth:grant-type:device_code']):
                            return self.reply(400, {})
                        access, device = 'ghu_' + secrets.token_hex(24), None
                        return self.reply(200, dict(access_token=access, expires_in=28800))
                    if parts.path.startswith('/user'):
                        if not access or self.headers.get('Authorization') != 'Bearer ' + access:
                            return self.reply(401, {})
                        repos = [dict(full_name=name, default_branch='main', permissions={'push': True}) for name in demo_repos]
                        permissions = dict(contents='write', pull_requests='write', issues='write', metadata='read')
                        responses = {'/user': {'login':'demo-owner'}, '/user/repos':repos,
                                     '/user/installations':{'installations':[{'id':1,'permissions':permissions}]},
                                     '/user/installations/1/repositories':{'repositories':repos}}
                        return self.reply(200, responses[parts.path]) if parts.path in responses else self.reply(404, {})
                state.requests.append({'method': self.command, 'path': self.path,
                                       'authorized_header': 'Authorization' in self.headers})
                preview = re.fullmatch(r'/pull/([1-9]\d*)', parts.path)
                if preview and self.command == 'GET' and int(preview[1]) in state.preview:
                    return self.reply(200, state.preview[int(preview[1])])
                if len(state.requests) in state.throttle:
                    return self.reply(429, {}, headers={'Retry-After': str(state.throttle[len(state.requests)])})
                route = re.fullmatch(r'/repos/([\w.-]+/[\w.-]+)/(pulls|issues)(?:/([1-9]\d*))?(?:/(comments|reviews|events))?', parts.path)
                if not route:
                    return self.reply(404, {})
                if not access or self.headers.get('Authorization') != 'Bearer ' + access:
                    return self.reply(401, {})
                repo, kind, number, collection = route.groups()
                number = int(number) if number else None
                if __package__:
                    from .fake_issue_feed import feed
                else:
                    from fake_issue_feed import feed
                if feed(self, state, repo, kind, number, collection, parts.query, url):
                    return
                if self.command == 'POST':
                    try:
                        size = int(self.headers.get('Content-Length', '0'))
                        if not 0 < size <= 1_048_576:
                            return self.reply(413, {})
                        data = json.loads(self.rfile.read(size))
                    except ValueError:
                        return self.reply(400, {})
                    if not isinstance(data, dict):
                        return self.reply(422, {})
                    if kind == 'pulls' and number is None:
                        if data.get('draft') is not True:
                            return self.reply(422, {})
                        state.drafts.append(data)
                        number = max([0, *state.preview, *(n for name, n in state.issues if name == repo)]) + 1
                        state.preview[number] = data
                        state.pulls[repo, number] = FakePull(data)
                        return self.reply(201, {'number': number, 'html_url': f'{url}/pull/{number}'})
                if self.command == 'GET' and (kind, number, collection) == ('pulls', None, None):
                    repository = {'full_name': repo, 'owner': {'login': repo.split('/')[0]}}
                    now_iso = datetime.now(timezone.utc).isoformat()
                    rows = [
                        {
                            'number': num,
                            'title': p.payload.get('title', f'PR #{num}'),
                            'draft': bool(p.payload.get('draft', True)),
                            'state': p.state,
                            'user': {'login': repo.split('/')[0]},
                            'updated_at': now_iso,
                            'html_url': f'{url}/pull/{num}',
                            'head': {'sha': p.sha, 'ref': p.payload.get('head', ''), 'repo': repository},
                            'base': {'ref': p.payload.get('base', 'main'), 'repo': repository},
                        }
                        for (name, num), p in state.pulls.items()
                        if name == repo and p.state == 'open'
                    ]
                    rows.sort(key=lambda item: item['number'], reverse=True)
                    return self.reply(200, rows)
                pull = state.pulls.get((repo, int(number or 0)))
                issue_thread = (repo, number) in state.issues and kind == 'issues' and collection == 'comments'
                if pull is None and not issue_thread:
                    return self.reply(404, {})
                if self.command == 'POST':
                    if (kind, collection) != ('issues', 'comments'):
                        return self.reply(404, {})
                    if not isinstance(data.get('body'), str) or not data['body'].strip():
                        return self.reply(422, {})
                    comments = state.comments.setdefault((repo, number), []) if issue_thread else pull.comments
                    comment = {'id': sum(len(rows) for rows in state.comments.values()) + sum(len(p.comments) for p in state.pulls.values()) + 1, 'author_association':'OWNER', 'body': data['body'], 'user': {'login': repo.split('/')[0]},
                               'created_at': datetime.now(timezone.utc).isoformat(),
                               'html_url': f'{url}/pull/{number}#issuecomment-{len(comments) + 1}'}
                    comments.append(comment)
                    return self.reply(201, comment)
                if (kind, collection) == ('pulls', None):
                    repository = {'full_name': repo, 'owner': {'login': repo.split('/')[0]}}
                    return self.reply(200, {'number': int(number), 'state': pull.state,
                                            'head': {'sha': pull.sha, 'ref': pull.payload.get('head'), 'repo': repository},
                                            'base': {'ref': pull.payload.get('base'), 'repo': repository}})
                items = {('pulls', 'reviews'): pull.reviews, ('pulls', 'comments'): pull.inline,
                         ('issues', 'comments'): pull.comments}.get((kind, collection))
                if items is None:
                    return self.reply(404, {})
                query = parse_qs(parts.query)
                try:
                    page = int(query.get('page', ['1'])[0])
                    size = int(query.get('per_page', ['30'])[0])
                    if page < 1 or not 1 <= size <= 100:
                        raise ValueError
                except ValueError:
                    return self.reply(400, {})
                end = page * size
                next_query = urlencode({'per_page': size, 'page': page + 1})
                link = f'<{url}{parts.path}?{next_query}>; rel="next"' if end < len(items) else None
                return self.reply(200, items[end - size:end], link)

        do_GET = do_POST = handle_api

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        url = f'http://127.0.0.1:{server.server_port}'
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield url, state.drafts
        finally:
            server.shutdown()
            worker.join()
