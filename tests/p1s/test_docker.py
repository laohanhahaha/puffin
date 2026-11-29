import json
import os
import subprocess
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

from puffin.docker_executor import DockerExecutor, SandboxError, select_image
from puffin.phases.verification import run_command
from puffin.tool_context import ToolContext


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    log = tmp_path / 'docker.jsonl'
    scenario = tmp_path / 'scenario.json'
    scenario.write_text('{}')
    monkeypatch.setenv('PUFFIN_DOCKER', str(Path(__file__).with_name('fake_docker.cmd' if os.name == 'nt' else 'fake_docker.py')))
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_LOG', str(log))
    monkeypatch.setenv('PUFFIN_FAKE_DOCKER_SCENARIO', str(scenario))
    def configure(**steps):
        scenario.write_text(json.dumps(steps))
    def calls():
        return [json.loads(line) for line in log.read_bytes().splitlines()]
    return configure, calls


def test_setup_then_isolate_and_execute(tmp_path, fixture):
    configure, calls = fixture
    configure(agent={'stdout': 'output', 'code': 124})
    command = 'echo "two words" && pwd'
    events = []
    with DockerExecutor(tmp_path, 'unit', 'python:3.13-slim', setup_command='prepare',
                        emit=lambda name, **fields: events.append(name)) as executor:
        code, out, _, timed_out, _ = executor.run(command, 9, {'PATH': 'sensitive', 'PUFFIN_GITHUB_OAUTH_TOKEN': 'fixture-key'})
        assert (code, out, timed_out) == (124, 'output', True)
        assert executor.detail['setup']['exitCode'] == 0 and executor.detail['network'] == 'none'
    run, setup, disconnect, inspect, probe, agent, rm = calls()
    for option, value in [('--network','bridge'), ('--memory','4g'), ('--pids-limit','512'), ('--cpus','2'),
                          ('--security-opt','no-new-privileges'), ('--mount',f'type=bind,source={tmp_path},target=/workspace')]:
        assert run.count(option) == 1 and run[run.index(option)+1] == value
    assert '-v' not in run and '--privileged' not in run
    assert setup[-1] == 'prepare' and disconnect[:3] == ['network', 'disconnect', 'bridge']
    assert inspect[0] == 'inspect' and probe[:3] == ['exec', '--user', '1000:1000']
    assert agent[-1] == command and '1000:1000' in agent
    assert all('fixture-key' not in arg and 'sensitive' not in arg for arg in agent)
    assert rm == ['rm', '-f', 'a'*64]
    assert events == ['sandbox_started', 'sandbox_setup', 'sandbox_isolated', 'sandbox_removed']


@pytest.mark.parametrize('step', ['setup', 'network', 'inspect', 'probe'])
def test_setup_or_isolation_failure_removes_container(tmp_path, fixture, step):
    configure, calls = fixture
    configure(**{step: {'code': 2}})
    with pytest.raises(SandboxError):
        with DockerExecutor(tmp_path, 'unit', 'python:3.13-slim', setup_command='prepare'):
            pytest.fail('entered agent stage')
    assert calls()[-1][0] == 'rm'


def test_name_collision_preserves_existing_container(tmp_path, fixture):
    configure, calls = fixture
    configure(run={'code': 125})
    with pytest.raises(SandboxError):
        with DockerExecutor(tmp_path, 'unit', 'python:3.13-slim'):
            pytest.fail('entered agent stage')
    assert [row[0] for row in calls()] == ['run']


def test_timeout_of_docker_client_destroys_container(tmp_path, fixture, monkeypatch):
    _, calls = fixture
    with DockerExecutor(tmp_path, 'unit', 'python:3.13-slim') as executor:
        call = executor._call
        def hung(args, timeout, check=True):
            if args[0] == 'exec':
                raise subprocess.TimeoutExpired(args, timeout)
            return call(args, timeout, check)
        monkeypatch.setattr(executor, '_call', hung)
        assert executor.run('test', 1, {})[3:] == (True, True)
        with pytest.raises(SandboxError):
            executor.run('again', 1, {})
    assert [row[0] for row in calls()] == ['run', 'rm']


def test_select_image():
    assert select_image({}, ['Python']) == 'python:3.13-slim'
    assert select_image({}, ['JavaScript']) == 'node:24-slim'
    with pytest.raises(SandboxError, match='sandbox_image_unknown'):
        select_image({}, ['Rust'])
    for image in ('--privileged', 'm; echo x', '', 2):
        with pytest.raises(ValueError):
            select_image({'image': image}, [])


@pytest.mark.skipif(os.getenv('PUFFIN_TEST_DOCKER') != '1', reason='set PUFFIN_TEST_DOCKER=1 for real Docker')
@pytest.mark.parametrize('setup', ['', 'true'])
def test_real_docker(tmp_path, monkeypatch, setup):
    monkeypatch.delenv('PUFFIN_DOCKER', raising=False)
    name = 'integration-' + uuid.uuid4().hex
    with DockerExecutor(tmp_path, name, 'python:3.13-slim', setup_command=setup) as executor:
        cmd = 'id -u; env; echo verified > marker'
        code, out, _, _, _ = executor.run(cmd, 10, {'PUFFIN_GITHUB_OAUTH_TOKEN': 'fixture-secret'})
        assert code == 0 and out.splitlines()[0] == '1000'
        assert 'fixture-secret' not in out and 'PUFFIN_GITHUB_OAUTH_TOKEN' not in out
        assert (tmp_path/'marker').read_text().strip() == 'verified'
        assert executor.run('python -I -c "import urllib.request; urllib.request.urlopen(\'https://example.com\', timeout=2)"', 8, {})[0] != 0
        context = ToolContext(tmp_path, tmp_path.joinpath, dict, 0, 1, str, shell_executor=executor)
        agent = SimpleNamespace(tool_context=lambda: context, redact_text=str)
        assert run_command(agent, 'test "$(id -u)" = 1000 && echo "1 passed"', 5)['passed'] == 1
        assert executor.run('sleep 5', 1, {})[3]
    assert not subprocess.check_output(['docker', 'ps', '-aq', '--filter', 'label=puffin.run='+name]).strip()
