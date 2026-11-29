"""Run the P0 local delivery demo in a new directory, using scripted model output."""
import io
import json
import os
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from puffin import FakeModelClient, cli

OUTPUTS = [
    '<tool>{"name":"write_file","args":{"path":"hello.py","content":"print(42)\\n"}}</tool>',
    '<tool>{"name":"patch_file","args":{"path":"README.md","old_text":"old","new_text":"updated"}}</tool>',
    '<final>Done.</final>',
]


def run_demo(root):
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=False)
    repo = root / 'repo'
    repo.mkdir()
    config = root / 'empty.gitconfig'
    config.touch()
    env = {'PUFFIN_HOME': str(root / 'home'), 'GIT_CONFIG_GLOBAL': str(config), 'GIT_CONFIG_NOSYSTEM': '1'}

    def git(*args):
        return subprocess.check_output(['git', '-C', str(repo), *args]).decode('utf-8').rstrip('\r\n')

    with patch.dict(os.environ, env):
        git('init', '-q', '-b', 'main')
        (repo / 'README.md').write_bytes(b'old\n')
        git('add', '--', 'README.md')
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'sample base')
        original = git('rev-parse', 'HEAD')
        stream = io.StringIO()
        with redirect_stdout(stream), patch.object(cli, '_build_model_client', return_value=FakeModelClient(OUTPUTS)):
            rc = cli.main(['--worktree', '--json', '--approval', 'auto', '--cwd', str(repo), 'Update sample'])
        assert rc == 0, stream.getvalue()
        start, finish = map(json.loads, stream.getvalue().splitlines())
        assert start['type'] == 'run_started' and finish['type'] == 'run_finished'
        report = json.loads(Path(finish['report_path']).read_text(encoding='utf-8'))
        summary = report['change_summary']
        assert summary == finish['change_summary'] and summary['author_source'] == 'fallback'
        head = git('rev-parse', summary['branch'])
        assert head == summary['head_sha'] and original == summary['base_sha']
        numstat = git('diff', '--numstat', original, head)
        assert numstat.splitlines() == [f"{f['additions']}\t{f['deletions']}\t{f['path']}" for f in summary['changed_files']]
        assert git('branch', '--show-current') == 'main' and git('rev-parse', 'HEAD') == original
        assert not git('status', '--porcelain') and numstat
        log = git('-C', start['workspace'], 'log', '--oneline', '-2')
        stat = git('show', '--stat', '--oneline', head)
        return dict(stdout=stream.getvalue(), log=log, stat=stat, numstat=numstat, source_head=original)


if __name__ == '__main__':
    result = run_demo(Path(sys.argv[1]))
    print('模型输出是脚本化的 FakeModelClient，不是真实模型。')
    for key, value in result.items():
        print(f'[{key}]\n{value}')
