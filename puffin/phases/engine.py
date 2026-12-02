"""The four phases share one AgentLoop, TaskState, trace and final delivery."""
import time
from datetime import datetime, timezone

from ..agent_loop import AgentLoop
from ..providers.clients import FakeModelClient
from ..providers.phase_script import PhaseScript
from ..vcs.delivery import deliver
from .budget import MeteredClient, PhaseStop
from .config_guard import config_hash
from .execution import execute
from .plan import make_plan
from .profile import load_profile, project_settings
from .resume import save_boundary
from .verification import verify

PHASES = ('profile', 'plan', 'execute', 'verify')
BUDGET = {'plan': (8, 2048), 'execute': (20, 4096), 'fix': (10, 4096), 'sync': (10, 4096)}
READ_TOOLS = ('list_files', 'read_file', 'search')


def milliseconds():
    return int(datetime.now(timezone.utc).timestamp() * 1000)


class PhaseRun:
    def __init__(self, agent, max_steps, max_tokens):
        if not agent.worktree:
            raise ValueError('四阶段模式需要独立的 worktree')
        self.agent = agent
        self.loop = AgentLoop(agent)
        self.limits = {'steps': max_steps, 'tokens': max_tokens}
        self.settings = {}
        self.config_hash = None
        self.offsets = {}
        self.progress = {}
        self.data = {
            'phases': [dict(id=name, status='pending', steps=0, stepLimit=0, tokens=0, tokenLimit=0)
                       for name in PHASES],
            'budget': {'steps': 0, 'tokens': 0, 'estimated': False, 'stepLimit': max_steps, 'tokenLimit': max_tokens},
        }

    def checkpoint(self, trigger):
        check = self.agent.create_checkpoint(self.state, self.state.user_request, trigger=trigger)
        self.agent.run_store.write_task_state(self.state)
        save_boundary(self, check)
        self.emit('checkpoint_created', checkpoint_id=check['checkpoint_id'], trigger=trigger)

    def emit(self, event, **fields):
        self.agent.emit_trace(self.state, event, fields)

    def segment(self, label, prompt, *, key=None, max_calls=None, read_only=False):
        steps, new_tokens = BUDGET[label]
        if max_calls is not None:
            steps = min(steps, max_calls)
        agent = self.agent
        use_referee = (
            label == 'plan'
            and getattr(agent, 'plan_with_referee', False)
            and getattr(agent, 'referee_client', None) is not None
        )
        original_client = agent.model_client
        client = agent.referee_client if use_referee else original_client
        section = f'{label}:{key}'
        if isinstance(client, PhaseScript):
            client.select(label, key, self.offsets.get(section, 0))
        meter = MeteredClient(client, self.phase, self.data['budget'], self.limits, steps,
                              reserve_tokens=self.data.get('team', {}).get('enabled') or getattr(agent, 'team_child', False))
        agent.model_client = meter
        tools = agent.allowed_tools
        if label == 'plan' or read_only:
            tools = tuple(name for name in (*READ_TOOLS, 'load_skill') if name in agent.tools)
        try:
            result = self.loop.segment(self.state, prompt, steps, new_tokens, tools)
        finally:
            agent.model_client = original_client
            self.offsets[section] = self.offsets.get(section, 0) + meter.returned
        if isinstance(result.error, PhaseStop):
            raise result.error
        if result.error is not None:
            raise PhaseStop('model_error', agent.redact_text(str(result.error))) from result.error
        if result.reason != 'final':
            raise PhaseStop(result.reason, result.answer)
        return result.answer

    def execute_phase(self, name):
        if name == 'profile':
            try:
                profile = load_profile(self.agent.worktree)
                self.settings = project_settings(self.agent.root)
                self.config_hash = config_hash(self.agent.root)
                size = getattr(self.agent, 'team_size', None) or self.settings.get('team')
                if size is not None:
                    from .team_plan import validate_size
                    validate_size(size)
                    if self.agent.approval_policy == 'ask':
                        self.data['team'] = dict(enabled=False, reason='ask 模式下串行执行')
                    else:
                        self.data['team'] = dict(enabled=True, size=size, batches=[], children=[], findings=[])
            except (ValueError, OSError) as exc:
                raise PhaseStop('profile_invalid', str(exc)) from exc
            self.agent.repo_profile = self.agent.redact_artifact(profile)
            self.agent._apply_prefix_state(self.agent.build_prefix())
            self.data['profile'] = self.agent.repo_profile
            self.emit('profile_ready', profile=self.data['profile'])
            return
        if name == 'plan':
            return make_plan(self)
        if name == 'execute':
            return execute(self)
        return verify(self)

    def run(self, prompt, run_id):
        restored = getattr(self.agent, 'phase_resume', None)
        if restored is None:
            self.state, started = self.loop.prepare(prompt, run_id)
            self.state.phase_data = self.data
            if getattr(self.agent, 'review_context', None):
                root, current, feedback = self.agent.review_context
                self.data['follow_up'] = dict(of=root.run_id, round=current.record['round'], pr_number=root.number)
                self.emit('follow_up_feedback', count=feedback.count, authors=list(feedback.authors), truncated=feedback.truncated)
        else:
            self.state, saved = restored
            started = time.monotonic()
            self.data = self.state.phase_data
            self.offsets = saved['script_offsets']
            self.settings, self.config_hash = saved['settings'], saved['config_hash']
            self.progress = saved['progress']
            self.agent.loaded_skills = list(saved.get('loaded_skills', []))
            self.agent.current_task_state = self.state
            self.agent.current_run_dir = self.agent.run_store.run_dir(run_id)
            self.agent.repo_profile = self.data.get('profile')
            self.agent._apply_prefix_state(self.agent.build_prefix())
            self.state.status, self.state.stop_reason, self.state.final_answer = 'running', '', ''
            self.data['budget'].update(stepLimit=self.limits['steps'], tokenLimit=self.limits['tokens'])
            client = self.agent.model_client
            if isinstance(client, FakeModelClient) and not isinstance(client, PhaseScript):
                client.outputs = client.outputs[sum(self.offsets.values()):]
            self.emit('run_resumed', checkpoint_id=self.state.checkpoint_id)

        try:
            for phase in self.data['phases']:
                self.phase = phase
                if self.phase['status'] == 'done':
                    continue
                name = self.phase['id']
                step_limit, token_limit = BUDGET.get(name, (0, 0))
                self.phase.update(status='running', startedAt=milliseconds(), stepLimit=step_limit, tokenLimit=token_limit)
                self.phase_event('phase_started')
                try:
                    self.execute_phase(name)
                except PhaseStop as exc:
                    self.phase['status'] = 'blocked' if exc.reason in ('plan_rejected', 'run_budget_exhausted') else 'failed'
                    raise
                else:
                    self.phase['status'] = 'done'
                finally:
                    self.phase['finishedAt'] = milliseconds()
                    self.phase_event('phase_finished')
                self.checkpoint(f'{name}_finished')
        except PhaseStop as exc:
            self.state.stop(exc.reason, final_answer=str(exc))
        else:
            self.state.finish_success(self.data.get('verification', {}).get('reason') or '已完成计划和验证。')
        self.checkpoint(self.state.stop_reason)
        if self.state.stop_reason == 'run_budget_exhausted':
            info = self.agent.worktree
            self.agent.change_summary = dict(base_sha=info.base_sha, branch=info.branch, worktree_path=str(info.path),
                                             changed_files=[], diff_stat=dict(files=0, additions=0, deletions=0))
        else:
            self.agent.phase_config_hash = self.config_hash
            deliver(self.agent, self.state)
        self.emit('run_finished', status=self.state.status, stop_reason=self.state.stop_reason,
                  final_answer=self.state.final_answer, run_duration_ms=int((time.monotonic() - started) * 1000))
        report = self.agent.redact_artifact(self.agent.build_report(self.state))
        self.agent.run_store.write_report(self.state, report)
        return self.state.final_answer

    def phase_event(self, event):
        self.emit(event, phase=self.phase['id'], **self.phase)
