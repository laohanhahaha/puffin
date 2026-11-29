"""Journal a batch outside the checkout so an interrupted attempt can be replayed."""
import json

from ..run_store import RunStore
from ..vcs.archive import _inside
from ..vcs.credentials import puffin_home
from ..vcs.delivery import _RUNTIME_DIRS
from ..vcs.git import GitError, git, git_text
from ..vcs.worktree import verify_checkout
from .resume import control_dir
from .team_spec import child_id


def journal(run):
    return _inside(control_dir(run.state.run_id) / 'team-batch.json', puffin_home())


def begin(run, number, ids, base, allowance):
    attempts = run.progress.setdefault('team_attempts', {})
    attempt = attempts.get(str(number), 0) + 1
    attempts[str(number)] = attempt
    entry = dict(number=number, ids=ids, attempt=attempt, base=base, allowance=allowance,
                 findings=len(run.data['team']['findings']), offsets=dict(run.offsets))
    RunStore._write_json_atomic(journal(run), entry)
    return attempt


def rewind_checkout(run, base, children):
    work = run.agent.worktree
    verify_checkout(work)
    if git(work.path, 'rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD', ok=(0, 1)).returncode == 0:
        pending = git_text(work.path, 'rev-parse', 'CHERRY_PICK_HEAD')
        if not any(git_text(work.path, 'rev-parse', '--verify', 'refs/heads/puffin/' + child, ok=(0, 128)) == pending
                   for child in children):
            raise GitError('unexpected cherry-pick during team resume')
        git(work.path, 'cherry-pick', '--abort')
    if git(work.path, 'merge-base', '--is-ancestor', base, 'HEAD', ok=(0, 1)).returncode:
        raise GitError('parent checkout diverged from the batch base')
    allowed = {work.run_id, *children}
    for sha in git_text(work.path, 'rev-list', base + '..HEAD').splitlines():
        trailer = git_text(work.path, 'log', '-1', '--format=%(trailers:key=Puffin-Run-Id,valueonly)', sha).strip()
        if trailer not in allowed:
            raise GitError('unexpected commit after the batch base')
    paths = ('.', *(':(exclude)' + p for p in _RUNTIME_DIRS))
    # Preserve any partially written serial redo without relocating live runtime artifacts.
    if git(work.path, 'status', '--porcelain', '--', *paths).stdout:
        git(work.path, 'stash', 'push', '--include-untracked', '-m', 'interrupted batch ' + work.run_id,
            '--', *paths, config=('user.name=puffin', 'user.email=puffin@localhost'))
    git(work.path, 'reset', '--keep', base)


def recover(run, tasks, collect):
    path = journal(run)
    if not path.exists():
        return
    entry = json.loads(path.read_bytes())
    number, attempt, ids = entry['number'], entry['attempt'], entry['ids']
    if run.progress.get('team_finished', 0) >= number:
        # The boundary was saved before the journal was removed.
        path.unlink()
        return
    if ids != run.data['team']['batches'][number - 1]:
        raise ValueError('batch journal does not match the approved plan')
    allocation = entry['allowance']
    children = [child_id(run.state.run_id, key, attempt) for key in ids] if allocation else []
    rewind_checkout(run, entry['base'], children)
    team = run.data['team']
    for key, child in zip(ids, children, strict=False):
        row = next((row for row in team['children'] if row['runId'] == child), None)
        if row is None:
            row, _ = collect(run, tasks[key], child, 0, allocation)
        row.update(status='abandoned', merged=False)
        run.emit('child_run_abandoned', child_id=child, subtask_id=key, batch=number)
    for key in ids:
        tasks[key]['status'] = 'pending'
        tasks[key].pop('changedFiles', None)
    del team['findings'][entry['findings']:]
    run.progress.pop('before', None)
    run.offsets = entry['offsets']
    run.progress.setdefault('team_attempts', {})[str(number)] = attempt
    run.checkpoint('team_batch_abandoned')
    path.unlink()
