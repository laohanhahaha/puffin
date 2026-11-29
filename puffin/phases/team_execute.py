"""Run independent child processes against one batch base, then integrate in plan order."""
import json
import subprocess
import sys
from pathlib import Path

from ..vcs.archive import _inside, archive_worktree
from ..vcs.credentials import puffin_home
from ..vcs.delivery import _commit
from ..vcs.git import GitError, git_text
from .budget import PhaseStop
from .config_guard import check_config
from .execution import execute_one
from .team_merge import merge_child
from .team_recovery import begin, journal, recover
from .team_spec import allocate, write_spec


def artifact_dir(child):
    home = puffin_home()
    return _inside(home / 'worktrees' / child / '.puffin' / 'runs' / child, home)


def start_children(run, specs):
    processes = []
    try:
        for task, spec in specs:
            trace = artifact_dir(spec.stem) / 'trace.jsonl'
            proc = subprocess.Popen([sys.executable, '-m', 'puffin', '--json', '--child', str(spec)],
                                    cwd=Path(__file__).resolve().parents[2], stdin=subprocess.DEVNULL,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            processes.append(proc)
            run.emit('child_run_started', child_id=spec.stem, subtask_id=task['id'], trace_path=str(trace))
        return [proc.wait() for proc in processes]
    finally:
        for proc in processes:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


def child_result(run, task, child, code, allocation):
    kind = task.get('kind', 'edit')
    try:
        report = json.loads(_inside(artifact_dir(child) / 'report.json', puffin_home()).read_bytes())
        if (report['run_id'], report['parent_run_id'], report['subtask_id'], report['kind']) != (
                child, run.state.run_id, task['id'], kind):
            raise ValueError('child report identity mismatch')
        usage = report['budget']
        if any(type(usage[k]) is not int or usage[k] < 0 for k in ('steps', 'tokens')):
            raise ValueError('invalid child usage')
        status = report['status']
        if code and status == 'completed':
            raise ValueError('child exited unsuccessfully')
        summary = report.get('change_summary') or {}
        changed = [f['path'] for f in summary.get('changed_files', [])]
        head = summary.get('head_sha')
    except (OSError, ValueError, KeyError, TypeError):
        # With no trustworthy report, retain the full reservation in the parent budget.
        usage = dict(allocation, estimated=True)
        status, head, changed = 'failed', None, []
        report = dict(stop_reason='child_failed', final_answer='子运行未生成可用报告。')
    totals = run.data['budget']
    totals.setdefault('children', {})[child] = {k: usage[k] for k in ('steps', 'tokens')}
    for key in ('steps', 'tokens'):
        totals[key] += usage[key]
        run.phase[key] += usage[key]
    totals['estimated'] |= usage.get('estimated', False)
    row = dict(runId=child, subtaskId=task['id'], kind=kind, status=status, steps=usage['steps'],
               tokens=usage['tokens'], changedFiles=changed, head=head, merged=False)
    run.data['team']['children'].append(row)
    run.emit('child_run_finished', child_id=child, subtask_id=task['id'], status=status,
             steps=row['steps'], tokens=row['tokens'], changed_files=changed, head=head)
    return row, report


def finding(run, answer):
    run.data['team']['findings'].append(run.agent.redact_text(answer)[:4000])


def serial_task(run, first, task):
    answer = execute_one(run, first, task)
    if task.get('kind') == 'investigate':
        finding(run, answer)
    else:
        _commit(run.agent, run.state, run.agent.worktree, subtask=task)
        if 'commit_error' in run.agent.change_summary:
            raise PhaseStop('commit_failed', run.agent.change_summary['commit_error'])


def integrate(run, first, specs, codes, base, allocation):
    redo = []
    failure = None
    results = [child_result(run, task, spec.stem, code, allocation)
               for (task, spec), code in zip(specs, codes, strict=True)]
    for (task, spec), (row, report) in zip(specs, results, strict=True):
        if row['status'] != 'completed':
            task['status'] = row['status']
            failure = failure or PhaseStop(report.get('stop_reason') or 'child_failed', report.get('final_answer', ''))
            continue
        if row['head']:
            conflicts = merge_child(run.agent.worktree, base, spec.stem, row['head'])
            if conflicts:
                row.update(status='conflict', conflictFiles=conflicts)
                run.emit('subtask_conflict', subtask_id=task['id'], child_id=spec.stem, files=conflicts)
                redo.append(task)
                continue
        if row['kind'] == 'investigate':
            finding(run, report['final_answer'])
        task.update(status='done', changedFiles=row['changedFiles'])
        row['merged'] = True
        run.emit('subtask_merged', subtask_id=task['id'], child_id=spec.stem, head=row['head'])
    check_config(run)
    if failure:
        raise failure
    for task in redo:
        serial_task(run, first, task)


def archive_finished(run, ids):
    for row in run.data['team']['children']:
        if row['subtaskId'] in ids and row['merged']:
            child = row['runId']
            if artifact_dir(child).exists():
                archive_worktree(child)


def execute_batches(run, first):
    tasks = {task['id']: task for task in run.state.plan['subtasks']}
    try:
        recover(run, tasks, child_result)
    except (GitError, OSError, ValueError) as exc:
        raise PhaseStop('team_recovery_failed', run.agent.redact_text(str(exc))) from exc
    for number, ids in enumerate(run.data['team']['batches'], start=1):
        if number <= run.progress.get('team_finished', 0):
            archive_finished(run, ids)
            continue
        check_config(run)
        allowance = allocate(run.data['budget'], len(ids)) if len(ids) > 1 else None
        try:
            base = git_text(run.agent.root, 'rev-parse', 'HEAD')
            attempt = begin(run, number, ids, base, allowance)
            specs = [(tasks[key], write_spec(run, tasks[key], base, allowance, attempt)) for key in ids] if allowance else []
            run.emit('team_batch_started', batch=number, child_ids=[spec.stem for _, spec in specs])
            if specs:
                integrate(run, first, specs, start_children(run, specs), base, allowance)
            else:
                for key in ids:
                    if tasks[key]['status'] != 'done':
                        serial_task(run, first, tasks[key])
            run.emit('team_batch_finished', batch=number)
            run.progress['team_finished'] = number
            run.checkpoint('team_batch_finished')
            archive_finished(run, ids)
            journal(run).unlink()
        except PhaseStop as exc:
            if exc.reason != 'run_budget_exhausted':
                archive_finished(run, ids)
            run.emit('team_batch_finished', batch=number, status='failed', stop_reason=exc.reason)
            raise
        except (GitError, OSError, ValueError) as exc:
            raise PhaseStop('team_batch_failed', run.agent.redact_text(str(exc))) from exc
