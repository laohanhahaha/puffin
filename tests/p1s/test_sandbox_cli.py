"""Exercise sandbox selection and teardown through the normal one-shot CLI."""
import json
import subprocess
from pathlib import Path

import pytest

from puffin.cli import main


@pytest.mark.parametrize('language,reason', [('Python','final_answer_returned'), ('other','sandbox_image_unknown')])
def test_cli_sandbox(tmp_path, monkeypatch, capsys, language, reason):
    repo = tmp_path/'repo'
    subprocess.run(['git','init','-q','-b','main',str(repo)], check=True)
    if language == 'Python':
        (repo/'requirements.txt').touch()
    subprocess.run(['git','-C',str(repo),'add','.'], check=True)
    subprocess.run(['git','-C',str(repo),'-c','user.name=test','-c','user.email=t@local.invalid',
                    'commit','--allow-empty','-qm','initial'], check=True)
    monkeypatch.setenv('PUFFIN_HOME',str(tmp_path/'home'))
    script = tmp_path/'script.json'
    script.write_text(json.dumps(['<final>done</final>']))
    monkeypatch.setenv('PUFFIN_DOCKER',str(Path(__file__).with_name('fake_docker.py')))
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_LOG',str(tmp_path/'fake.log'))
    scenario = tmp_path/'scenario.json'
    scenario.write_text('{}')
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_SCENARIO',str(scenario))
    assert main(['--json','--sandbox','docker','--worktree','--cwd',str(repo),'--provider','scripted','--script',str(script),'--','finish']) == 0
    begin, finish = map(json.loads, capsys.readouterr().out.splitlines())
    report = json.loads(Path(finish['report_path']).read_bytes())
    assert report['sandbox'] == 'docker'
    assert report['stop_reason'] == reason
    events = [json.loads(line)['event'] for line in Path(begin['trace_path']).read_bytes().splitlines()]
    if language == 'Python':
        assert report['sandbox_detail']['network'] == 'none'
        assert all(e in events for e in ['sandbox_started','sandbox_isolated','sandbox_removed'])
    else:
        assert 'sandbox_started' not in events


def test_requires_worktree(capsys):
    with pytest.raises(SystemExit):
        main(['--sandbox','docker','--','do something'])
    assert '--sandbox docker requires' in capsys.readouterr().err
