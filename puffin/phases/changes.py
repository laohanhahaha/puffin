"""Inspect the worktree against its immutable base, including unstaged and new tests."""
import re
from contextlib import nullcontext

from ..tools import decode_output
from ..vcs.credentials import remote_git
from ..vcs.git import file_roles, git

TEST_DEF = re.compile(r'^\s*(?:async\s+)?(?:def\s+test_\w*|(?:it|test)\s*\()')
SKIP = re.compile(r'@pytest\.mark\.skip|pytest\.skip\s*\(|unittest\.skip|\.skip\s*\(|\bxit\s*\(|\bt\.Skip\s*\(')

def working_changes(info):
    """Compare the whole worktree to the immutable base, including untracked files."""
    rows = {}
    with remote_git(info.remote) if info.remote else nullcontext():
        common = ('--no-ext-diff', '--no-textconv', '--no-renames')
        fields = git(info.path, 'diff', '--name-status', '-z', *common, info.base_sha, '--').stdout.split(b'\0')[:-1]
        for status, path in zip(fields[::2], fields[1::2], strict=False):
            rows[decode_output(path)] = status.decode('ascii')
        new = git(info.path, 'ls-files', '-z', '--others', '--exclude-standard').stdout.split(b'\0')
    for path in filter(None, new):
        rows[decode_output(path)] = 'A'
    ignored_roots = ('.puffin/runs/', '.puffin/sessions/', '.puffin/memory/')
    return {name: status for name, status in rows.items() if not name.startswith(ignored_roots)}


def suspicious_changes(info, baseline, result):
    reasons = []
    if baseline['countsKnown'] and result['countsKnown']:
        if result['total'] < baseline['total']:
            reasons.append(f"测试总数减少：{baseline['total']} → {result['total']}")
        if result['skipped'] > baseline['skipped']:
            reasons.append(f"跳过的测试增加：{baseline['skipped']} → {result['skipped']}")
    with remote_git(info.remote) if info.remote else nullcontext():
        for path, status in working_changes(info).items():
            if not file_roles(path)[0]:
                continue
            diff = git(info.path, '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv',
                       '--no-renames', '--no-color', '--output-indicator-new=+', '--output-indicator-old=-', '-U0', info.base_sha, '--', path).stdout
            lines = decode_output(diff).splitlines()
            if status == 'A' and not lines:
                file = info.path / path
                if file.is_file() and file.resolve().is_relative_to(info.path):
                    lines = ['+' + line for line in decode_output(file.read_bytes()).splitlines()]
            if any(line.startswith('-') and TEST_DEF.search(line[1:]) for line in lines):
                reasons.append(f'删除测试函数：{path}')
            if any(line.startswith('+') and SKIP.search(line[1:]) for line in lines):
                reasons.append(f'新增 skip 标记：{path}')
    return reasons
