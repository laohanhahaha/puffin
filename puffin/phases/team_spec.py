"""Runner-owned specifications for a bounded team batch."""
import hashlib
import json
import re
from pathlib import Path

from ..run_store import RunStore
from ..vcs.archive import _inside
from ..vcs.credentials import puffin_home
from .resume import control_dir


def allocate(budget, count):
    if type(count) is not int or not 2 <= count <= 4:
        raise ValueError('a child batch needs two to four tasks')
    steps = min(20, (budget['stepLimit'] - budget['steps']) // count)
    tokens = min(20 * 4096, (budget['tokenLimit'] - budget['tokens']) // count)
    return {'steps': steps, 'tokens': tokens} if steps >= 3 and tokens > 0 else None


def child_id(parent, task_id, attempt):
    if not re.fullmatch(r'run_[A-Za-z0-9_-]+', parent) or type(attempt) is not int or not 1 <= attempt <= 99:
        raise ValueError('invalid child identity')
    # Plan ids are display text. Keep ordinary ids readable and map other ids to safe path components.
    tag = task_id if re.fullmatch(r'[A-Za-z0-9_-]{1,40}', task_id) and not task_id.startswith('id-') else 'id-' + hashlib.sha256(task_id.encode()).hexdigest()[:24]
    return f'{parent}-{tag}-{attempt:02d}'


def write_spec(run, task, base, budget, attempt):
    parent = run.state.run_id
    child = child_id(parent, task['id'], attempt)
    home = puffin_home()
    folder = _inside(control_dir(parent) / 'children', home)
    folder.mkdir(parents=True, exist_ok=True)
    path = _inside(folder / (child + '.json'), home)
    if path.exists():
        raise FileExistsError(path)
    spec = dict(child_id=child, parent_run_id=parent, attempt=attempt, subtask=task, base=base,
                profile=run.data['profile'], test_command=run.state.plan['test_command'], budget=budget,
                findings=run.data['team']['findings'], user_request=run.state.user_request)
    RunStore._write_json_atomic(path, run.agent.redact_artifact(spec))
    return path


def load_spec(raw):
    home = puffin_home()
    path = _inside(Path(raw).absolute(), home)
    parent = path.parent.parent.name
    if (not re.fullmatch(r'run_[A-Za-z0-9_-]+', parent) or path.suffix != '.json'
            or path.parent != control_dir(parent) / 'children' or not path.stem.startswith(parent + '-')):
        raise ValueError('invalid child specification location')
    spec = json.loads(path.read_bytes())
    task = spec['subtask']
    child = child_id(parent, task['id'], spec['attempt'])
    if spec['parent_run_id'] != parent or spec['child_id'] != child or path.stem != child:
        raise ValueError('child specification identity mismatch')
    if task.get('kind', 'edit') not in ('edit', 'investigate') or not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', spec['base']):
        raise ValueError('invalid child task or base')
    for name, cap in [('steps',20), ('tokens',81920)]:
        n = spec['budget'][name]
        if type(n) is not int or not 1 <= n <= cap:
            raise ValueError('invalid child budget')
    record = json.loads(_inside(control_dir(parent) / 'launch.json', home).read_bytes())
    if record['info']['run_id'] != parent or record['launch']['approval'] not in ('auto','never'):
        raise ValueError('invalid parent launch for child run')
    return spec, record
