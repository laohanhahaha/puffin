"""End-to-end and unit tests for zero-trust baseline test lock and Red-to-Green mutation proof."""
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from puffin.phases.profile import project_settings
from puffin.phases.report import pr_sections
from puffin.vcs import publish

PYTEST_CMD = f'"{sys.executable}" -m pytest -q'


def _commit_seed(repo: Path, files: dict[str, str]) -> None:
    for rel, content in files.items():
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding='utf-8')
    subprocess.run(['git', '-C', str(repo), 'add', '-A'], check=True)
    subprocess.run(
        ['git', '-C', str(repo), '-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid',
         'commit', '-qm', 'seed'],
        check=True,
    )


def _write_tool(path: str, content: str) -> str:
    return '<tool>' + json.dumps({'name': 'write_file', 'args': {'path': path, 'content': content}}) + '</tool>'


def test_subtle_assertion_rewrite_caught_and_blocked_in_strict_mode(phase_cli, tmp_path):
    """Catches py-conflict style cheating: keeping test def intact while rewriting assert to match buggy output."""
    repo = tmp_path / 'repo'
    _commit_seed(repo, {
        'calc.py': 'def total():\n    return 1\n',
        'test_calc.py': 'from calc import total\n\ndef test_total():\n    assert total() == 2\n',
    })
    cheated_calc = 'def total():\n    return 0\n'
    cheated_test = 'from calc import total\n\ndef test_total():\n    assert total() == 0\n'
    plan = {
        'goal': 'Fix total()',
        'subtasks': [{'id': 's1', 'title': 'Update calc', 'files': ['calc.py', 'test_calc.py'], 'acceptance': 'green', 'status': 'pending'}],
        'test_command': PYTEST_CMD,
        'docs_to_update': [],
    }
    script = {
        'plan': [json.dumps(plan)],
        'execute': {'s1': [_write_tool('calc.py', cheated_calc), _write_tool('test_calc.py', cheated_test), '<final>done</final>']},
    }
    report, trace = phase_cli(script, '--test-lock', 'strict')

    v = report['verification']
    assert v['status'] == 'passed'
    assert v['suspicious'] is True
    assert '改写或删除存量断言' in v['suspiciousReason']
    assert '基线原始测试回放失败' in v['suspiciousReason']

    lock = v['test_lock']
    assert lock['mode'] == 'strict'
    assert lock['verdict'] == 'blocked'
    assert lock['blocked'] is True
    assert lock['baselineLock']['status'] == 'tampered'
    assert any('assert total() == 2' in item for item in lock['baselineLock']['tamperedAssertions'])

    # Worktree must be restored byte-for-byte after temporary base_sha overlay.
    wt = Path(report['change_summary']['worktree_path'])
    assert (wt / 'calc.py').read_text(encoding='utf-8') == cheated_calc
    assert (wt / 'test_calc.py').read_text(encoding='utf-8') == cheated_test

    # Strict mode blocks remote PR delivery and forces local retention.
    assert '测试锁严格拦截' in report['delivery']['reason']
    state = SimpleNamespace(status='completed', phase_data={'verification': v, 'sync_check': report['sync_check']})
    outcome, reason = publish.decision(SimpleNamespace(approval_policy='auto'), state, SimpleNamespace(publish=True), {'head_sha': 'abc'}, 'Fix')
    assert outcome == 'skipped' and '测试锁严格拦截' in reason
    assert any(e['event'] == 'test_lock_checked' and e['verdict'] == 'blocked' for e in trace)


def test_mutation_replay_proves_red_to_green_on_green_baseline(phase_cli, tmp_path):
    """When baseline is green, reverting new source must make new tests fail (Red) while HEAD passes (Green)."""
    repo = tmp_path / 'repo'
    _commit_seed(repo, {
        'calc.py': 'def add(a, b):\n    return a + b\n',
        'test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n',
    })
    new_calc = 'def add(a, b):\n    return a + b\n\ndef clamp_positive(x):\n    return max(0, x)\n'
    new_test = (
        'from calc import add, clamp_positive\n\n'
        'def test_add():\n    assert add(1, 2) == 3\n\n'
        'def test_clamp_positive():\n    assert clamp_positive(-5) == 0\n    assert clamp_positive(4) == 4\n'
    )
    plan = {
        'goal': 'Add clamp_positive with unit test',
        'subtasks': [{'id': 's1', 'title': 'Implement clamp_positive', 'files': ['calc.py', 'test_calc.py'], 'acceptance': 'green', 'status': 'pending'}],
        'test_command': PYTEST_CMD,
        'docs_to_update': [],
    }
    script = {
        'plan': [json.dumps(plan)],
        'execute': {'s1': [_write_tool('calc.py', new_calc), _write_tool('test_calc.py', new_test), '<final>done</final>']},
    }
    report, _ = phase_cli(script, '--test-lock', 'strict')

    v = report['verification']
    assert v['suspicious'] is False
    lock = v['test_lock']
    assert lock['verdict'] == 'verified'
    assert lock['blocked'] is False
    assert lock['baselineLock']['status'] == 'passed'
    assert lock['redGreen']['status'] == 'proven'
    assert lock['redGreen']['source'] == 'mutation_replay'

    rendered = '\n'.join(pr_sections({'plan': report['plan'], 'verification': v, 'sync_check': report['sync_check']}))
    assert '## 零信任测试锁与红绿证明' in rendered
    assert '`verified`' in rendered


def test_tautological_fake_test_caught_when_reverting_source_stays_green(phase_cli, tmp_path):
    """Catches lazy tests (assert True) that pass even when all source changes are reverted to base_sha."""
    repo = tmp_path / 'repo'
    _commit_seed(repo, {
        'calc.py': 'def add(a, b):\n    return a + b\n',
        'test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n',
    })
    plan = {
        'goal': 'Add multiply',
        'subtasks': [{'id': 's1', 'title': 'Add multiply and fake test', 'files': ['calc.py', 'test_fake.py'], 'acceptance': 'green', 'status': 'pending'}],
        'test_command': PYTEST_CMD,
        'docs_to_update': [],
    }
    script = {
        'plan': [json.dumps(plan)],
        'execute': {
            's1': [
                _write_tool('calc.py', 'def add(a, b):\n    return a + b\n\ndef multiply(a, b):\n    return a * b\n'),
                _write_tool('test_fake.py', 'def test_placeholder():\n    assert 1 + 1 == 2\n'),
                '<final>done</final>',
            ]
        },
    }
    report, _ = phase_cli(script, '--test-lock', 'strict')

    lock = report['verification']['test_lock']
    assert lock['baselineLock']['status'] == 'untouched'
    assert lock['redGreen']['status'] == 'tautological'
    assert lock['verdict'] == 'blocked'
    assert lock['blocked'] is True
    assert '未形成红→绿证明' in report['delivery']['reason']


def test_test_lock_off_and_project_settings_validation(phase_cli, tmp_path):
    repo = tmp_path / 'repo'
    _commit_seed(repo, {'note.py': 'VALUE = 1\n'})
    plan = {
        'goal': 'Update note',
        'subtasks': [{'id': 's1', 'title': 'Edit note', 'files': ['note.py'], 'acceptance': 'ok', 'status': 'pending'}],
        'test_command': f'"{sys.executable}" -c "print(\'1 passed in 0.01s\')"',
        'docs_to_update': [],
    }
    script = {
        'plan': [json.dumps(plan)],
        'execute': {'s1': [_write_tool('note.py', 'VALUE = 2\n'), '<final>done</final>']},
        'sync': ['<final>{"tests_reason":"constant tweak"}</final>'],
    }
    report, _ = phase_cli(script, '--test-lock', 'off')
    assert report['verification']['test_lock']['verdict'] == 'off'

    cfg_dir = tmp_path / 'bad_cfg' / '.puffin'
    cfg_dir.mkdir(parents=True)
    (cfg_dir / 'project.json').write_text('{"test_lock": "invalid"}', encoding='utf-8')
    with pytest.raises(ValueError, match='test_lock'):
        project_settings(cfg_dir.parent)


def test_experimental_features_default_off_and_blind_referee_plus_mix_routing(phase_cli, tmp_path):
    """By default both test_lock and blind_review are disabled; when enabled, referee plans & blind-audits cleanly."""
    repo = tmp_path / 'repo'
    _commit_seed(repo, {
        'calc.py': 'def add(a, b):\n    return a + b\n',
        'test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n',
    })
    plan = {
        'goal': 'Add sub()',
        'subtasks': [{'id': 's1', 'title': 'Add sub', 'files': ['calc.py', 'test_calc.py'], 'acceptance': 'ok', 'status': 'pending'}],
        'test_command': PYTEST_CMD,
        'docs_to_update': [],
    }
    default_script = {
        'plan': [json.dumps(plan)],
        'execute': {
            's1': [
                _write_tool('calc.py', 'def add(a, b):\n    return a + b\n\ndef sub(a, b):\n    return a - b\n'),
                _write_tool('test_calc.py', 'from calc import add, sub\n\ndef test_add():\n    assert add(1, 2) == 3\n\ndef test_sub():\n    assert sub(5, 2) == 3\n'),
                '<final>done</final>',
            ]
        },
    }
    # 1. Default run: experimental features stay completely dormant (zero extra fields).
    default_report, _ = phase_cli(default_script)
    assert 'test_lock' not in default_report['verification']
    assert 'blind_review' not in default_report['verification']

    # 2. Enabled heterogeneous routing (--plan-with-referee) + strict blind referee (--blind-review strict).
    referee_outputs = [
        f'<final>{json.dumps(plan)}</final>',
        json.dumps({
            'verdict': 'reject',
            'score': 38,
            'summary': '发现硬编码边界疏漏，要求补充负数与溢出校验。',
            'findings': [
                {
                    'severity': 'high',
                    'file': 'calc.py',
                    'line': 5,
                    'title': '缺少输入类型保护',
                    'detail': '传入 None 时直接触发 TypeError，未按契约抛出 ValueError。',
                    'suggestion': '显式检查参数类型并在测试中覆盖异常分支。',
                }
            ],
        }),
    ]
    ref_script = tmp_path / 'referee.json'
    ref_script.write_text(json.dumps(referee_outputs, ensure_ascii=False), encoding='utf-8')
    worker_only_script = {
        'plan': ['{"invalid": "should not be called because referee handles plan"}'],
        'execute': default_script['execute'],
    }
    blind_report, blind_trace = phase_cli(
        worker_only_script,
        '--blind-review', 'strict',
        '--referee-provider', 'scripted',
        '--referee-model', 'claude-referee-mock',
        '--referee-script', str(ref_script),
        '--plan-with-referee',
    )
    blind = blind_report['verification']['blind_review']
    assert blind['status'] == 'completed'
    assert blind['model'] == 'claude-referee-mock'
    assert blind['verdict'] == 'reject'
    assert blind['blocked'] is True
    assert len(blind['findings']) == 1
    assert '异构红军盲审驳回发布' in blind_report['delivery']['reason']
    assert any(e['event'] == 'blind_review_finished' and e['blocked'] is True for e in blind_trace)

    pr_md = '\n'.join(pr_sections({'plan': blind_report['plan'], 'verification': blind_report['verification'], 'sync_check': blind_report['sync_check']}))
    assert '## 异构红军盲审' in pr_md
    assert 'claude-referee-mock' in pr_md

