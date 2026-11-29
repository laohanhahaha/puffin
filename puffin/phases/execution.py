"""Freeze verification inputs before executing the first subtask."""

from .config_guard import check_config
from .verification import run_command


def baseline(run):
    if 'verification' not in run.data:
        check_config(run)
        command = run.state.plan['test_command']
        first = run_command(run.agent, command, run.settings.get('test_timeout_sec', 600))
        check_config(run)
        run.data['verification'] = dict(test_command=command, status='pending', rounds=[],
                                        maxFixRounds=run.settings.get('max_fix_rounds', 3),
                                        testsBefore=first['total'], baseline=first, suspicious=False)
        run.checkpoint('baseline_finished')
    return run.data['verification']['baseline']


def execute(run):
    first = baseline(run)
    tasks = run.state.plan['subtasks']
    run.phase['stepLimit'] = 20 * len(tasks)
    if run.data.get('team', {}).get('enabled'):
        from .team_execute import execute_batches
        return execute_batches(run, first)
    for sub in tasks:
        if sub['status'] != 'done':
            execute_one(run, first, sub)
            run.checkpoint('subtask_finished')


def execute_one(run, first, sub):
    check_config(run)
    run.emit('subtask_started', subtask_id=sub['id'], title=sub['title'])
    sub['status'] = 'running'
    before = run.progress.setdefault('before', run.agent.capture_workspace_snapshot())
    prompt = (f"Task: {run.state.user_request}\nSubtask {sub['id']}: {sub['title']}\nFiles: {sub['files']}\n"
              f"Acceptance: {sub['acceptance']}\nFrozen test command: {run.state.plan['test_command']}")
    if first['exitCode']:
        prompt += '\nExisting baseline failures:\n' + '\n'.join(first['failing']) + '\n' + first['outputTail']
    findings = run.data.get('team', {}).get('findings', [])
    if findings:
        prompt += '\n调查结论：\n' + '\n'.join(findings)
    answer = run.segment('execute', prompt, key=sub['id'],
                         read_only=bool(run.data.get('team', {}).get('enabled') and sub.get('kind') == 'investigate'))
    check_config(run)
    changed, _ = run.agent.diff_workspace_snapshots(before, run.agent.capture_workspace_snapshot())
    sub.update(status='done', changedFiles=changed)
    run.progress.pop('before')
    run.emit('subtask_finished', subtask_id=sub['id'], status='done', changed_files=changed)
    return answer
