"""Single-phase trace recorded at a18dd23, before extracting the segment loop."""
import json
import subprocess

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext


def test_single_phase_trace_matches_original(tmp_path):
    subprocess.run(['git', 'init', '-q', '-b', 'main', str(tmp_path)], check=True)
    (tmp_path / 'README.md').write_bytes(b'demo\n')
    agent = Puffin(FakeModelClient([
        '<tool>{"name":"read_file","args":{"path":"README.md","start":1,"end":1}}</tool>',
        '<final>Done.</final>',
    ]), WorkspaceContext.build(tmp_path), SessionStore(tmp_path / '.puffin/sessions'),
        approval_policy='auto', max_steps=1)
    assert agent.root == tmp_path.resolve()
    assert agent.ask('Inspect README.') == 'Done.'
    trace = agent.run_store.trace_path(agent.current_task_state)
    rows = [json.loads(line) for line in trace.read_text(encoding='utf-8').splitlines()]
    assert [(r['event'], r.get('purpose'), r.get('trigger')) for r in rows] == [
        ('run_started', None, None), ('prompt_built', None, None),
        ('model_requested', 'action', None), ('model_parsed', 'action', None),
        ('tool_executed', None, None), ('checkpoint_created', None, 'tool_executed'),
        ('prompt_built', 'finalization', None), ('model_requested', 'finalization', None),
        ('model_parsed', 'finalization', None), ('checkpoint_created', None, 'run_finished'),
        ('run_finished', None, None),
    ]
