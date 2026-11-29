"""Archive the artifacts of a finished worktree before removing its checkout."""
import json
import shutil
import tempfile
from pathlib import Path

from .credentials import puffin_home
from .git import git_text
from .worktree import WorktreeInfo, remove_worktree, validate_run_id, verify_checkout


def _inside(path, root):
    if path.resolve() != path or not path.is_relative_to(root):
        raise ValueError(f'目录不属于预期的运行位置：{path}')
    return path


def _manifest(folder):
    sizes = {}
    for path in folder.rglob('*'):
        _inside(path, folder)
        if path.is_dir():
            sizes[path.relative_to(folder)] = None
        elif path.is_file():
            sizes[path.relative_to(folder)] = path.stat().st_size
    return sizes


def archive_worktree(run_id):
    home = puffin_home()
    validate_run_id(run_id)
    work = _inside(home / 'worktrees' / run_id, home)
    archive = _inside(home / 'archive' / run_id, home)
    control = _inside(home / 'phase-runs' / run_id, home)
    if archive.exists():
        raise ValueError(f'该 run 已有归档：{archive}')
    if not work.is_dir():
        raise ValueError('找不到该 run 的 worktree')
    common = Path(git_text(work, 'rev-parse', '--path-format=absolute', '--git-common-dir')).resolve()
    info = WorktreeInfo(common, work, 'puffin/' + run_id, '', run_id)
    verify_checkout(info)
    runs = _inside(work / '.puffin' / 'runs' / run_id, work)
    report_file = _inside(runs / 'report.json', work)
    if not report_file.is_file():
        raise ValueError('运行尚未生成最终报告，不能移除 worktree')
    report = json.loads(report_file.read_bytes())
    if report.get('run_id') != run_id or report.get('status') not in ('completed', 'failed', 'stopped'):
        raise ValueError('报告与运行不匹配或运行尚未结束')
    if control.exists():
        boundary = json.loads(_inside(control / 'boundary.json', control).read_bytes())['state']
        if (boundary.get('run_id') != run_id or boundary.get('status') == 'running'
                or boundary.get('stop_reason') == 'run_budget_exhausted'):
            raise ValueError('运行存在可续跑的 checkpoint，不能移除 worktree')
    manifest = _manifest(runs)
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=archive.parent, prefix='.staging-') as temp:
        staged = Path(temp) / 'archive'
        shutil.copytree(runs, staged / 'runs')
        if _manifest(staged / 'runs') != manifest or _manifest(runs) != manifest:
            raise ValueError('归档核对失败')
        # Reserve the final name before relocating runner control data.
        staged.rename(archive)
    moved = False
    try:
        if control.exists():
            control.rename(archive / 'control')
            moved = True
        remove_worktree(info)
    except BaseException:
        # Keep evidence when git has already removed the working tree.
        if work.is_dir():
            if moved:
                (archive / 'control').rename(control)
            if _inside(archive, home) == archive:
                shutil.rmtree(archive)
        raise
    return archive, info.branch
