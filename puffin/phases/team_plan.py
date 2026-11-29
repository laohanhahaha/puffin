"""Plan batches in approval order using the target filesystem's path semantics."""
import os


def validate_size(size):
    if type(size) is not int or not 2 <= size <= 4:
        raise ValueError('team 必须是 2 至 4 之间的整数')
    return size


def plan_batches(tasks, size, *, platform=None):
    validate_size(size)
    insensitive = (platform or os.name) == 'nt'
    remaining = list(tasks)
    complete = set()
    batches = []
    while remaining:
        batch = []
        files = set()
        for task in remaining:
            if not complete.issuperset(task.get('depends_on', ())):
                continue
            paths = {path.casefold() if insensitive else path for path in task['files']}
            if not paths and task.get('kind', 'edit') == 'edit':
                if not batch:
                    batch.append(task['id'])
                break
            if files.isdisjoint(paths):
                batch.append(task['id'])
                files.update(paths)
            if len(batch) == size:
                break
        if not batch:
            raise ValueError('子任务依赖无法排期')
        batches.append(batch)
        complete.update(batch)
        remaining = [task for task in remaining if task['id'] not in complete]
    return batches
