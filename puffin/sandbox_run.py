"""Bind an isolated executor for the lifetime of a single worktree run."""
import json
import subprocess
from contextlib import ExitStack

from .agent_loop import AgentLoop
from .docker_executor import DockerExecutor, SandboxError, select_image
from .phases.profile import build_profile, project_settings
from .vcs.git import git


def _executor(agent, run_id):
    settings = project_settings(agent.root)
    # Use the base revision as the authority for commands that may run with a network.
    base = agent.worktree.base_sha
    config_path = '.puffin/project.json'
    listing = git(agent.root, 'ls-tree', '--name-only', base, '--', config_path).stdout
    frozen = json.loads(git(agent.root, 'show', f'{base}:{config_path}').stdout) if listing else {}
    if settings != frozen:
        raise SandboxError('project_config_changed')
    languages = build_profile(agent.root, settings)['languages']
    image = select_image(settings, languages)
    return DockerExecutor(agent.root, run_id, image, setup_command=settings.get('setup_command', ''),
                          setup_timeout_sec=settings.get('setup_timeout_sec', 600),
                          emit=lambda event, **fields: agent.emit_trace(run_id, event, fields))


def isolated_run(agent, prompt, run_id, run):
    if not agent.worktree or agent.worktree.run_id != run_id:
        raise ValueError('Docker sandbox requires the run worktree')
    with ExitStack() as cleanup:
        try:
            executor = _executor(agent, run_id)
            agent.sandbox_detail = executor.detail
            cleanup.enter_context(executor)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as exc:
            reason = str(exc) if str(exc) in ('sandbox_network_not_isolated', 'sandbox_image_unknown',
                                              'project_config_changed') else 'sandbox_start_failed'
            if getattr(agent, 'phase_resume', None):
                state = agent.phase_resume[0]
            else:
                state, _ = AgentLoop(agent).prepare(prompt, run_id)
            state.stop(reason, final_answer=agent.redact_text(str(exc)))
            agent.run_store.write_task_state(state)
            agent.emit_trace(state, 'run_finished', {'status': state.status, 'stop_reason': reason})
            agent.run_store.write_report(state, agent.redact_artifact(agent.build_report(state)))
            return state.final_answer
        agent.shell_executor = executor
        agent.tools = agent._apply_tool_allowlist(agent.build_tools())
        agent._apply_prefix_state(agent.build_prefix())
        return run(prompt, run_id)
