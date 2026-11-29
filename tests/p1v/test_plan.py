import json

import pytest

from puffin.phases.plan import parse_plan


def proposed():
    return dict(goal='Fix total', subtasks=[dict(id='s1', title='Fix', files=['src/calc.py'], acceptance='green',
                                                 status='pending')], test_command='pytest -q', docs_to_update=[])


@pytest.mark.parametrize('wrap', ['{}', '<final>{}</final>', '```json\n{}\n```'])
def test_parse_plan_and_freeze_configured_command(wrap):
    plan = parse_plan(wrap.format(json.dumps(proposed())), {'testCommandSource':'configured','testCommand':'python -m pytest tests'})
    assert plan == {**proposed(), 'test_command':'python -m pytest tests'}


@pytest.mark.parametrize('field,value', [('files',['../outside']), ('files',['C:/outside']), ('files',['dir\\x']),
                                        ('files',['/abs']), ('files','a'), ('title',' '), ('status','done')])
def test_invalid_subtask(field,value):
    obj=proposed()
    obj['subtasks'][0][field]=value
    with pytest.raises(ValueError):
        parse_plan(json.dumps(obj), {'testCommandSource':'inferred'})


def test_plan_rewrites_and_denies_mutation(phase_cli, monkeypatch):
    import sys
    from io import StringIO
    # Inspect the validated plan before execution can advance a subtask's status.
    monkeypatch.setattr(sys, 'stdin', StringIO('n\n'))
    obj = proposed()
    report, trace = phase_cli(['<tool>{"name":"write_file","args":{"path":"p.py","content":"wrong"}}</tool>',
                               '<final>invalid</final>', json.dumps(obj)], '--approval', 'ask')
    assert next(e for e in trace if e['event'] == 'tool_executed')['tool_error_code'] == 'tool_not_allowed'
    assert report['task_state']['plan'] == obj
    assert report['task_state']['plan'] == next(e['plan'] for e in trace if e['event'] == 'plan_ready')
    assert not report['change_summary'].get('head_sha')


def test_invalid_plan_exhausts_plan_budget(phase_cli):
    report, trace = phase_cli(['<final>invalid</final>'] * 8)
    assert report['stop_reason'] == 'plan_invalid'
    assert sum(e['event'] == 'model_requested' for e in trace) == 8


def test_plan_refusal_stops_before_execute(phase_cli, monkeypatch):
    import sys
    from io import StringIO
    monkeypatch.setattr(sys, 'stdin', StringIO('n\n'))
    report, trace = phase_cli([json.dumps(proposed())], '--approval', 'ask')
    assert report['stop_reason'] == 'plan_rejected'
    assert not report['change_summary'].get('head_sha')
    assert not any(e.get('phase') == 'execute' for e in trace)
    assert json.loads(next(e['detail'] for e in trace if e['event'] == 'approval_requested')) == proposed()


@pytest.mark.parametrize(('reply', 'next_phase'), [('y\n', 'execute'), ('', None)])
def test_plan_approval_or_eof(phase_cli, monkeypatch, reply, next_phase):
    import sys
    from io import StringIO
    monkeypatch.setattr(sys, 'stdin', StringIO(reply))
    report, trace = phase_cli([json.dumps(proposed())], '--approval', 'ask')
    started = [e['phase'] for e in trace if e['event'] == 'phase_started']
    assert ('execute' in started) == (next_phase == 'execute')
    assert (report['stop_reason'] == 'plan_rejected') == (not reply)
    assert [e['category'] for e in trace if e['event'] == 'approval_requested'] == ['plan']


def test_plan_prefix_lists_only_read_tools(phase_cli, monkeypatch):
    from puffin.providers.clients import FakeModelClient
    original = FakeModelClient.complete
    prompts = []

    def capture(self, prompt, *args, **kwargs):
        prompts.append(prompt)
        return original(self, prompt, *args, **kwargs)

    monkeypatch.setattr(FakeModelClient, 'complete', capture)
    phase_cli(['invalid'] * 8)
    prefix = prompts[0].split('Repository profile:')[0]
    for tool in ('list_files', 'read_file', 'search'):
        assert f'- {tool}(' in prefix
    for tool in ('write_file', 'patch_file', 'run_shell', 'delegate'):
        assert tool not in prefix


def test_plan_repair_names_the_missing_field_and_shows_valid_shape(phase_cli, monkeypatch):
    from puffin.providers.clients import FakeModelClient

    original = FakeModelClient.complete
    prompts = []

    def capture(self, prompt, *args, **kwargs):
        prompts.append(prompt)
        return original(self, prompt, *args, **kwargs)

    monkeypatch.setattr(FakeModelClient, 'complete', capture)
    invalid = proposed()
    del invalid['subtasks'][0]['acceptance']
    phase_cli([json.dumps(invalid), json.dumps(proposed())], '--approval', 'never')
    assert 'subtasks[0].acceptance' in prompts[1]
    assert '<final>{"goal":' in prompts[0]
    assert '"status":"pending"' in prompts[0]
