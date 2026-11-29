"""Canonical GitHub identities and process-safe partial clone caches."""
import json
import os
import re
import subprocess
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path

from .credentials import SESSION_REQUIRED, github_session, puffin_home, remote_git
from .git import GitError, git, git_text
from .worktree import create_worktree, validate_run_id

_URL = re.compile(r'https://github\.com/([A-Za-z0-9-]+)/([A-Za-z0-9._-]+?)(?:\.git)?/?')


@dataclass(frozen=True, eq=False)
class RemoteRepo:
    provider: str
    host: str
    path: str

    @property
    def canonical_url(self):
        return f'https://{self.host}/{self.path}'

    @property
    def cache_dir(self):
        return puffin_home() / 'repos' / self.host / (self.path + '.git')

    def __iter__(self):
        # Older GitHub callers unpack the result as (owner, name).
        return iter(self.path.split('/'))

    def __eq__(self, other):
        if self.provider == 'github' and isinstance(other, tuple):
            return tuple(self) == other
        if isinstance(other, RemoteRepo):
            return (self.provider, self.host, self.path) == (other.provider, other.host, other.path)
        return NotImplemented

    def __hash__(self):
        return hash(tuple(self)) if self.provider == 'github' else hash((self.provider, self.host, self.path))


def repository(url):
    match = _URL.fullmatch(url)
    if match and match[2] not in ('.', '..'):
        return RemoteRepo('github', 'github.com', '/'.join(match.groups()))
    from urllib.parse import urlsplit

    from .gitlab import origin, valid_path
    lab = re.fullmatch(r'https://([a-zA-Z0-9.-]+)/([a-zA-Z0-9._/-]+)', url)
    if lab and lab[1].lower() != 'github.com' and lab[1].lower() == urlsplit(origin()).hostname:
        path = lab[2].removesuffix('/').removesuffix('.git')
        if valid_path(path):
            return RemoteRepo('gitlab', lab[1].lower(), path)
        raise ValueError('GitLab 项目路径无效')
    raise ValueError('仓库地址必须是 https://github.com/<owner>/<repo>')


def _pid_status(pid):
    if type(pid) is not int or not 0 < pid <= 2**31 - 1:
        return '未知'
    try:
        if os.name == 'nt':
            result = subprocess.run(['tasklist', '/FI', f'PID eq {pid}', '/FO', 'CSV', '/NH'],
                                    capture_output=True, timeout=3, check=True)
            return '存活' if f'","{pid}","'.encode() in result.stdout else '已退出'
        os.kill(pid, 0)
        return '存活'
    except ProcessLookupError:
        return '已退出'
    except PermissionError:
        return '无权限查验'
    except (OSError, subprocess.SubprocessError):
        return '未知'


def _lock_timeout(path):
    try:
        with path.open('rb') as stream:
            owner = json.loads(stream.read(1024))
        pid = owner['pid']
        created = owner['created_at']
    except (KeyError, TypeError, ValueError, OSError):
        pid = created = '未知'
    return GitError(f'等待仓库缓存锁超时，持有者 PID {pid}，加锁时间 {created}，'
                    f'进程状态 {_pid_status(pid)}。核实持有者已退出后可手动删除 {path}')


@contextmanager
def cache_lock(path, timeout=30, *, run_id=None):
    deadline = time.monotonic() + timeout
    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            break
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise _lock_timeout(path) from None
            time.sleep(0.05)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump({'pid': os.getpid(), 'created_at': datetime.now(timezone.utc).isoformat(),
                       'run_id': run_id}, stream)
        yield
    finally:
        path.unlink()


def prepare_remote(url, run_id, base=None, publish=False):
    validate_run_id(run_id)
    identity = repository(url)
    if identity.provider == 'github' and not github_session():
        raise ValueError(SESSION_REQUIRED)
    canonical = identity.canonical_url
    cache = identity.cache_dir
    cache.parent.mkdir(parents=True, exist_ok=True)
    with remote_git(canonical), cache_lock(cache.with_suffix('.lock'), run_id=run_id):
        if base is None:
            refs = git_text(cache.parent, 'ls-remote', '--symref', canonical, 'HEAD')
            head = re.search(r'^ref: refs/heads/(.+)\tHEAD$', refs, re.MULTILINE)
            if not head:
                raise GitError('无法确定远程仓库的默认分支')
            base = head[1]
        if not re.fullmatch(r'[A-Za-z0-9._/-]+', base) or base.startswith('-'):
            raise ValueError('基线分支名称无效')
        git(cache.parent, 'check-ref-format', 'refs/heads/' + base)
        ref = 'refs/remotes/origin/' + base
        refspec = f'+refs/heads/{base}:{ref}'
        if not cache.exists():
            # Install the cache only after fetching the requested branch successfully.
            with tempfile.TemporaryDirectory(dir=cache.parent) as staging:
                clone = Path(staging) / 'bare'
                git(staging, 'init', '--bare', str(clone))
                git(clone, 'config', 'remote.origin.url', canonical)
                git(clone, 'config', 'remote.origin.promisor', 'true')
                git(clone, 'config', 'remote.origin.partialclonefilter', 'blob:none')
                git(clone, 'fetch', '--no-tags', '--filter=blob:none', 'origin', refspec)
                clone.rename(cache)
        else:
            if git_text(cache, 'config', '--get', 'remote.origin.url') != canonical:
                raise GitError('缓存中的 origin 与请求的仓库地址不一致')
            git(cache, 'fetch', '--no-tags', '--filter=blob:none', 'origin', refspec)
        info = create_worktree(cache, run_id, ref, bare=True)
    return replace(info, remote=canonical, base=base, publish=publish)
