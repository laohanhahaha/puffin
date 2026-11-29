"""GitLab host configuration and draft merge requests for a registered project."""
import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, build_opener

from .github import PublishError, _NoRedirect

_SEGMENT = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]*')
_HOST = re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?')


def origin():
    value = os.environ.get('PUFFIN_GITLAB_URL', 'https://gitlab.com').rstrip('/')
    if re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', value):
        port = int(value.rsplit(':', 1)[1])
        if port <= 65535:
            return value
    if value.startswith('https://') and _HOST.fullmatch(value[8:]) and '..' not in value:
        return value.lower()
    raise ValueError('PUFFIN_GITLAB_URL 需要 HTTPS 主机或本机回环测试地址')


def valid_path(path):
    segments = path.split('/')
    return 2 <= len(segments) <= 6 and all(_SEGMENT.fullmatch(s) and not s.lower().endswith(('.git', '.atom')) for s in segments)


def create_merge_request(repo, title, branch, base, body, *, timeout=30):
    api = origin()
    if repo.provider != 'gitlab' or repo.host != urlsplit(api).hostname or not valid_path(repo.path):
        raise PublishError('GitLab 项目标识无效')
    token = os.environ.get('PUFFIN_GITLAB_TOKEN')
    if not token:
        raise PublishError('没有设置 PUFFIN_GITLAB_TOKEN')
    endpoint = f'{api}/api/v4/projects/{quote(repo.path, safe="")}/merge_requests'
    payload = dict(source_branch=branch, target_branch=base, title='Draft: ' + title, description=body, remove_source_branch=False)
    request = Request(endpoint, data=json.dumps(payload).encode(), headers={
        'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'User-Agent': 'puffin'})
    try:
        with build_opener(_NoRedirect()).open(request, timeout=timeout) as response:
            if response.status != 201:
                raise PublishError(f'GitLab API 返回状态 {response.status}')
            raw = response.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise PublishError('GitLab 返回内容过大')
            data = json.loads(raw)
    except HTTPError as exc:
        with exc:
            raise PublishError(f'GitLab HTTP {exc.code}') from None
    except (OSError, URLError, ValueError):
        raise PublishError('GitLab API 请求失败或响应格式无效') from None
    if not isinstance(data, dict) or type(data.get('iid')) is not int or data['iid'] < 1:
        raise PublishError('GitLab 返回的 MR 编号无效')
    link = data.get('web_url')
    if not isinstance(link, str) or not link.startswith(api + '/' + repo.path + '/-/merge_requests/'):
        raise PublishError('GitLab 返回的 MR 地址无效')
    if link != f'{api}/{repo.path}/-/merge_requests/{data["iid"]}':
        raise PublishError('GitLab 返回的 MR 地址与编号不一致')
    return link, data['iid']
