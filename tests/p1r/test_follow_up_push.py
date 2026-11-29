import pytest

from puffin.vcs.credentials import remote_git
from puffin.vcs.follow_up_push import push_follow_up
from puffin.vcs.git import GitError, git, git_text
from puffin.vcs.publish import push_branch
from puffin.vcs.remote import prepare_remote


def commit(path, msg):
    git(path, 'commit', '--allow-empty', '-m', msg, config=('user.name=puffin', 'user.email=a@b.invalid'))
    return git_text(path, 'rev-parse', 'HEAD')


@pytest.mark.parametrize('scenario', ['fast-forward', 'moved', 'unrelated', 'wrong-branch', 'unapproved-head'])
def test_review_push_requires_approved_fast_forward(remote_repo, scenario):
    url, bare, _ = remote_repo
    root = prepare_remote(url, 'root')
    old = commit(root.path, 'first PR')
    with remote_git():
        push_branch(root, old)
    follow = prepare_remote(url, 'round1', base=root.branch)
    head = commit(follow.path, 'address review')
    old_remote = old
    target = root.branch
    with remote_git():
        if scenario == 'unrelated':
            git(follow.path, 'reset', '--hard', old + '^')
            head = commit(follow.path, 'diverge')
        if scenario == 'moved':
            old_remote = commit(root.path, 'maintainer change')
            git(root.path, 'push', 'origin', f'{root.branch}:{root.branch}')
        if scenario == 'wrong-branch':
            target = 'puffin/other'
        if scenario == 'unapproved-head':
            commit(follow.path, 'after approval')
        if scenario == 'fast-forward':
            push_follow_up(follow, head, old, target)
            assert git_text(bare, 'rev-parse', target) == head
            with pytest.raises(GitError):
                push_branch(root, old)
        else:
            with pytest.raises(GitError):
                push_follow_up(follow, head, old, target)
            assert git_text(bare, 'rev-parse', root.branch) == old_remote
            assert git(bare, 'show-ref', '--verify', '--quiet', 'refs/heads/puffin/other', ok=(1,)).returncode == 1
