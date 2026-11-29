"""One registered, local linked checkout per runner invocation."""
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from .git import GitError, git, git_text


def validate_run_id(run_id):
    if not isinstance(run_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', run_id):
        raise ValueError('invalid run_id: use ASCII letters, digits, hyphens or underscores')
    return run_id


@dataclass(frozen=True)
class WorktreeInfo:
    source: Path
    path: Path
    branch: str
    base_sha: str
    run_id: str
    remote: str | None = None
    base: str | None = None
    publish: bool = False


def create_worktree(cwd, run_id, base='HEAD', *, bare=False):
    validate_run_id(run_id)
    if bare:
        source = Path(cwd).resolve()
        if git_text(source, 'rev-parse', '--is-bare-repository') != 'true':
            raise GitError('expected a bare cache')
    else:
        source = Path(git_text(cwd, 'rev-parse', '--show-toplevel')).resolve()
        git(source, 'rev-parse', '--verify', 'HEAD^{commit}')
    sha = git_text(source, 'rev-parse', '--verify', '--end-of-options', base + '^{commit}')
    if not bare and git(source, 'status', '--porcelain=v1', '-z').stdout:
        print('Source has uncommitted changes. The worktree starts at the selected commit.', file=sys.stderr)
    home = Path(os.environ.get('PUFFIN_HOME') or Path.home() / '.puffin').resolve()
    path = home / 'worktrees' / run_id
    if path.exists() or path.is_symlink():
        raise GitError(f'worktree path already exists: {path}')
    branch = 'puffin/' + run_id
    git(source, 'worktree', 'add', '-b', branch, str(path), sha)
    return WorktreeInfo(source, path, branch, sha, run_id)


def verify_checkout(info):
    # Refuse a moved/replaced checkout or a branch switch before staging or removal.
    path = info.path.resolve()
    common = Path(git_text(info.source, 'rev-parse', '--path-format=absolute', '--git-common-dir')).resolve()
    gitdir = Path(git_text(path, 'rev-parse', '--absolute-git-dir')).resolve()
    if (path != info.path or path == info.source or gitdir.parent != common / 'worktrees'
            or Path(git_text(path, 'rev-parse', '--show-toplevel')).resolve() != path
            or info.branch != 'puffin/' + validate_run_id(info.run_id)
            or git_text(path, 'symbolic-ref', 'HEAD') != 'refs/heads/' + info.branch):
        raise GitError(f'worktree no longer matches run {info.run_id}: {path}')


def remove_worktree(info):
    """Remove the checkout and its .puffin/runs artifacts. The local branch and commits remain."""
    verify_checkout(info)
    git(info.source, 'worktree', 'remove', '--force', str(info.path))
    git(info.source, 'worktree', 'prune')
