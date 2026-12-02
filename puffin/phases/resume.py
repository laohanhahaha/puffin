"""Persist runner-owned launch parameters and a checkpoint at each durable boundary."""
import json
from dataclasses import asdict
from pathlib import Path

from ..run_store import RunStore
from ..task_state import TaskState
from ..vcs.credentials import puffin_home
from ..vcs.worktree import WorktreeInfo, validate_run_id, verify_checkout


def control_dir(run_id):
    return puffin_home() / 'phase-runs' / validate_run_id(run_id)


def register(agent, args, provider):
    info = agent.worktree
    folder = control_dir(info.run_id)
    folder.mkdir(parents=True, exist_ok=False)
    launch = {k: getattr(args, k) for k in ('model', 'temperature', 'top_p', 'approval', 'secret_env_names')}
    if getattr(args, 'skill', None):
        launch['skill'] = args.skill
    if provider == 'scripted' and getattr(args, 'script_delay_ms', 0):
        launch['script_delay_ms'] = args.script_delay_ms
    if getattr(args, 'team', None):
        launch['team'] = args.team
    if getattr(args, 'issue', None):
        launch['issue'] = args.issue
    if getattr(args, 'sandbox', 'none') == 'docker':
        launch['sandbox'] = 'docker'
    if getattr(args, 'test_lock', None):
        launch['test_lock'] = args.test_lock
    if getattr(args, 'blind_review', None):
        launch['blind_review'] = args.blind_review
    if getattr(args, 'plan_with_referee', False):
        launch['plan_with_referee'] = True
    for ref_opt in ('referee_provider', 'referee_model'):
        if getattr(args, ref_opt, None):
            launch[ref_opt] = getattr(args, ref_opt)
    if getattr(args, 'referee_script', None):
        launch['referee_script'] = str(Path(args.referee_script).resolve())
    for ref_url in ('referee_host', 'referee_base_url'):
        ref_val = getattr(args, ref_url, None)
        if ref_val:
            if agent.redact_text(ref_val) != ref_val:
                raise ValueError('续跑配置不能包含敏感值')
            launch[ref_url] = ref_val
    launch.update(provider=provider, script=str(Path(args.script).resolve()) if args.script else None)
    # Endpoints may contain credentials. Environment-based provider configuration is resolved again on resume.
    for field in ('host', 'base_url'):
        value = getattr(args, field)
        if value and agent.redact_text(value) != value:
            raise ValueError('续跑配置不能包含敏感值')
        launch[field] = value
    record = dict(info={**asdict(info), 'source': str(info.source), 'path': str(info.path)},
                  session=agent.session['id'], launch=launch)
    RunStore._write_json_atomic(folder / 'launch.json', record)


def save_boundary(run, check):
    folder = control_dir(run.state.run_id)
    if folder.is_dir():
        RunStore._write_json_atomic(folder / 'boundary.json', {
            'state': run.state.to_dict(), 'checkpoint': check['checkpoint_id'],
            'script_offsets': run.offsets, 'settings': run.settings, 'config_hash': run.config_hash,
            'progress': run.progress,
            **({'loaded_skills': run.agent.loaded_skills} if run.agent.loaded_skills else {}),
        })


def load_boundary(run_id):
    folder = control_dir(run_id)
    record = json.loads((folder / 'launch.json').read_bytes())
    saved = json.loads((folder / 'boundary.json').read_bytes())
    info = record['info']
    info = WorktreeInfo(**{**info, 'source':Path(info['source']), 'path':Path(info['path'])})
    if info.run_id != run_id or info.path != puffin_home() / 'worktrees' / run_id:
        raise ValueError('续跑目录与 run_id 不一致')
    verify_checkout(info)
    state = TaskState.from_dict(saved['state'])
    if not state.phase_data or state.run_id != run_id or state.checkpoint_id != saved['checkpoint']:
        raise ValueError('四阶段 checkpoint 与运行记录不一致')
    if state.status != 'running' and state.stop_reason != 'run_budget_exhausted':
        raise ValueError('该 run 已结束')
    return info, record, state, saved
