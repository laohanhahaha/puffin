"""Small authenticated GitHub client for draft PR delivery and review rounds."""
import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from puffin.security import redact_text

from .credentials import SESSION_REQUIRED, github_session


class PublishError(RuntimeError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _api():
    api = os.environ.get('PUFFIN_GITHUB_API', 'https://api.github.com').rstrip('/')
    if api != 'https://api.github.com' and not (re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', api)
                                               and int(api.rsplit(':', 1)[1]) <= 65535):
        raise PublishError('离线 API 必须使用本机回环地址')
    return api


def _path(repo, kind, number=None):
    if not isinstance(repo, str) or not re.fullmatch(r'[\w.-]+/[\w.-]+', repo) or any(
            part in {'.', '..'} for part in repo.split('/')):
        raise PublishError('GitHub 仓库名无效')
    url = f'{_api()}/repos/{repo}/{kind}'
    if number is None:
        return url
    if type(number) is not int or number <= 0:
        raise PublishError('GitHub PR 编号无效')
    return f'{url}/{number}'


def _request(url, *, payload=None, timeout=30):
    token = github_session()
    if not token:
        raise PublishError(SESSION_REQUIRED)
    request = Request(url, data=None if payload is None else json.dumps(payload).encode(), headers={
        'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json',
        'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'puffin'})
    try:
        with build_opener(_NoRedirect()).open(request, timeout=timeout) as response:
            if response.status != (200 if payload is None else 201):
                raise PublishError(f'GitHub API 返回状态 {response.status}')
            return json.load(response), response.headers.get('Link', '')
    except HTTPError as exc:
        with exc:
            try:
                message = json.load(exc).get('message', exc.reason)
            except (ValueError, AttributeError):
                message = exc.reason
        raise PublishError(f'GitHub HTTP {exc.code}：{redact_text(message)}') from None
    except (OSError, URLError, ValueError) as exc:
        raise PublishError(f'GitHub API：{redact_text(exc)}') from None


def create_pull_request(repo, title, branch, base, body, *, timeout=30):
    data, _ = _request(_path(repo, 'pulls'), timeout=timeout,
                       payload=dict(title=title, head=branch, base=base, body=body, draft=True))
    if not isinstance(data, dict) or type(data.get('number')) is not int or not isinstance(data.get('html_url'), str):
        raise PublishError('GitHub 返回的 PR 数据无效')
    return data['html_url'], data['number']


def get_pull_request(repo, number):
    data, _ = _request(_path(repo, 'pulls', number))
    try:
        fields = (data['state'], data['head']['sha'], data['head']['ref'], data['base']['ref'],
                  data['base']['repo']['owner']['login'])
        if not all(isinstance(value, str) and value for value in fields):
            raise ValueError
    except (TypeError, KeyError, ValueError):
        raise PublishError('GitHub 返回的 PR 数据无效') from None
    return data


def _list(url):
    origin = urlsplit(url)
    url += '?per_page=100'
    items = []
    for _ in range(5):
        page, links = _request(url)
        if not isinstance(page, list) or not all(isinstance(item, dict) for item in page):
            raise PublishError('GitHub 返回的意见列表无效')
        items.extend(page)
        match = re.search(r'<([^<>]+)>\s*;\s*rel="next"', links)
        if not match:
            break
        url = urljoin(url, match[1])
        parts = urlsplit(url)
        if (parts.scheme, parts.netloc) != (origin.scheme, origin.netloc):
            raise PublishError('GitHub 翻页地址必须同源')
    return items


def list_review_comments(repo, number):
    return _list(_path(repo, 'pulls', number) + '/comments')


def list_reviews(repo, number):
    return _list(_path(repo, 'pulls', number) + '/reviews')


def list_issue_comments(repo, number):
    return _list(_path(repo, 'issues', number) + '/comments')


_FOLLOW_UP_MARKER = re.compile(r'<!--\s*puffin:follow-up\s+root=[A-Za-z0-9_-]+\s+run=[A-Za-z0-9_-]+\s*-->')


def _redact_comment_body(body):
    text = str(body)
    parts = _FOLLOW_UP_MARKER.split(text)
    markers = _FOLLOW_UP_MARKER.findall(text)
    pieces = [redact_text(parts[0])]
    for marker, tail in zip(markers, parts[1:], strict=True):
        pieces.append(marker)
        pieces.append(redact_text(tail))
    return ''.join(pieces)


def create_issue_comment(repo, number, body):
    data, _ = _request(_path(repo, 'issues', number) + '/comments', payload={'body': _redact_comment_body(body)})
    if not isinstance(data, dict) or not isinstance(data.get('html_url'), str) or not data['html_url']:
        raise PublishError('GitHub 返回的评论数据无效')
    return data['html_url']
