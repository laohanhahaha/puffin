"""Finalize one run inside its explicitly registered worktree."""
from contextlib import nullcontext

from .credentials import remote_git
from .git import GitError, changed_files, commit_changes, git, git_text, numstat
from .publish import deliver_remote
from .worktree import verify_checkout

_RUNTIME_DIRS = ('.puffin/runs', '.puffin/sessions', '.puffin/memory')


def deliver(agent, state):
    info = agent.worktree
    if info is None or agent.read_only or agent.depth != 0:
        return
    with remote_git(info.remote) if info.remote else nullcontext():
        _commit(agent, state, info)
        if getattr(agent, 'review_context', None):
            from .review import deliver_review
            agent.delivery = deliver_review(agent, state, info)
        elif info.remote:
            agent.delivery = deliver_remote(agent, state, info)
        elif getattr(state, 'phase_data', None) is not None and state.status == 'completed':
            from ..phases.sync import local_reason
            reason = local_reason(state.phase_data) or ('本地项目，只做本地提交。' if agent.change_summary.get('head_sha')
                                                      else '这次运行没有产生改动，没有提交。')
            agent.delivery = dict(kind='local', reason=reason, manualCommands=[])


def _commit(agent, state, info, *, subtask=None):
    stat = dict(files=0, additions=0, deletions=0)
    summary = dict(base_sha=info.base_sha, branch=info.branch, worktree_path=str(info.path),
                   changed_files=[], diff_stat=stat)
    status = 'no_changes'
    try:
        if agent.root.resolve() != info.path or state.run_id != info.run_id:
            raise GitError('worktree does not match the active run')
        verify_checkout(info)
        # Tools may already have staged a runtime file. Exclude it from the index too.
        git(info.path, 'reset', '--quiet', 'HEAD', '--', *_RUNTIME_DIRS)
        git(info.path, 'add', '-A', '--', '.', *(':(exclude)' + p for p in _RUNTIME_DIRS))
        staged = git(info.path, 'diff', '--cached', '--quiet', '--no-ext-diff', '--', ok=(0, 1))
        if staged.returncode:
            subject = agent.redact_text(state.user_request).partition('\n')[0].strip()[:60]
            tasks = ''
            if getattr(state, 'plan', None):
                subject = agent.redact_text(state.plan['goal']).splitlines()[0][:60]
                tasks = ''.join(f"- [{s['status']}] {s['title']}\n" for s in state.plan['subtasks']) + '\n'
            message = agent.redact_text(f'puffin: {subject}\n\n{tasks}run_id: {state.run_id}\nstatus: {state.status}\n'
                                        f'stop_reason: {state.stop_reason}\n\nPuffin-Run-Id: {state.run_id}\n')
            if subtask:
                subject = agent.redact_text(subtask['title']).splitlines()[0][:60]
                task_id = agent.redact_text(subtask['id']).splitlines()[0]
                message = f"puffin({task_id}): {subject}\n\nPuffin-Run-Id: {state.run_id}\n"
            message_path = agent.run_store.run_dir(state) / 'commit_message.txt'
            if message_path.resolve() != info.path / '.puffin/runs' / state.run_id / 'commit_message.txt':
                raise GitError('commit message path is outside the run directory')
            message_path.write_bytes(message.encode('utf-8'))
            head, source = commit_changes(info.path, message_path)
            status = 'committed'
            summary.update(head_sha=head, author_source=source, commit_message=git_text(info.path, 'log', '-1', '--format=%B', head))
        elif (getattr(state, 'phase_data', None) or {}).get('team', {}).get('enabled'):
            head = git_text(info.path, 'rev-parse', 'HEAD')
            if head != info.base_sha:
                status = 'committed'
                summary.update(head_sha=head, commit_message=git_text(info.path, 'log', '-1', '--format=%B', head))
        if status == 'committed':
            rows = numstat(info.path, info.base_sha, head)
            stat.update(files=len(rows), additions=sum(v[0] for v in rows.values()), deletions=sum(v[1] for v in rows.values()))
            summary['changed_files'], clipped = changed_files(info.path, info.base_sha, head, rows)
            if clipped:
                summary['hunks_truncated'] = True
    except (OSError, ValueError, GitError) as exc:
        status = 'failed'
        summary['commit_error'] = agent.redact_text(str(exc))
    agent.change_summary = summary
    event = dict(status=status, head_sha=summary.get('head_sha'), **stat)
    if 'commit_error' in summary:
        event['error'] = summary['commit_error']
    agent.emit_trace(state, 'worktree_commit', event)
