"""Publish one approved review commit to its registered PR branch."""
import os
import re

from .git import GitError, git, git_text
from .worktree import validate_run_id, verify_checkout


def push_follow_up(info, head, expected_old, remote_branch):
    if (not isinstance(remote_branch, str) or not re.fullmatch(r'puffin/[a-zA-Z0-9_-]+', remote_branch)
            or remote_branch != info.base or remote_branch == info.branch):
        raise GitError('评审回合的目标与登记的 PR 分支不一致')
    if not all(isinstance(oid, str) and re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', oid)
               for oid in (head, expected_old)):
        raise GitError('评审回合的提交号无效')
    if expected_old != info.base_sha or head == expected_old:
        raise GitError('评审回合的起点或待发布提交无效')
    verify_checkout(info)
    expected_url = info.remote
    transport = os.environ.get('PUFFIN_GITHUB_GIT_BASE')
    if transport:
        expected_url = expected_url.replace('https://github.com', transport.rstrip('/'), 1)
    if git_text(info.source, 'remote', 'get-url', '--push', '--all', 'origin').splitlines() != [expected_url]:
        raise GitError('推送地址与已注册仓库不一致')
    ancestry = git(info.source, 'merge-base', '--is-ancestor', expected_old, head, ok=(0, 1))
    if ancestry.returncode:
        raise GitError('评审回合只允许快进推送')
    source = 'refs/heads/puffin/' + validate_run_id(info.run_id)
    target = 'refs/heads/' + remote_branch
    guard = f'''#!/bin/sh
reject() {{ echo 'PR branch changed or push differs from approval' >&2; exit 1; }}
read -r src tip dst old || reject
[ "$src" = "{source}" ] && [ "$tip" = "{head}" ] && [ "$dst" = "{target}" ] && [ "$old" = "{expected_old}" ] || reject
if read -r extra; then reject; fi
exit 0
'''
    git(info.source, 'push', 'origin', f'{source}:{target}', pre_push=guard,
        config=('push.followTags=false', 'remote.origin.mirror=false', 'push.recurseSubmodules=no'))
