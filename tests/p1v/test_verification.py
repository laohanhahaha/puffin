import json
import os
import py_compile
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from puffin.phases import changes
from puffin.phases import verification as v
from puffin.tools import HostExecutor
from puffin.vcs import publish


def row(n, exit_code=0, *, timeout=False):
    return dict(n=n, exitCode=exit_code, durationMs=1, timedOut=timeout, countsKnown=True,
                total=2, passed=2-int(bool(exit_code)), failed=int(bool(exit_code)), skipped=0,
                failing=['test_math.py::test_total'] if exit_code else [], outputTail='last lines')


@pytest.mark.parametrize('exits,expected', [([0], 'passed'), ([1,0], 'passed'), ([1]*4, 'failed'), ([-1], 'failed')])
def test_repair_rounds_and_delivery_gate(monkeypatch, tmp_path, exits, expected):
    result = dict(test_command='frozen', rounds=[], baseline=row(0), maxFixRounds=3, suspicious=False)
    run = SimpleNamespace(agent=SimpleNamespace(root=tmp_path, worktree=None), config_hash=None,
                          data={'verification':result}, settings={}, phase={}, emit=lambda *a, **kw: None,
                          checkpoint=lambda *a: None)
    calls = []
    def segment(label, prompt, key):
        assert label == 'fix' and 'last lines' in prompt
        calls.append(key)
    run.segment = segment
    outcomes = iter(exits)
    def command(agent, cmd, timeout):
        assert cmd == 'frozen' and timeout == 600
        code = next(outcomes)
        return row(0, code, timeout=code==-1)
    monkeypatch.setattr(v, 'run_command', command)
    monkeypatch.setattr(changes, 'suspicious_changes', lambda *args: [])
    v.repair(run)
    assert result['status'] == expected
    assert [r['n'] for r in result['rounds']] == list(range(len(exits)))
    assert calls == list(range(1, len(exits)))
    if expected == 'failed':
        state = SimpleNamespace(status='completed', phase_data=run.data)
        outcome, reason = publish.decision(run.agent, state, None, {'head_sha':'x'}, 'Title')
        assert outcome == 'skipped' and ('超时' if exits==[-1] else 'test_math.py::test_total') in reason


@pytest.mark.parametrize('text,expected', [('FAILED x::y - Error\n1 failed, 4 passed, 2 skipped, 1 error in 0.05s', (True,8,2,2)),
    ('no tests ran in 0.01s', (True,0,0,0)), ('other test framework', (False,0,0,0))])
def test_counts(text, expected):
    result = v.test_counts(text)
    assert (result['countsKnown'],result['total'],result['failed'],result['skipped']) == expected
    if 'FAILED' in text:
        assert result['failing'] == ['x::y']


def test_output_tail_is_redacted(monkeypatch):
    lines = [f'private-{n}' for n in range(230)]
    monkeypatch.setattr(v, 'run_shell_process', lambda *a:(1, '\n'.join(lines), '', False, False))
    agent = SimpleNamespace(tool_context=lambda:None, redact_text=lambda text:text.replace('private','[redacted]'))
    output = v.run_command(agent, 'test', 600)['outputTail'].splitlines()
    assert len(output)==200 and output[0]=='[redacted]-30' and output[-1]=='[redacted]-229'


def test_suspicious_counts_and_diff(tmp_path):
    from puffin.vcs.git import git, git_text
    git(tmp_path,'init','-q')
    path = tmp_path/'test_sample.py'
    path.write_bytes(b'def test_original(): pass\n')
    git(tmp_path,'add','.')
    git(tmp_path,'commit','-qm','base',config=('user.name=fixture','user.email=test@example.invalid'))
    path.write_bytes(b'@pytest.mark.skip\ndef test_other(): pass\n')
    info = SimpleNamespace(path=tmp_path, base_sha=git_text(tmp_path,'rev-parse','HEAD'), remote=None)
    reasons = changes.suspicious_changes(info, row(0), dict(row(1), total=1, skipped=1))
    assert len(reasons)==4 and all(any(text in entry for entry in reasons) for text in ('总数减少','跳过','删除测试函数','skip 标记'))


def test_fix_tool_cannot_write_config(phase_cli, tmp_path):
    plan=dict(goal='Fix', subtasks=[dict(id='s',title='Fix',files=['ok.md'],acceptance='green',status='pending')],
              test_command="python -c \"from pathlib import Path; raise SystemExit(not Path('ok.md').is_file())\"",docs_to_update=[])
    def write(path, content):
        return '<tool>'+json.dumps(dict(name='write_file',args=dict(path=path,content=content)))+'</tool>'
    script = dict(plan=[json.dumps(plan)], execute={'s':['<final>done</final>']},
                  fix=[[write('.puffin/project.json','{}'),write('ok.md','fixed'),'<final>done</final>']])
    report, trace = phase_cli(script)
    assert report['verification']['status']=='passed' and [r['exitCode'] for r in report['verification']['rounds']]==[1,0]
    item = next(e for e in trace if e['event']=='tool_executed' and e['args'].get('path')=='.puffin/project.json')
    assert item['tool_status']=='rejected' and 'project.json' in item['result']
    assert not (Path(report['change_summary']['worktree_path'])/'.puffin/project.json').exists()


def test_verify_reads_same_size_edit_with_unchanged_timestamp(tmp_path):
    import shlex
    import subprocess

    from puffin.security import shell_env

    source = tmp_path / 'value.py'
    source.write_bytes(b'answer = 1\n')
    timestamp = source.stat().st_mtime_ns
    py_compile.compile(str(source), doraise=True, invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP)
    source.write_bytes(b'answer = 2\n')
    os.utime(source, ns=(timestamp, timestamp))
    reader = tmp_path / 'read_answer.py'
    reader.write_bytes(b'from value import answer\nprint(answer)\n')
    argv = [sys.executable, reader.name]
    command = subprocess.list2cmdline(argv) if os.name == 'nt' else shlex.join(argv)
    context = SimpleNamespace(shell_executor=HostExecutor(tmp_path), shell_env=lambda: shell_env(root=tmp_path))
    agent = SimpleNamespace(tool_context=lambda: context, redact_text=str)
    row = v.run_command(agent, command, 30)
    assert row['exitCode'] == 0 and row['outputTail'].strip() == '2', row
