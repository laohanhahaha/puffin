"""Verify and apply a child commit inside the registered parent worktree."""
import re

from ..vcs.git import GitError, git, git_text
from ..vcs.worktree import validate_run_id, verify_checkout


def merge_child(info, base, child_id, head):
    verify_checkout(info)
    if not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', head):
        raise GitError('invalid child commit')
    branch = 'refs/heads/puffin/' + validate_run_id(child_id)
    if git_text(info.path, 'rev-parse', '--verify', branch) != head:
        raise GitError('child branch no longer points to the reported commit')
    if git_text(info.path, 'rev-list', '--parents', '-n', '1', head).split() != [head, base]:
        raise GitError('child commit does not directly follow the batch base')
    # Capture conflict paths while the index still contains unmerged entries.
    result = git(info.path, 'cherry-pick', head, ok=(0,1), config=('user.name=puffin','user.email=puffin@localhost'))
    if not result.returncode:
        return []
    files = git(info.path, 'diff', '--name-only', '--diff-filter=U', '-z').stdout
    conflicts = [path.decode('utf-8') for path in files.split(b'\0') if path]
    if git(info.path, 'rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD', ok=(0,1)).returncode == 0:
        git(info.path, 'cherry-pick', '--abort')
    if not conflicts:
        raise GitError('child commit could not be applied')
    return conflicts
