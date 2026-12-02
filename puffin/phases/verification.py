"""Runner-owned verification using the frozen command and base revision."""
import re
import tempfile
import time

from ..tools import run_shell_process

COUNT = re.compile(r'\b(\d+) (passed|failed|errors?|skipped|xfailed|xpassed|deselected)\b')


def test_counts(output):
    """Only accept a pytest-style summary, never numbers in failures or source lines."""
    failing = [m[1] for m in re.finditer(r'^(?:FAILED|ERROR)\s+(\S+)', output, re.MULTILINE)]
    for line in reversed(output.splitlines()):
        summary = line.strip(' =')
        if re.fullmatch(r'\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)'
                        r'(?:, \d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?))*'
                        r'(?: in \d+(?:\.\d+)?s(?: \([^)]+\))?)?', summary):
            counts = {name.rstrip('s') if name.startswith('error') else name: int(n)
                      for n, name in COUNT.findall(summary)}
            total = sum(n for name, n in counts.items() if name != 'deselected')
            return dict(countsKnown=True, total=total, passed=counts.get('passed', 0),
                        failed=counts.get('failed', 0) + counts.get('error', 0),
                        skipped=counts.get('skipped', 0), failing=failing)
        if re.fullmatch(r'no tests ran in \d+(?:\.\d+)?s', summary):
            return dict(countsKnown=True, total=0, passed=0, failed=0, skipped=0, failing=failing)
    return dict(countsKnown=False, total=0, passed=0, failed=0, skipped=0, failing=failing)


def run_command(agent, command, timeout):
    started = time.monotonic()
    # Same-size edits within one second can otherwise reuse baseline bytecode.
    with tempfile.TemporaryDirectory() as pycache:
        code, stdout, stderr, timed_out, _ = run_shell_process(agent.tool_context(), command, timeout, pycache)
    output = agent.redact_text('\n'.join(filter(None, [stdout, stderr])))
    return dict(exitCode=code, durationMs=int((time.monotonic() - started) * 1000),
                timedOut=timed_out, outputTail='\n'.join(output.splitlines()[-200:]), **test_counts(output))


def record_round(run, *, purpose):
    from .changes import suspicious_changes
    from .config_guard import check_config

    verification = run.data['verification']
    check_config(run)
    row = run_command(run.agent, verification['test_command'], run.settings.get('test_timeout_sec', 600))
    check_config(run)
    row.update(n=len(verification['rounds']), purpose=purpose)
    verification['rounds'].append(row)
    reasons = suspicious_changes(run.agent.worktree, verification['baseline'], row)
    if reasons:
        previous = verification.get('suspiciousReason', '').splitlines()
        verification.update(suspicious=True, suspiciousReason='\n'.join(dict.fromkeys(previous + reasons)))
    verification['testsAfter'] = row['total']
    verification['status'] = 'passed' if row['exitCode'] == 0 and not row['timedOut'] else 'failed'
    run.emit('verify_round', test_command=verification['test_command'], maxFixRounds=verification['maxFixRounds'],
             testsBefore=verification['baseline']['total'], **row)
    run.checkpoint('verify_round')
    return row


def repair(run):
    verification = run.data['verification']
    rounds = verification['rounds']
    row = rounds[-1] if rounds else record_round(run, purpose='initial')
    while row['exitCode'] and not row['timedOut'] and row['n'] < verification['maxFixRounds']:
        number = row['n'] + 1
        prompt = (f"修复第 {number} 轮。只修改代码，保留测试命令和项目配置。\n"
                  f"冻结的命令：{verification['test_command']}\n测试输出末尾：\n{row['outputTail']}")
        run.segment('fix', prompt, key=number)
        row = record_round(run, purpose='fix')
    if verification['status'] == 'failed' and not verification.get('reason'):
        failing = '、'.join(row['failing']) or f"退出码 {row['exitCode']}"
        verification['reason'] = '测试命令超时。' if row['timedOut'] else f'测试失败：{failing}。'


def verify(run):
    verification = run.data['verification']
    run.phase.update(stepLimit=10 * verification['maxFixRounds'], tokenLimit=4096)
    from .blind_review import run_blind_review
    from .config_guard import check_config
    from .sync import synchronize
    from .test_lock import check_test_lock

    run.phase['stepLimit'] += 10 * run.settings.get('max_sync_rounds', 1)
    repair(run)
    synchronize(run)
    check_test_lock(run)
    run_blind_review(run)
    check_config(run)
    run.emit('verification_finished', verification=verification)
