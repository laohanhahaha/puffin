import io
import json
from pathlib import Path

import pytest

from puffin import FakeModelClient, cli

from .test_delivery import FINAL, WRITE


def model(monkeypatch, outputs):
    monkeypatch.setattr(cli, '_build_model_client', lambda args: FakeModelClient(outputs))


def test_cli_json_delivery_protocol(repo, monkeypatch, capsys):
    model(monkeypatch, [WRITE, '<final>你好</final>'])
    assert cli.main(['--json','--approval','auto','--worktree','--cwd',str(repo),'任务']) == 0
    raw = capsys.readouterr().out
    assert raw.isascii()
    start, finish = map(json.loads, raw.splitlines())
    assert start.keys() == {'type','schema_version','run_id','workspace','run_dir','trace_path','worktree'}
    assert finish.keys() == {'type','schema_version','run_id','status','stop_reason','final_answer','report_path','change_summary'}
    assert (start['type'],finish['type']) == ('run_started','run_finished')
    assert start['schema_version'] == finish['schema_version'] == 1 and start['run_id'] == finish['run_id']
    path = Path(start['workspace'])
    assert path == Path(start['worktree']['path']) and Path(start['run_dir']) == path / '.puffin/runs' / start['run_id']
    assert Path(start['trace_path']).is_file() and finish['final_answer'] == '你好'
    summary = json.loads(Path(finish['report_path']).read_text(encoding='utf-8'))['change_summary']
    assert summary == finish['change_summary'] and summary['base_sha'] == start['worktree']['base_sha']
    assert summary['branch'] == start['worktree']['branch']


def test_cli_json_creation_error(tmp_path, capsys):
    assert cli.main(['--worktree','--json','--cwd',str(tmp_path),'task']) == 1
    error, = map(json.loads, capsys.readouterr().out.splitlines())
    assert error['type'] == 'error' and error['error'] and error['schema_version'] == 1


def test_cli_json_requires_prompt():
    with pytest.raises(SystemExit) as exc:
        cli.main(['--json'])
    assert exc.value.code == 2


@pytest.mark.parametrize('response', ['yes\n', ''])
def test_cli_json_approval_only_on_stderr(repo, monkeypatch, capsys, response):
    model(monkeypatch, [WRITE, FINAL])
    monkeypatch.setattr('sys.stdin', io.StringIO(response))
    assert cli.main(['--json','--approval','ask','--cwd',str(repo),'task']) == 0
    streams = capsys.readouterr()
    start, finish = map(json.loads, streams.out.splitlines())
    assert 'approve write_file' in streams.err and (repo / 'new.txt').exists() == bool(response)
    assert start['worktree'] is None and finish['change_summary'] is None


def test_cli_json_model_failure_after_start(repo, monkeypatch, capsys):
    model(monkeypatch, [])
    assert cli.main(['--json','--cwd',str(repo),'task']) == 1
    start, error = map(json.loads, capsys.readouterr().out.splitlines())
    assert start['run_id'] == error['run_id'] and error['type'] == 'error'


def test_human_cli_prints_delivery_only_for_worktree(repo, monkeypatch, capsys):
    model(monkeypatch, [FINAL])
    assert cli.main(['--cwd',str(repo),'task']) == 0
    normal = capsys.readouterr().out
    assert normal.endswith('\n\ndone\n') and 'delivery:' not in normal
    model(monkeypatch, [WRITE, FINAL])
    assert cli.main(['--worktree','--approval','auto','--cwd',str(repo),'task']) == 0
    last = capsys.readouterr().out.splitlines()[-1]
    assert 'delivery:' in last and 'puffin/run_' in last and '+1 -0' in last
