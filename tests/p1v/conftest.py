"""A small local checkout for the real CLI, with scripted model output only."""
import json
import subprocess
from pathlib import Path

import pytest

from puffin.cli import main


@pytest.fixture
def phase_cli(tmp_path, monkeypatch, capsys):
    config = tmp_path / 'empty.gitconfig'
    config.touch()
    monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(config))
    monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
    # Keep the worktrees in the isolated pytest workspace, outside the sample git tree.
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))
    repo = tmp_path / 'repo'
    subprocess.run(['git', 'init', '-q', '-b', 'main', str(repo)], check=True)
    subprocess.run(['git', '-C', str(repo), '-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid',
                    'commit', '--allow-empty', '-qm', 'base'], check=True)
    def invoke(outputs, *options):
        script = tmp_path / 'script.json'
        script.write_text(json.dumps(outputs), encoding='utf-8')
        rc = main(['--json', '--phases', '--worktree', '--cwd', str(repo), '--approval', 'auto',
                   '--provider', 'scripted', '--script', str(script), *options, '--', 'Fix total'])
        lines = [json.loads(s) for s in capsys.readouterr().out.splitlines()]
        assert rc == 0 and [r['type'] for r in lines] == ['run_started', 'run_finished'], lines
        report = json.loads(Path(lines[-1]['report_path']).read_bytes())
        trace = [json.loads(s) for s in Path(lines[0]['trace_path']).read_bytes().splitlines()]
        return report, trace
    return invoke
