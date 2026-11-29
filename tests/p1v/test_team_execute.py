"""Full local CLI and Git integration for Team execution and handoff to delivery."""
import json
import subprocess
from pathlib import Path

from test_execution import segmented_plan


def tool(name, **args):
    return '<tool>' + json.dumps(dict(name=name, args=args)) + '</tool>'


def test_parent_picks_in_order_then_runs_dependent_task(phase_cli):
    script = segmented_plan()
    plan = json.loads(script['plan'][0])
    plan['subtasks'].append(dict(id='three', title='combine', files=['result.md'], acceptance='available',
                                 depends_on=['one', 'two'], status='pending'))
    script['plan'] = [json.dumps(plan)]
    script['execute']['three'] = [tool('read_file', path='two.md'), tool('write_file', path='result.md', content='three'),
                                  '<final>combined</final>']
    report, rows = phase_cli(script, '--team', '2')
    assert report['status'] == 'completed', report['final_answer']
    summary = report['change_summary']
    work = Path(summary['worktree_path'])
    def git(*args):
        return subprocess.check_output(['git', '-C', str(work), *args], text=True).strip()
    assert git('rev-parse', 'HEAD') == summary['head_sha']
    assert git('log', '--reverse', '--format=%s', summary['base_sha'] + '..HEAD').splitlines() == [
        'puffin(one): one', 'puffin(two): two', 'puffin(three): combine']
    assert {f['path'] for f in summary['changed_files']} == {'one.md', 'two.md', 'result.md'}
    assert report['budget']['steps'] == 8
    for row in report['team']['children']:
        assert row['merged'] and row['steps'] == 2
        assert report['budget']['children'][row['runId']]['tokens'] == row['tokens']
        assert (work.parents[1] / 'archive' / row['runId'] / 'runs' / 'trace.jsonl').is_file()
        assert git('rev-parse', 'puffin/' + row['runId']) == row['head']
    assert [e['event'] for e in rows if e['event'].startswith(('child_', 'team_batch', 'subtask_merged'))] == [
        'team_batch_started', 'child_run_started', 'child_run_started', 'child_run_finished', 'child_run_finished',
        'subtask_merged', 'subtask_merged', 'team_batch_finished', 'team_batch_started', 'team_batch_finished']


def test_unplanned_conflict_aborts_then_redoes_in_parent(phase_cli):
    script = segmented_plan()
    for key in ('one', 'two'):
        script['execute'][key] = [tool('write_file', path='shared.md', content=key), '<final>done</final>']
    report, rows = phase_cli(script, '--team', '2')
    assert report['status'] == 'completed', report['final_answer']
    work = Path(report['change_summary']['worktree_path'])
    assert (work / 'shared.md').read_text() == 'two'
    assert [r['files'] for r in rows if r['event'] == 'subtask_conflict'] == [['shared.md']]
    assert report['team']['children'][1]['status'] == 'conflict'
    assert report['budget']['steps'] == 7
    assert subprocess.run(['git', '-C', str(work), 'rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD']).returncode == 1


def test_resume_mid_merge_preserves_old_children_and_replays_only_open_batch(phase_cli, monkeypatch, capsys):
    import pytest

    from puffin.cli import main
    from puffin.phases import team_execute

    script = segmented_plan()
    plan = json.loads(script['plan'][0])
    initial = dict(id='start', title='start', files=[], acceptance='ready', status='pending')
    plan['subtasks'].insert(0, initial)
    script['execute']['start'] = [tool('write_file', path='start.md', content='start'), '<final>ready</final>']
    script['plan'] = [json.dumps(plan)]
    ids = []
    original = team_execute.merge_child
    def interrupt(info, *args):
        original(info, *args)
        ids.append(info.run_id)
        raise KeyboardInterrupt
    with monkeypatch.context() as patch:
        patch.setattr(team_execute, 'merge_child', interrupt)
        with pytest.raises(KeyboardInterrupt):
            phase_cli(script, '--team', '2')
    capsys.readouterr()
    assert main(['--json', '--resume', ids[0]]) == 0
    start, finish = map(json.loads, capsys.readouterr().out.splitlines())
    report = json.loads(Path(finish['report_path']).read_bytes())
    assert report['status'] == 'completed', report['final_answer']
    assert report['budget']['steps'] == 11
    rows = report['team']['children']
    assert [(r['status'], r['runId'][-2:]) for r in rows] == [
        ('abandoned', '01'), ('abandoned', '01'), ('completed', '02'), ('completed', '02')]
    work = Path(report['change_summary']['worktree_path'])
    assert all((work.parent / r['runId'] / '.git').is_file() for r in rows[:2])
    trace = [json.loads(line) for line in Path(start['trace_path']).read_bytes().splitlines()]
    assert [r['batch'] for r in trace if r['event'] == 'team_batch_started'] == [1, 2, 2]
    assert subprocess.check_output(['git', '-C', str(work), 'rev-list', '--count', 'main..HEAD'], text=True).strip() == '3'


def test_failed_child_does_not_hide_successful_sibling(phase_cli):
    script = segmented_plan()
    script['execute']['one'] = []
    report, trace = phase_cli(script, '--team', '2')
    assert report['stop_reason'] == 'model_error'
    assert report['team']['children'][1]['merged']
    assert [r['subtask_id'] for r in trace if r['event'] == 'subtask_merged'] == ['two']
    assert [f['path'] for f in report['change_summary']['changed_files']] == ['two.md']


def test_investigations_feed_later_parent_prompt(phase_cli, monkeypatch):
    from puffin.providers.phase_script import PhaseScript

    script = segmented_plan()
    plan = json.loads(script['plan'][0])
    for task in plan['subtasks']:
        task.update(kind='investigate', files=[])
        script['execute'][task['id']] = ['<final>finding-' + task['id'] + '</final>']
    plan['subtasks'].append(dict(id='summary', title='summary', files=[], status='pending',
                                 kind='investigate', depends_on=['one', 'two'], acceptance='summary'))
    script['plan'] = [json.dumps(plan)]
    script['execute']['summary'] = ['<final>findings confirmed</final>']
    prompts = []
    original = PhaseScript.complete
    def observe(self, prompt, *args, **kwargs):
        prompts.append(prompt)
        return original(self, prompt, *args, **kwargs)
    monkeypatch.setattr(PhaseScript, 'complete', observe)
    report, _ = phase_cli(script, '--team', '2')
    assert report['team']['findings'] == ['finding-one', 'finding-two', 'findings confirmed']
    assert any('调查结论：\nfinding-one\nfinding-two' in prompt for prompt in prompts)
