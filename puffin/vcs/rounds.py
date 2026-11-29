"""Read the originating PR and persist review rounds outside the checkout."""
import json
import re
from contextlib import contextmanager
from dataclasses import dataclass

from ..run_store import RunStore
from ..workspace import now
from .archive import _inside
from .credentials import puffin_home
from .remote import cache_lock, repository
from .worktree import validate_run_id


@dataclass(frozen=True)
class RootPR:
    run_id: str
    repo: str
    number: int
    branch: str
    head: str
    pushed_at: str
    pr_url: str


def load_root(run_id):
    validate_run_id(run_id)
    home = puffin_home()
    work = home / 'worktrees' / run_id / '.puffin' / 'runs' / run_id
    archive = home / 'archive' / run_id
    for folder, control in ((work, home / 'phase-runs' / run_id), (archive / 'runs', archive / 'control')):
        report_file = _inside(folder / 'report.json', home)
        if not report_file.is_file():
            continue
        try:
            report = json.loads(report_file.read_bytes())
            info = json.loads(_inside(control / 'launch.json', home).read_bytes())['info']
            summary = report['change_summary']
            identity = repository(info['remote'])
            if identity.provider != 'github':
                break
            repo = identity.path
            if (report['run_id'] != run_id or report['status'] != 'completed' or info['run_id'] != run_id
                    or report['delivery']['kind'] != 'pr' or summary['remote'] != info['remote']
                    or info['branch'] != summary['branch'] or summary['branch'] != 'puffin/' + run_id
                    or [p['id'] for p in report['phases']] != ['profile', 'plan', 'execute', 'verify']
                    or type(summary['pr_number']) is not int or summary['pr_number'] < 1
                    or not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', summary['head_sha'])
                    or not isinstance(summary['pushed_at'], str) or not summary['pushed_at']):
                raise ValueError
            return RootPR(run_id, repo, summary['pr_number'], summary['branch'], summary['head_sha'], summary['pushed_at'],
                          summary.get('pr_url') or f"https://github.com/{repo}/pull/{summary['pr_number']}")
        except (KeyError, TypeError, OSError, ValueError):
            break
    raise ValueError('根 run 必须是已交付草稿 PR 的远程四阶段运行')


class ReviewRound:
    def __init__(self, path, rounds, record):
        self.path = path
        self.rounds = rounds
        self.record = record

    def update(self, **fields):
        self.record.update(fields)
        RunStore._write_json_atomic(self.path, self.rounds)


@contextmanager
def review_round(root, run_id):
    home = puffin_home()
    folder = _inside(home / 'follow-ups', home)
    folder.mkdir(exist_ok=True, parents=True)
    path = _inside(folder / (validate_run_id(root.run_id) + '.json'), home)
    lock = _inside(path.with_suffix('.lock'), home)
    with cache_lock(lock, run_id=validate_run_id(run_id)):
        rounds = json.loads(path.read_bytes()) if path.exists() else []
        if any(r['runId'] == run_id for r in rounds):
            raise ValueError('该回合已登记')
        latest = next((r for r in reversed(rounds) if r.get('head')), None)
        record = dict(runId=run_id, round=len(rounds) + 1, status='running', startedAt=now(),
                      expectedHead=latest['head'] if latest else root.head,
                      since=latest['pushedAt'] if latest else root.pushed_at)
        rounds.append(record)
        current = ReviewRound(path, rounds, record)
        current.update()
        try:
            yield current
        finally:
            if record['status'] == 'running':
                current.update(status='failed')


def preflight(root, record):
    from .feedback import read_feedback
    from .github import get_pull_request

    pr = get_pull_request(root.repo, root.number)
    if pr['state'] != 'open':
        return 'pr_closed', None
    head_repo = (pr['head'].get('repo') or {}).get('full_name', '')
    base_repo = (pr['base'].get('repo') or {}).get('full_name', '')
    if (head_repo.casefold() != root.repo.casefold() or base_repo.casefold() != root.repo.casefold()
            or pr['head']['ref'] != root.branch or pr['head']['sha'] != record['expectedHead']):
        return 'pr_head_moved', None
    feedback = read_feedback(root.repo, root.number, owner=pr['base']['repo']['owner']['login'], pushed_at=record['since'])
    return (None if feedback.count else 'no_new_feedback'), feedback
