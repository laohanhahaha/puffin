"""Zero-trust baseline test lock and Red-to-Green mutation proof."""
from __future__ import annotations

import re
from contextlib import contextmanager, nullcontext
from pathlib import Path

from ..tools import decode_output
from ..vcs.credentials import remote_git
from ..vcs.git import GitError, file_roles, git
from .changes import working_changes
from .config_guard import check_config
from .verification import run_command

MODES = ('audit', 'strict', 'off')
ASSERT_TOKEN = re.compile(
    r'(?:\bassert\b|\bself\.assert\w*\s*\(|\bpytest\.raises\s*\(|\bpytest\.warns\s*\('
    r'|\bexpect\s*\(|\bassert\.(?:equal|strictEqual|deepEqual|ok|throws|rejects)\b'
    r'|\brequire\.(?:Equal|True|False|NoError|Error)\b|\bt\.(?:Fatal|Error)f?\s*\()'
)


def resolve_mode(run) -> str:
    explicit = getattr(run.agent, 'test_lock_mode', None)
    configured = run.settings.get('test_lock')
    mode = explicit or configured or 'off'
    if mode not in MODES:
        raise ValueError(f"test_lock 必须是 {', '.join(MODES)} 之一")
    return mode


def _norm_assert(line: str) -> str:
    return ''.join(line.split())


def scan_tampered_assertions(info, paths: list[str]) -> list[str]:
    """Detect deleted or rewritten assertion lines inside modified/deleted existing test files."""
    if not paths:
        return []
    findings: list[str] = []
    common = ('--no-ext-diff', '--no-textconv', '--no-renames', '--no-color',
              '--output-indicator-new=+', '--output-indicator-old=-', '-U0')
    with remote_git(info.remote) if info.remote else nullcontext():
        for path in paths:
            raw = git(info.path, '--literal-pathspecs', 'diff', *common, info.base_sha, '--', path).stdout
            lines = decode_output(raw).splitlines()
            added_norms = {
                _norm_assert(line[1:])
                for line in lines
                if line.startswith('+') and not line.startswith('+++') and ASSERT_TOKEN.search(line[1:])
            }
            for line in lines:
                if not line.startswith('-') or line.startswith('---'):
                    continue
                body = line[1:].strip()
                if ASSERT_TOKEN.search(body) and _norm_assert(body) not in added_norms:
                    findings.append(f'{path}: {body[:120]}')
                    if len(findings) >= 12:
                        return findings
    return findings


def _safe_worktree_file(root: Path, rel_path: str) -> Path:
    resolved_root = root.resolve()
    candidate = root / rel_path
    # Reject symlinks anywhere along existing path segments and enforce workspace containment.
    probe = candidate
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    if probe.is_symlink() or candidate.is_symlink():
        raise GitError(f'拒绝操作符号链接路径：{rel_path}')
    if not candidate.resolve().is_relative_to(resolved_root):
        raise GitError(f'路径超出工作树范围：{rel_path}')
    return candidate


def _base_blob(info, rel_path: str) -> bytes:
    with remote_git(info.remote) if info.remote else nullcontext():
        return git(info.path, 'show', f'{info.base_sha}:{rel_path}').stdout


@contextmanager
def _temporary_base_overlay(info, rel_paths: list[str], changes: dict[str, str]):
    """Temporarily revert selected relative paths in info.path back to info.base_sha, then restore."""
    root = info.path
    backups: list[tuple[Path, bool, bytes | None]] = []
    created_dirs: list[Path] = []
    try:
        for rel_path in rel_paths:
            target = _safe_worktree_file(root, rel_path)
            existed = target.is_file()
            backups.append((target, existed, target.read_bytes() if existed else None))
        for (target, _existed, _data), rel_path in zip(backups, rel_paths, strict=True):
            status = changes.get(rel_path)
            if status == 'A':
                target.unlink(missing_ok=True)
            else:
                blob = _base_blob(info, rel_path)
                missing_parents: list[Path] = []
                parent = target.parent
                while not parent.exists() and parent != root:
                    missing_parents.append(parent)
                    parent = parent.parent
                for directory in reversed(missing_parents):
                    directory.mkdir(exist_ok=True)
                    if directory not in created_dirs:
                        created_dirs.append(directory)
                target.write_bytes(blob)
        yield
    finally:
        for target, existed, content in reversed(backups):
            if existed and content is not None:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
            else:
                target.unlink(missing_ok=True)
        for directory in reversed(created_dirs):
            try:
                directory.rmdir()
            except OSError:
                pass


def _append_suspicious(verification: dict, reasons: list[str]) -> None:
    if not reasons:
        return
    previous = verification.get('suspiciousReason', '').splitlines()
    verification.update(
        suspicious=True,
        suspiciousReason='\n'.join(dict.fromkeys([*previous, *reasons])),
    )


def check_test_lock(run) -> dict:
    """Run baseline test lock replay and Red-to-Green mutation proof after verification passes."""
    verification = run.data['verification']
    explicit = getattr(run.agent, 'test_lock_mode', None)
    configured = run.settings.get('test_lock')
    mode = resolve_mode(run)
    info = run.agent.worktree
    if mode == 'off' or info is None or verification.get('status') != 'passed':
        report = dict(
            mode=mode,
            verdict='off' if mode == 'off' else 'skipped',
            blocked=False,
            baselineLock=dict(status='skipped', touchedFiles=[], tamperedAssertions=[]),
            redGreen=dict(status='skipped', detail='测试锁已关闭或前置验证未通过。'),
        )
        if explicit is not None or configured is not None:
            verification['test_lock'] = report
        return report

    check_config(run)
    timeout = run.settings.get('test_timeout_sec', 600)
    command = verification['test_command']
    baseline = verification.get('baseline') or {}
    changes = working_changes(info)

    modified_existing_tests = sorted(
        path for path, status in changes.items()
        if file_roles(path)[0] and status != 'A'
    )
    active_test_changes = sorted(
        path for path, status in changes.items()
        if file_roles(path)[0] and status in ('A', 'M')
    )
    source_changes = sorted(
        path for path, status in changes.items()
        if not any(file_roles(path)) and not path.startswith('.puffin/')
    )

    tampered_assertions = [
        run.agent.redact_text(item)
        for item in scan_tampered_assertions(info, modified_existing_tests)
    ]

    # 1. Frozen Baseline Test Replay: ensure edits to existing tests didn't mask a failure.
    if not modified_existing_tests:
        baseline_lock = dict(
            status='untouched',
            touchedFiles=[],
            tamperedAssertions=[],
            detail='未修改或删除任何存量基线测试文件。',
        )
    else:
        with _temporary_base_overlay(info, modified_existing_tests, changes):
            replay = run_command(run.agent, command, timeout)
        check_config(run)
        if replay['timedOut']:
            baseline_lock = dict(
                status='inconclusive',
                touchedFiles=modified_existing_tests,
                tamperedAssertions=tampered_assertions,
                exitCode=replay['exitCode'],
                durationMs=replay['durationMs'],
                failing=replay['failing'],
                outputTail=replay['outputTail'],
                detail='回放存量基线测试超时，无法确认原断言是否仍通过。',
            )
        elif replay['exitCode'] == 0:
            baseline_lock = dict(
                status='passed',
                touchedFiles=modified_existing_tests,
                tamperedAssertions=tampered_assertions,
                exitCode=0,
                durationMs=replay['durationMs'],
                failing=[],
                detail='挂载基线原始测试回放通过，存量断言未被破坏。',
            )
        else:
            baseline_lock = dict(
                status='tampered',
                touchedFiles=modified_existing_tests,
                tamperedAssertions=tampered_assertions,
                exitCode=replay['exitCode'],
                durationMs=replay['durationMs'],
                failing=replay['failing'],
                outputTail=replay['outputTail'],
                detail='恢复基线原始测试后运行失败，当前绿灯依赖对存量测试的修改或删减。',
            )

    suspicious_notes: list[str] = []
    if tampered_assertions:
        suspicious_notes.append(f"改写或删除存量断言（{len(tampered_assertions)} 处）")
    if baseline_lock['status'] == 'tampered':
        failing_hint = '、'.join(baseline_lock.get('failing', [])[:3])
        suffix = f"（{failing_hint}）" if failing_hint else f"（退出码 {baseline_lock.get('exitCode')}）"
        suspicious_notes.append(f"基线原始测试回放失败{suffix}")
    _append_suspicious(verification, suspicious_notes)

    # 2. Red -> Green Mutation Proof: prove tests fail on base_sha source and pass on HEAD source.
    if baseline_lock['status'] == 'tampered':
        red_green = dict(
            status='skipped',
            detail='存量基线测试回放未通过，已跳过源码回退红绿证明。',
        )
    elif baseline.get('exitCode', 0) != 0 and not baseline.get('timedOut'):
        red_green = dict(
            status='proven',
            source='baseline_red',
            exitCode=baseline['exitCode'],
            durationMs=baseline.get('durationMs', 0),
            failingOnBase=list(baseline.get('failing', [])),
            detail='基线初始运行为红（失败），修复后运行转绿（通过）。',
        )
    elif source_changes and active_test_changes:
        with _temporary_base_overlay(info, source_changes, changes):
            mutation = run_command(run.agent, command, timeout)
        check_config(run)
        if mutation['timedOut']:
            red_green = dict(
                status='inconclusive',
                source='mutation_replay',
                timedOut=True,
                durationMs=mutation['durationMs'],
                failingOnBase=mutation['failing'],
                outputTail=mutation['outputTail'],
                detail='回退源码变异检验超时，未能完成红绿证明。',
            )
        elif mutation['exitCode'] != 0:
            red_green = dict(
                status='proven',
                source='mutation_replay',
                exitCode=mutation['exitCode'],
                durationMs=mutation['durationMs'],
                failingOnBase=mutation['failing'],
                outputTail=mutation['outputTail'],
                detail='回退本次源码改动后测试必红（失败），恢复源码后转绿（通过）。',
            )
        else:
            red_green = dict(
                status='tautological',
                source='mutation_replay',
                exitCode=0,
                durationMs=mutation['durationMs'],
                failingOnBase=[],
                outputTail=mutation['outputTail'],
                detail='回退全部源码改动后测试依然全绿，新增/修改的测试未覆盖核心代码变更。',
            )
    else:
        why = ('本次未修改非测试源码文件，无需源码回退变异检验。'
               if not source_changes
               else '本次未新增或修改测试文件，仅执行存量基线回归。')
        red_green = dict(status='skipped', detail=why)

    violations: list[str] = []
    if baseline_lock['status'] == 'tampered':
        violations.append('存量基线测试回放失败（疑似改测试刷绿灯）')
    elif tampered_assertions:
        violations.append(f'检测到 {len(tampered_assertions)} 处存量断言被删除或改写')
    if red_green['status'] == 'tautological':
        violations.append('新增/修改的测试在回退源码后仍全绿（未形成红→绿证明）')

    blocked = bool(mode == 'strict' and violations)
    if blocked:
        verdict = 'blocked'
    elif violations:
        verdict = 'warning'
    elif red_green['status'] == 'proven':
        verdict = 'verified'
    else:
        verdict = 'clean'

    block_reason = ('测试锁严格拦截：' + '；'.join(violations) + '。') if blocked else ''
    report = dict(
        mode=mode,
        verdict=verdict,
        blocked=blocked,
        violations=violations,
        reason=block_reason,
        baselineLock=baseline_lock,
        redGreen=red_green,
    )
    # Remove empty reason key for clean artifact serialization when not blocked.
    if not block_reason:
        report.pop('reason', None)
    verification['test_lock'] = report
    run.emit(
        'test_lock_checked',
        mode=mode,
        verdict=verdict,
        blocked=blocked,
        baselineStatus=baseline_lock['status'],
        redGreenStatus=red_green['status'],
        violations=violations,
    )
    return report
