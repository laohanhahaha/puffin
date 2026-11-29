import json
from datetime import datetime

import pytest

from .conftest import make_agent, trace


@pytest.mark.parametrize('answer', [True, False, 'yes', 1])
def test_handler_controls_tool_with_strict_boolean(repo, answer):
    agent = make_agent(repo, approval_handler=lambda request: answer)
    agent.run_tool('write_file', {'path': 'new', 'content': 'new'})
    assert (repo / 'new').exists() is (answer is True)
    assert not list((repo / '.puffin/runs').glob('*/trace.jsonl'))


def test_handler_failure_redacted_request_and_trace(repo, monkeypatch):
    value = 'fixture-secret-123456'
    monkeypatch.setenv('P0_TEST_TOKEN', value)
    requests = []

    def handler(request):
        requests.append(request)
        raise ValueError(value)

    agent = make_agent(repo, ['<tool>{"name":"write_file","args":{"path":"new","content":"' + value + '"}}</tool>',
                              '<final>done</final>'], approval_handler=handler)
    agent.ask('demo')
    request, = requests
    assert request['id'].startswith('appr_') and request['run_id'] == agent.current_task_state.run_id
    assert request['category'] == 'tool' and request['tool'] == 'write_file'
    assert request['args']['content'] == '<redacted>' and request['title'] and request['detail']
    assert datetime.fromisoformat(request['requested_at'])
    events = [e for e in trace(agent) if e['event'].startswith('approval_')]
    assert [e['event'] for e in events] == ['approval_requested', 'approval_decided']
    assert all(e['id'] == request['id'] for e in events)
    assert events[-1]['decision'] == 'rejected' and events[-1]['error'] == '<redacted>'
    assert value not in json.dumps([request, events]) and not (repo / 'new').exists()


@pytest.mark.parametrize('policy,readonly,expected', [('auto', False, True), ('never', False, False), ('auto', True, False)])
def test_policy_precedes_handler(repo, policy, readonly, expected):
    calls = []
    agent = make_agent(repo, approval_policy=policy, read_only=readonly, approval_handler=calls.append)
    assert agent.approve('write_file', {}) is expected and not calls


def test_default_handler_reads_terminal(repo, monkeypatch):
    prompts = []
    monkeypatch.setattr('builtins.input', lambda prompt: prompts.append(prompt) or 'yes')
    assert make_agent(repo).approve('write_file', {'path': 'x'})
    assert prompts == ['approve write_file {"path": "x"}? [y/N] ']
