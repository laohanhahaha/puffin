import json
from pathlib import Path

import pytest

from puffin.cli import main


def segmented_plan():
    subtasks = [dict(id=s, title=s, files=[s+'.md'], acceptance='documented', status='pending') for s in ('one','two')]
    plan = dict(goal='Document the change', subtasks=subtasks, docs_to_update=[], test_command='echo 1 passed in 0.01s')
    def write(name):
        return '<tool>'+json.dumps(dict(name='write_file',args=dict(path=name+'.md',content=name)))+'</tool>'
    return dict(plan=[json.dumps(plan)], execute={s:[write(s),'<final>done</final>'] for s in ('one','two')})


def test_subtasks_resume_same_trace_and_count_budget(phase_cli, capsys):
    report, before = phase_cli(segmented_plan(), '--max-run-steps', '3', '--max-run-tokens', '90000')
    run_id = report['run_id']
    assert report['stop_reason'] == 'run_budget_exhausted'
    assert report['plan']['subtasks'][0]['changedFiles'] == ['one.md']
    assert 'head_sha' not in report['change_summary']
    assert main(['--json', '--resume', run_id]) == 1
    error = json.loads(capsys.readouterr().out)
    assert error['type'] == 'error' and error['run_id'] == run_id
    assert '--max-run-steps' in error['error'] and '3' in error['error']
    assert main(['--json', '--resume', run_id, '--max-run-steps', '6']) == 0
    started, finished = map(json.loads, capsys.readouterr().out.splitlines())
    rows = [json.loads(line) for line in Path(started['trace_path']).read_bytes().splitlines()]
    assert rows[:len(before)] == before and rows[len(before)]['event'] == 'run_resumed'
    final = json.loads(Path(finished['report_path']).read_bytes())
    assert final['run_id'] == run_id and final['budget']['steps'] == 5
    assert [(s['status'], s['changedFiles']) for s in final['plan']['subtasks']] == [('done',['one.md']), ('done',['two.md'])]
    assert [e['subtask_id'] for e in rows if e['event'] == 'subtask_finished'] == ['one','two']
    assert 'head_sha' in final['change_summary']
    assert final['status'] == 'completed' and final['verification']['status'] == 'passed'
    assert final['sync_check']['tests'] == final['sync_check']['docs'] == 'unchanged_with_reason'
    assert final['change_summary']['commit_message'].startswith('puffin: Document the change')
    assert '- [done] two' in final['change_summary']['commit_message']
    assert final['verification']['baseline']['exitCode'] == 0
    assert final['budget']['stepLimit'] == 6 and final['budget']['tokenLimit'] == 90000


def test_resume_raise_only_token_limit(phase_cli, capsys):
    report, _ = phase_cli(segmented_plan(), '--max-run-steps', '15', '--max-run-tokens', '1')
    assert report['stop_reason'] == 'run_budget_exhausted'
    run_id = report['run_id']
    assert main(['--json', '--resume', run_id]) == 1
    error = json.loads(capsys.readouterr().out)['error']
    assert '--max-run-tokens' in error and str(report['budget']['tokens']) in error
    assert main(['--json', '--resume', run_id, '--max-run-tokens', '90000']) == 0
    finished = json.loads(capsys.readouterr().out.splitlines()[-1])
    final = json.loads(Path(finished['report_path']).read_bytes())
    assert final['budget']['stepLimit'] == 15 and final['budget']['steps'] == 6
    assert final['budget']['tokens'] > report['budget']['tokens']


def test_interrupt_at_subtask_boundary_keeps_remaining_budget(phase_cli, monkeypatch, capsys):
    from puffin.phases.engine import PhaseRun

    original = PhaseRun.checkpoint
    run_ids = []
    def interrupt(run, trigger):
        original(run, trigger)
        if trigger == 'subtask_finished':
            run_ids.append(run.state.run_id)
            raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(PhaseRun, 'checkpoint', interrupt)
        with pytest.raises(KeyboardInterrupt):
            phase_cli(segmented_plan(), '--max-run-steps', '7')
    capsys.readouterr()
    assert main(['--json', '--resume', run_ids[0]]) == 0
    started, finished = map(json.loads, capsys.readouterr().out.splitlines())
    report = json.loads(Path(finished['report_path']).read_bytes())
    assert report['budget']['steps'] == 5 and report['budget']['stepLimit'] == 7
    rows = [json.loads(line) for line in Path(started['trace_path']).read_bytes().splitlines()]
    assert [r['subtask_id'] for r in rows if r['event'] == 'subtask_finished'] == ['one', 'two']
    assert {r.get('trigger') for r in rows if r['event'] == 'checkpoint_created'} >= {
        'profile_finished', 'plan_finished', 'baseline_finished', 'subtask_finished', 'execute_finished'}


def test_docker_resume_recreates_container_and_keeps_mode(phase_cli, tmp_path, monkeypatch, capsys):
    import subprocess
    repo = tmp_path / 'repo'
    (repo / 'requirements.txt').touch()
    for args in (['add', 'requirements.txt'], ['-c','user.name=puffin','-c','user.email=t@local.invalid','commit','-qm','python project']):
        subprocess.run(['git','-C',str(repo),*args], check=True)
    monkeypatch.setenv('PUFFIN_DOCKER', str(Path(__file__).resolve().parents[1] / 'p1s/fake_docker.py'))
    scenario = tmp_path / 'docker.json'
    scenario.write_text(json.dumps({'agent': {'stdout':'1 passed'}}))
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_SCENARIO', str(scenario))
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_LOG', str(tmp_path / 'docker.log'))
    report, trace = phase_cli(segmented_plan(), '--sandbox', 'docker', '--max-run-steps', '3')
    assert report['stop_reason'] == 'run_budget_exhausted' and trace[-1]['event'] == 'sandbox_removed'
    run_id = report['run_id']
    assert main(['--json', '--resume', run_id, '--sandbox', 'none', '--max-run-steps', '8']) == 1
    capsys.readouterr()
    assert main(['--json', '--resume', run_id, '--max-run-steps', '8']) == 0
    started, finished = map(json.loads, capsys.readouterr().out.splitlines())
    final = json.loads(Path(finished['report_path']).read_bytes())
    assert final['status'] == 'completed' and final['sandbox'] == 'docker'
    events = [json.loads(row)['event'] for row in Path(started['trace_path']).read_bytes().splitlines()]
    assert events.count('sandbox_started') == events.count('sandbox_removed') == 2
