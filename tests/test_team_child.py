import json
import subprocess
import sys
from pathlib import Path

import pytest

from puffin.phases.team_spec import allocate, child_id, load_spec


@pytest.fixture
def child_lab(tmp_path, monkeypatch):
    home = tmp_path / 'home'
    monkeypatch.setenv('PUFFIN_HOME', str(home))
    monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
    monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(tmp_path / 'empty.gitconfig'))
    root = tmp_path / 'source'
    def git(*args):
        return subprocess.check_output(['git','-C',str(root),*args], text=True).strip()
    root.mkdir()
    git('init','-q','-b','main')
    git('-c','user.name=test','-c','user.email=t@local.invalid','commit','--allow-empty','-qm','base')
    revision = git('rev-parse','HEAD')
    parent = 'run_parent'
    control = home / 'phase-runs' / parent
    (control/'children').mkdir(parents=True)
    script = tmp_path/'script.json'
    script.write_text(json.dumps({'execute': {key: [f'<final>{key} done</final>'] for key in ['a','b','c']}}))
    (control/'launch.json').write_text(json.dumps({'info':{'run_id':parent, 'source':str(root),'remote':None},
                'launch':{'provider':'scripted','script':str(script),'approval':'auto'}}))
    def spec(key, kind='investigate'):
        child = child_id(parent,key,1)
        path = control/'children'/(child+'.json')
        path.write_text(json.dumps(dict(parent_run_id=parent,child_id=child,attempt=1,base=revision,
                        subtask=dict(id=key,kind=kind,title=key,files=[],acceptance='done'),
                        profile={},test_command='echo success',budget=dict(steps=5,tokens=40000),
                        findings=[], user_request='Inspect the project')))
        return path
    return home, spec, script


def test_three_child_cli_processes_create_independent_artifacts(child_lab):
    home,spec,_=child_lab
    paths=[spec(key) for key in ('a','b','c')]
    children=[subprocess.Popen([sys.executable,'-m','puffin','--json','--child',str(path)],
                               stdout=subprocess.PIPE,stderr=subprocess.PIPE) for path in paths]
    try:
        for child,path in zip(children,paths,strict=True):
            stdout,stderr=child.communicate(timeout=90)
            assert child.returncode==0, (stdout,stderr)
            start,finish=map(json.loads,stdout.splitlines())
            assert start['run_id']==finish['run_id']==path.stem
            report=json.loads(Path(finish['report_path']).read_bytes())
            assert report['kind']=='investigate' and report['parent_run_id']=='run_parent'
            assert report['status']=='completed' and report['budget']['steps']==1
            assert report['final_answer']==report['subtask_id']+' done'
            assert Path(start['trace_path']).is_file()
            assert report.get('delivery') is None
    finally:
        for child in children:
            if child.poll() is None:
                child.kill(); child.wait(timeout=10)


def test_spec_requires_registered_location_and_identity(child_lab, tmp_path):
    _,spec,_=child_lab
    path=spec('a'); copied=tmp_path/path.name; copied.write_bytes(path.read_bytes())
    with pytest.raises(ValueError): load_spec(copied)
    data=json.loads(path.read_bytes()); data['child_id']='run_other-a-01'; path.write_text(json.dumps(data))
    with pytest.raises(ValueError): load_spec(path)


def test_allocation_fits_remaining_budget_and_falls_back_below_three_steps():
    budget=dict(stepLimit=27,steps=12,tokenLimit=80200,tokens=300)
    assert allocate(budget,3)=={'steps':5,'tokens':26633}
    assert allocate(dict(budget,steps=20),3) is None


def test_edit_child_commits_only_to_its_branch(child_lab):
    home, spec, script = child_lab
    path = spec('a','edit')
    script.write_text(json.dumps({'execute': {'a': ['<tool>{"name":"write_file","args":{"path":"one.txt","content":"one"}}</tool>', '<final>finished</final>']}}))
    result = subprocess.run([sys.executable,'-m','puffin','--json','--child',str(path)], capture_output=True, timeout=90)
    assert result.returncode == 0, (result.stdout,result.stderr)
    finish = json.loads(result.stdout.splitlines()[-1]); report=json.loads(Path(finish['report_path']).read_bytes())
    assert report['status']=='completed' and report['budget']['steps']==2
    assert [f['path'] for f in report['change_summary']['changed_files']]==['one.txt']
    assert report.get('delivery') is None
    work=home/'worktrees'/path.stem
    assert subprocess.check_output(['git','-C',str(work),'rev-parse','HEAD'],text=True).strip()==report['change_summary']['head_sha']
    assert subprocess.check_output(['git','-C',str(work),'rev-parse','HEAD^'],text=True).strip()==subprocess.check_output(['git','-C',str(work),'rev-parse','main'],text=True).strip()
