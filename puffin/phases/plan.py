"""Parse and validate the model's proposed plan before it can change the tree."""
import json
import re
from pathlib import PureWindowsPath

from .budget import PhaseStop


def text(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{field} 必须是非空字符串')
    return value.strip()


def paths(value):
    if not isinstance(value, list):
        raise ValueError('文件路径必须是数组')
    for path in value:
        text(path, "path")
        if (PureWindowsPath(path).anchor or '\\' in path or ':' in path or '\x00' in path
                or any(part in ('', '.', '..') for part in path.split('/'))):
            raise ValueError('路径必须是使用 / 的仓库内相对路径')
    return value


def parse_plan(answer, profile):
    answer = answer.strip()
    if answer.startswith('<final>') and answer.endswith('</final>'):
        answer = answer[7:-8].strip()
    match = re.fullmatch(r'```(?:json)?\s*(.*?)\s*```', answer, flags=re.DOTALL | re.IGNORECASE)
    data = json.loads(match[1] if match else answer)
    if not isinstance(data, dict):
        raise ValueError('计划必须是 JSON 对象')
    goal = text(data.get('goal'), 'goal')
    subtasks = data.get('subtasks')
    if not isinstance(subtasks, list) or not 1 <= len(subtasks) <= 8:
        raise ValueError('计划需要 1 至 8 个子任务')
    seen = set()
    tasks = []
    for index, sub in enumerate(subtasks):
        field = f'subtasks[{index}]'
        if not isinstance(sub, dict):
            raise ValueError('子任务必须是对象')
        key = text(sub.get('id'), field + '.id')
        if key in seen or sub.get('status') != 'pending':
            raise ValueError('子任务 id 必须唯一，初始状态必须是 pending')
        extra = {}
        if 'kind' in sub:
            if sub['kind'] not in ('edit', 'investigate'):
                raise ValueError(f'{field}.kind 必须是 edit 或 investigate')
            extra['kind'] = sub['kind']
        if 'depends_on' in sub:
            deps = sub['depends_on']
            if not isinstance(deps, list) or any(not isinstance(dep, str) or dep not in seen for dep in deps):
                raise ValueError(f'{field}.depends_on 只能引用前面的子任务')
            extra['depends_on'] = deps
        seen.add(key)
        tasks.append(dict(**extra, id=key, title=text(sub.get('title'), field + '.title'), files=paths(sub.get('files')),
                          acceptance=text(sub.get('acceptance'), field + '.acceptance'), status='pending'))
    proposed = text(data.get('test_command'), 'test_command')
    command = profile['testCommand'] if profile['testCommandSource'] == 'configured' else proposed
    return dict(goal=goal, subtasks=tasks, test_command=command, docs_to_update=paths(data.get('docs_to_update')))


def make_plan(run):
    phase = run.phase
    phase.update(stepLimit=8, tokenLimit=2048)
    prompt = (f'Task: {run.state.user_request}\nInspect using read-only tools. Return a JSON plan with goal, '
              'subtasks (1..8; id, title, files, acceptance, status="pending"), test_command and docs_to_update. '
              'Use repository-relative paths separated by /. Use one <final> block with this shape, '
              'replacing example values with the actual plan. Keep acceptance a non-empty string.\n'
              '<final>{"goal":"Describe the outcome","subtasks":[{"id":"s1","title":"Describe the change",'
              '"files":["example.py"],"acceptance":"Describe a check","status":"pending"}],'
              '"test_command":"python -m pytest -q","docs_to_update":[]}</final>')
    team = run.data.get('team', {})
    if team.get('enabled'):
        prompt += '\nFor parallel tasks include depends_on (earlier IDs) and kind (edit or investigate). List the files each task needs.'
    problem = ''
    while phase['steps'] < phase['stepLimit']:
        try:
            answer = run.segment('plan', prompt + problem, max_calls=phase['stepLimit'] - phase['steps'])
        except PhaseStop as exc:
            if exc.reason in ('phase_budget_exhausted', 'step_limit_reached', 'retry_limit_reached'):
                break
            raise
        try:
            plan = parse_plan(answer, run.data['profile'])
        except ValueError as exc:
            problem = '\nRewrite the JSON plan: ' + str(exc)
            continue
        run.data['plan'] = run.agent.redact_artifact(plan)
        if team.get('enabled'):
            from .team_plan import plan_batches
            team['batches'] = plan_batches(plan['subtasks'], team['size'])
            run.emit('team_plan', size=team['size'], batches=team['batches'])
        run.agent.run_store.write_task_state(run.state)
        run.emit('plan_ready', plan=run.data['plan'])
        if run.agent.approval_policy == 'ask':
            detail = json.dumps(run.data['plan'], ensure_ascii=False, indent=2)
            if not run.agent.request_approval(run.state, 'plan', 'plan', run.data['plan'], '批准执行计划', detail):
                raise PhaseStop('plan_rejected', '计划审批被拒绝（或超时），没有改动任何文件。')
        return
    raise PhaseStop('plan_invalid', '计划预算用完，未得到有效计划。')
