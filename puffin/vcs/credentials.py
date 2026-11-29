"""Credentials for Runner-owned Git operations. Never modify the process environment."""
import os
import tempfile
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

from ..security import VCS_CREDENTIAL_ENV

_remote = ContextVar('puffin_remote_git', default=False)
_ASKPASS = b'''#!/bin/sh
case "$1" in
  Username*) echo x-access-token ;;
  *) echo "$PUFFIN_GIT_ASKPASS_TOKEN" ;;
esac
'''


def puffin_home():
    return Path(os.environ.get('PUFFIN_HOME') or Path.home() / '.puffin').resolve()


_GITLAB_ASKPASS = b'''#!/bin/sh
case "$1" in
  Username*) echo oauth2 ;;
  *) echo "$PUFFIN_GIT_ASKPASS_TOKEN" ;;
esac
'''


def _askpass(provider='github'):
    script = _GITLAB_ASKPASS if provider == 'gitlab' else _ASKPASS
    filename = 'gitlab-askpass.sh' if provider == 'gitlab' else 'git-askpass.sh'
    path = puffin_home() / 'bin' / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file() and not path.is_symlink() and path.read_bytes() == script:
        return path
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temporary = Path(out.name)
        out.write(script)
    try:
        temporary.chmod(0o700)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


@contextmanager
def remote_git(url=None):
    identity = None
    if url is not None:
        from .remote import repository
        identity = repository(url)
    scope = _remote.set((identity.provider, identity.host) if identity else ('github', 'github.com'))
    try:
        yield
    finally:
        _remote.reset(scope)


SESSION_REQUIRED = '缺少 GitHub App 会话凭据，请通过 Gateway 连接 GitHub App 后运行'


def github_session():
    """Runtime credential supplied by the gateway's device grant."""
    token = os.environ.get('PUFFIN_GITHUB_OAUTH_TOKEN', '')
    return '' if token.startswith(('ghp_', 'github_pat_')) else token


def git_environment():
    env = os.environ.copy()
    for name in list(env):
        if name.startswith('GIT_TRACE') or name == 'GIT_CURL_VERBOSE':
            del env[name]
    github_token = github_session()
    gitlab_token = env.pop('PUFFIN_GITLAB_TOKEN', '')
    for name in list(env):
        if name.upper() not in VCS_CREDENTIAL_ENV and name not in ('GIT_ASKPASS', 'SSH_ASKPASS'):
            continue
        env.pop(name, None)
    env.update(GIT_TERMINAL_PROMPT='0', GCM_INTERACTIVE='never')
    if _remote.get():
        provider, host = _remote.get()
        token = gitlab_token if provider == 'gitlab' else github_token
        setting = f'PUFFIN_{provider.upper()}_GIT_BASE'
        transport = env.get(setting)
        if transport:
            # Command-scoped rewrite: keep the canonical URL in remote.origin.url.
            from urllib.parse import urlsplit
            if urlsplit(transport).scheme != 'file':
                raise ValueError(f'{setting} must be a file:// URL')
            n = int(env.get('GIT_CONFIG_COUNT', 0))
            env[f'GIT_CONFIG_KEY_{n}'] = 'url.' + transport.rstrip('/') + '/.insteadOf'
            env[f'GIT_CONFIG_VALUE_{n}'] = f'https://{host}/'
            env['GIT_CONFIG_COUNT'] = str(n + 1)
        env.update(GIT_ASKPASS=str(_askpass(provider)), PUFFIN_GIT_ASKPASS_TOKEN=token, LC_ALL='C')
    return env
