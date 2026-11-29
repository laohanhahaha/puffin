import pytest

from puffin.cli import main
from puffin.phases.budget import MeteredClient, PhaseStop
from puffin.phases.engine import BUDGET
from puffin.providers.clients import FakeModelClient


def test_phases_requires_git_checkout():
    with pytest.raises(SystemExit) as caught:
        main(['--phases', 'task'])
    assert caught.value.code == 2


@pytest.mark.parametrize('label', ['plan','execute','fix','sync'])
def test_segment_budgets(label):
    steps, new_tokens = BUDGET[label]
    observed = []
    class Provider(FakeModelClient):
        def complete(self, prompt, max_new_tokens, **kwargs):
            observed.append(max_new_tokens)
            return super().complete(prompt, max_new_tokens, **kwargs)
    provider = Provider(['four'] * steps)
    phase = {'steps':0, 'tokens':0}
    totals = dict(phase, estimated=False)
    meter = MeteredClient(provider, phase, totals, {'steps':120, 'tokens':400000}, steps)
    for _ in range(steps):
        assert meter.complete('four', new_tokens) == 'four'
    with pytest.raises(PhaseStop) as caught:
        meter.complete('four', new_tokens)
    assert caught.value.reason == 'phase_budget_exhausted'
    assert observed == [new_tokens] * steps
    assert phase == {'steps':steps,'tokens':steps*2} and totals['estimated']


def test_total_budget_prefers_provider_usage():
    client=FakeModelClient(['a','b'])
    client.last_completion_metadata={'total_tokens':11}
    phase={'steps':0,'tokens':0}
    totals=dict(phase, estimated=False)
    meter=MeteredClient(client, phase, totals, {'steps':120,'tokens':10},8)
    with pytest.raises(PhaseStop) as caught:
        meter.complete('x',2048)
    assert caught.value.reason == 'run_budget_exhausted'
    assert totals == dict(steps=1,tokens=11,estimated=False)
    with pytest.raises(PhaseStop):
        meter.complete('x',2048)
    assert client.outputs==['b']


def test_one_run_shared_across_phases_and_budget_checkpoint(phase_cli, monkeypatch):
    from puffin.phases.engine import PhaseRun

    def stage(run, name):
        if name == 'profile':
            return
        run.segment('plan' if name == 'plan' else 'execute', name)

    monkeypatch.setattr(PhaseRun, 'execute_phase', stage)
    report, trace = phase_cli(['<final>ok</final>'] * 3, '--max-run-steps', '1')
    assert report['stop_reason'] == 'run_budget_exhausted' and report['checkpoint_id']
    assert report['budget']['steps'] == 1
    assert [(e['phase'], e['status']) for e in trace if e['event'] == 'phase_finished'] == [
        ('profile', 'done'), ('plan', 'done'), ('execute', 'blocked')]
    assert sum(e['event'] == 'run_started' for e in trace) == 1
    assert trace[-1]['event'] == 'run_finished'
