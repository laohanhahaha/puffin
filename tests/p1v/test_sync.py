from types import SimpleNamespace

import pytest

from puffin.phases import sync
from puffin.phases.report import pr_sections


@pytest.mark.parametrize('changes,docs,reasons,expected', [
    ({'a.py':'M','test_a.py':'A','README.md':'A'},['README.md'],{},('added','added')),
    ({'a.py':'M','test_a.py':'M','docs/guide.md':'M'},['docs/guide.md'],{},('updated','updated')),
    ({'a.py':'M'},['README.md'],{'tests_reason':'config only','docs_reason':'internal'},('unchanged_with_reason',)*2),
    ({'a.py':'M'},['README.md'],{},('missing','missing')),
    ({'README.md':'M'},[],{},('unchanged_with_reason',)*2),
])
def test_sync_classification(changes, docs, reasons, expected):
    result=sync.classify(changes,docs,reasons,1)
    assert (result['tests'],result['docs'])==expected
    if reasons:
        assert result['testsReason']=='config only' and result['docsReason']=='internal'
    if not docs:
        assert result['testsReason']=='没有改动非测试源文件' and result['docsReason']=='计划判断不涉及公开接口'


@pytest.mark.parametrize('used,rewrote,expected,additional', [(3,True,'failed',0),(2,True,'passed',1),(3,False,'passed',0)])
def test_sync_retest_obeys_shared_limit(tmp_path, monkeypatch, used, rewrote, expected, additional):
    changed={'a.py':'M'}
    monkeypatch.setattr(sync,'working_changes',lambda info:dict(changed))
    verification=dict(status='passed',maxFixRounds=3,rounds=[dict(n=n,exitCode=0) for n in range(used+1)])
    agent=SimpleNamespace(root=tmp_path, worktree=None, capture_workspace_snapshot=lambda:dict(changed),redact_text=str)
    run=SimpleNamespace(data={'verification':verification}, progress={}, agent=agent, config_hash=None, settings={},
                        state=SimpleNamespace(plan={'docs_to_update':[]}), checkpoint=lambda *a:None,emit=lambda *a,**kw:None)
    def segment(label, prompt, key):
        if rewrote:
            changed['test_a.py']='A'
        return '{"tests_reason":"internal only"}'
    def record(run,purpose):
        assert purpose=='sync'
        verification['rounds'].append(dict(n=used+1,exitCode=0))
    run.segment=segment
    monkeypatch.setattr(sync,'record_round',record)
    monkeypatch.setattr(sync,'repair',lambda run:None)
    sync.synchronize(run)
    assert len(verification['rounds'])==used+1+additional and verification['status']==expected
    assert run.data['sync_check']['tests']==('added' if rewrote else 'unchanged_with_reason')
    if expected=='failed':
        assert verification['rounds'][-1]==dict(n=3,exitCode=0)
        assert '最终版本未复测' in sync.local_reason(run.data)


def test_phase_pr_sections_render_evidence():
    plan=dict(goal='goal',subtasks=[{'title':'sum','status':'done'}])
    rows=[dict(n=n,purpose=purpose,exitCode=code,passed=1,failed=code) for n,purpose,code in [(0,'initial',1),(1,'fix',0)]]
    v=dict(test_command='pytest',status='passed',testsBefore=2,baseline={'exitCode':1},rounds=rows,suspicious=True,suspiciousReason='删除测试函数')
    check=dict(docs='unchanged_with_reason',docsReason='internal',tests='updated')
    text='\n'.join(pr_sections(dict(plan=plan,verification=v,sync_check=check)))
    assert all(s in text for s in ('goal','sum','基线','第 0 轮','修复 1 轮','[!WARNING]','删除测试函数','internal'))


def test_interrupted_sync_cannot_skip_retest(phase_cli, capsys):
    import json
    from pathlib import Path

    from puffin.cli import main
    plan = dict(goal='Cover source', subtasks=[dict(id='s',title='Change',files=['a.py'],acceptance='green',status='pending')],
                docs_to_update=[], test_command='echo 1 passed in 0.01s')
    def write(path):
        return '<tool>' + json.dumps(dict(name='write_file', args=dict(path=path,content='pass\n'))) + '</tool>'
    script = dict(plan=[json.dumps(plan)], execute={'s':[write('a.py'),'<final>done</final>']},
                  sync=[write('test_a.py'), '<final>done</final>'])
    report, _ = phase_cli(script, '--max-run-steps','4')
    assert report['stop_reason'] == 'run_budget_exhausted' and len(report['verification']['rounds']) == 1
    assert main(['--json','--resume',report['run_id'],'--max-run-steps','5']) == 0
    last = json.loads(capsys.readouterr().out.splitlines()[-1])
    final = json.loads(Path(last['report_path']).read_bytes())
    assert final['status'] == 'completed' and final['sync_check']['tests'] == 'added'
    assert [r['purpose'] for r in final['verification']['rounds']] == ['initial','sync']
