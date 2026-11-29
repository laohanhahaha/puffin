"""Execute exactly one team task in a linked checkout and write its own artifacts."""
import hashlib
from pathlib import Path

from ..vcs.credentials import puffin_home
from ..vcs.delivery import _commit
from ..vcs.remote import cache_lock
from ..vcs.worktree import create_worktree
from .budget import PhaseStop
from .engine import READ_TOOLS, PhaseRun
from .team_spec import load_spec


def execute_child(raw_path):
    from ..cli import _json_event, build_agent, build_arg_parser
    spec, record = load_spec(raw_path)
    parent = record['info']
    source = Path(parent['source']).resolve(strict=True)
    locks = puffin_home() / 'team-locks'
    locks.mkdir(parents=True, exist_ok=True)
    lock = locks / (hashlib.sha256(str(source).casefold().encode()).hexdigest() + '.lock')
    child = spec['child_id']
    with cache_lock(lock, run_id=child):
        work = create_worktree(source, child, spec['base'], bare=bool(parent['remote']))
    args = build_arg_parser().parse_args([])
    for key in ('provider','script','script_delay_ms','approval','model','temperature','top_p','secret_env_names','skill','host','base_url','sandbox'):
        if key in record['launch']:
            setattr(args, key, record['launch'][key])
    args.child = str(raw_path)
    args.phases = True
    agent = build_agent(args, worktree=work)
    task = spec['subtask']
    investigate = task.get('kind') == 'investigate'
    if investigate:
        agent.allowed_tools = (*READ_TOOLS, 'load_skill') if 'load_skill' in agent.tools else READ_TOOLS
        agent.read_only = True
    agent.team_child = True
    agent.max_depth = 0
    agent.repo_profile = spec['profile']
    agent.phase_limits = spec['budget']['steps'], spec['budget']['tokens']
    agent.tools = agent._apply_tool_allowlist(agent.build_tools())
    agent._apply_prefix_state(agent.build_prefix())
    store = agent.run_store
    _json_event('run_started',run_id=child,run_dir=str(store.run_dir(child)),trace_path=str(store.trace_path(child)))

    def segment(prompt, run_id):
        run = PhaseRun(agent, *agent.phase_limits)
        run.state, _ = run.loop.prepare(prompt, run_id)
        run.phase = run.data['phases'][2]
        try:
            answer = run.segment('execute', prompt, key=task['id'])
            run.state.finish_success(answer)
        except PhaseStop as exc:
            run.state.stop(exc.reason, final_answer=str(exc))
        if run.state.status == 'completed' and not investigate:
            _commit(agent, run.state, work, subtask=task)
            if agent.change_summary.get('commit_error'):
                run.state.stop('commit_failed', final_answer=agent.change_summary['commit_error'])
        store.write_task_state(run.state)
        agent.emit_trace(run.state,'run_finished',dict(status=run.state.status,stop_reason=run.state.stop_reason))
        report = agent.build_report(run.state)
        report.update(budget=run.data['budget'], parent_run_id=spec['parent_run_id'], subtask_id=task['id'],
                      kind=task.get('kind','edit'))
        store.write_report(run.state,agent.redact_artifact(report))

    prompt = (f"{spec['user_request']}\nSubtask {task['id']}: {task['title']}\nFiles: {task['files']}\n"
              f"Acceptance: {task['acceptance']}\nFrozen test command: {spec['test_command']}")
    if spec['findings']:
        prompt += '\n调查结论：\n' + '\n'.join(str(item) for item in spec['findings'])
    if agent.sandbox == 'docker':
        from ..sandbox_run import isolated_run
        isolated_run(agent, prompt, child, segment)
    else:
        segment(prompt, child)
    report = store.load_report(child)
    _json_event('run_finished',run_id=child,status=report['status'],report_path=str(store.report_path(child)))
    return 0 if report['status'] == 'completed' else 1
