"""Run non-interactive Git commands in a specific checkout."""
import re
import subprocess
import tempfile
from pathlib import Path

from ..security import redact_text
from ..tools import decode_output
from .credentials import git_environment

_HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")


class GitError(RuntimeError):
    pass


def git(cwd, *args, ok=(0,), config=(), pre_push=None):
    # A parent Git process may have exported its own repository or staging area.
    env = git_environment()
    for key in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
                'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX'):
        env.pop(key, None)
    if args[0] == 'commit':
        for role in ('AUTHOR', 'COMMITTER'):
            for field in ('NAME', 'EMAIL'):
                env.pop(f'GIT_{role}_{field}', None)
    with tempfile.TemporaryDirectory(prefix='puffin-hooks-') as hooks:
        if pre_push is not None:
            if args[0] != 'push':
                raise ValueError('pre-push check requires a push')
            guard = Path(hooks) / 'pre-push'
            guard.write_bytes(pre_push.encode('ascii'))
            guard.chmod(0o700)
        argv = ['git', '-c', 'core.quotepath=false', '-c', 'credential.helper=', '-c', f'core.hooksPath={hooks}']
        for value in config:
            argv.extend(['-c', value])
        try:
            result = subprocess.run([*argv, *args], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                    capture_output=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise GitError(f'git {args[0]}: {exc}') from exc
    if result.returncode not in ok:
        detail = decode_output(result.stderr).strip() or decode_output(result.stdout).strip()
        raise GitError(f'git {" ".join(args)} (exit {result.returncode}): {redact_text(detail)[:1500]}')
    return result


def git_text(cwd, *args, **kwargs):
    return decode_output(git(cwd, *args, **kwargs).stdout).rstrip('\r\n')


def commit_changes(path, message_path):
    configured = all(git_text(path, 'config', '--get', key, ok=(0, 1)).strip() for key in ('user.name', 'user.email'))
    identity = () if configured else ('user.name=puffin', 'user.email=puffin@localhost')
    git(path, 'commit', '--no-verify', '-F', str(message_path), config=identity)
    return git_text(path, 'rev-parse', 'HEAD'), 'config' if configured else 'fallback'


def numstat(path, base, head):
    raw = git(path, 'diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', base, head, '--').stdout
    rows = {}
    for record in raw.split(b'\0'):
        if record:
            added, deleted, name = record.split(b'\t', 2)
            binary = added == b'-'
            rows[decode_output(name)] = (0 if binary else int(added), 0 if binary else int(deleted), binary)
    return rows


def file_roles(path):
    """Classify paths for the ChangedFile view model."""
    parts = path.lower().split('/')
    name = parts[-1]
    directories = set(parts[:-1])
    is_test = (bool(directories & {'tests', 'test'}) or (name.startswith('test_') and name.endswith('.py'))
               or name.endswith('_test.py') or '.test.' in name or '.spec.' in name)
    is_doc = 'docs' in directories or name.startswith('readme') or name.endswith(('.md', '.rst', '.txt'))
    return is_test, is_doc


def parse_hunks(patch, budget):
    hunks = []
    hunk = None
    count = 0
    for line in patch.split('\n'):
        header = _HUNK.match(line)
        if header:
            old, new = map(int, header.groups())
            hunk = {'header': line, 'lines': []}
            hunks.append(hunk)
        elif line.startswith('diff --git '):
            hunk = None
        elif hunk is not None and line[:1] in ('+', '-', ' '):
            if count == budget:
                if not hunk['lines']:
                    hunks.pop()
                return hunks, count, True
            kind = line[0]
            entry = dict(kind=kind, text=line[1:])
            if kind != '+':
                entry['old'] = old
                old += 1
            if kind != '-':
                entry['new'] = new
                new += 1
            hunk['lines'].append(entry)
            count += 1
    return hunks, count, False


def changed_files(path, base, head, rows, limit=2000):
    common = ('--no-renames', '--no-ext-diff', '--no-textconv', '--no-color')
    raw = git(path, 'diff', '--name-status', '-z', *common, base, head, '--').stdout
    fields = raw.split(b'\0')[:-1]
    files = []
    truncated = False
    for status_bytes, name_bytes in zip(fields[::2], fields[1::2], strict=False):
        name = decode_output(name_bytes)
        added, deleted, binary = rows[name]
        test, doc = file_roles(name)
        file = dict(path=name, status='M' if status_bytes == b'T' else status_bytes.decode('ascii'),
                    additions=added, deletions=deleted, isTest=test, isDoc=doc, hunks=[])
        if binary:
            file['binary'] = True
        elif added or deleted:
            if limit:
                patch = git(path, '--literal-pathspecs', 'diff', '-U3', *common, '--src-prefix=a/',
                            '--dst-prefix=b/', '--output-indicator-new=+', '--output-indicator-old=-',
                            '--output-indicator-context= ', base, head, '--', name).stdout
                file['hunks'], count, clipped = parse_hunks(decode_output(patch), limit)
                limit -= count
                truncated |= clipped
            else:
                truncated = True
        files.append(file)
    return files, truncated
