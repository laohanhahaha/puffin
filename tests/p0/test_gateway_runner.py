import io
import json
from pathlib import Path

import pytest

from puffin import cli

from .conftest import git


def test_scripted_delivery_and_redacted_approval(repo, tmp_path, monkeypatch, capsys):
    secret = 'scripted-demo-test-value'
    monkeypatch.setenv('P1G_DEMO_TOKEN', secret)
    args = {'path': 'new.txt', 'content': secret}
    script = tmp_path / 'steps.json'
    script.write_text(json.dumps(['<tool>' + json.dumps({'name': 'write_file', 'args': args}) + '</tool>',
                                  '<final>done</final>']), encoding='utf-8')
    monkeypatch.setattr('sys.stdin', io.StringIO('yes\n'))
    assert cli.main(['--json', '--worktree', '--cwd', str(repo), '--provider', 'scripted',
                     '--script', str(script), '--', 'demo']) == 0
    start, end = map(json.loads, capsys.readouterr().out.splitlines())
    assert git(repo, 'show', end['change_summary']['head_sha'] + ':new.txt') == secret
    raw = Path(start['trace_path']).read_text(encoding='utf-8')
    assert secret not in raw
    request, = [e for e in map(json.loads, raw.splitlines()) if e['event'] == 'approval_requested']
    assert request['run_id'] == start['run_id'] and request['requested_at']
    assert request['title'] and '<redacted>' in request['detail']
    assert request['args'] == {'path': 'new.txt', 'content': '<redacted>'}


@pytest.mark.parametrize('content', [None, '{', '{}', '[5]', '[]'])
def test_invalid_script_is_json_error(repo, tmp_path, capsys, content):
    script = tmp_path / 'script.json'
    if content is not None:
        script.write_text(content, encoding='utf-8')
    assert cli.main(['--cwd', str(repo), '--json', '--provider', 'scripted', '--script', str(script), 'demo']) == 1
    error, = map(json.loads, capsys.readouterr().out.splitlines())
    assert error['type'] == 'error' and 'script' in error['error']
