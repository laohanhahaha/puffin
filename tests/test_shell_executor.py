from types import SimpleNamespace

from puffin.phases.verification import run_command
from puffin.tool_context import ToolContext
from puffin.tools import HostExecutor, _run_host_process, tool_run_shell


def test_default_executor_matches_direct_host_process(tmp_path):
    context = ToolContext(tmp_path, tmp_path.joinpath, dict, 0, 1, str)
    command = 'echo puffin-executor'
    assert isinstance(context.shell_executor, HostExecutor)
    result = context.shell_executor.run(command, 10, {})
    assert result == _run_host_process(tmp_path, command, 10, {})
    assert result == (0, 'puffin-executor', '', False, False)


def test_shell_tool_and_verification_use_same_executor(tmp_path):
    calls = []
    def execute(command, timeout, env):
        calls.append((command, timeout, env))
        return 0, '2 passed', '', False, False

    env = {'LANG': 'C'}
    context = ToolContext(tmp_path, tmp_path.joinpath, lambda: env, 0, 1, str,
                          shell_executor=SimpleNamespace(run=execute))
    assert '2 passed' in tool_run_shell(context, {'command': 'tool', 'timeout': 9})
    agent = SimpleNamespace(tool_context=lambda: context, redact_text=str)
    assert run_command(agent, 'verify', 27)['passed'] == 2
    assert [(cmd, timeout) for cmd, timeout, _ in calls] == [('tool', 9), ('verify', 27)]
    assert calls[0][2] == env == {'LANG': 'C'}
    assert calls[1][2]['PYTHONPYCACHEPREFIX']
