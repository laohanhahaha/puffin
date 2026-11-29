"""Start a loopback Puffin demo. Run --smoke for unattended HTTP acceptance."""
import argparse
import json
import os
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import webbrowser
from contextlib import ExitStack
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

if __package__:
    from .fake_github import FakeGitHubState, fake_github
else:
    from fake_github import FakeGitHubState, fake_github

ROOT = Path(__file__).resolve().parents[1]
SCENES = ('fixed', 'failed', 'suspicious', 'missing')
NOTICE = '离线演示：模型输出是脚本化剧本，GitHub 是本地假服务器'
TEST = 'from calc import value\n\ndef test_basic(): assert True\n\ndef test_value(): assert value() == 2\n'
# Execute every assertion in the tiny sample with just the standard library.
CHECK = '''import test_calc
checks = [fn for name, fn in vars(test_calc).items() if name.startswith('test_')]
failed = 0
for check in checks:
    try:
        check()
    except AssertionError:
        print('FAILED ' + check.__name__)
        failed += 1
counts = []
if failed:
    counts.append(f'{failed} failed')
if len(checks) > failed:
    counts.append(f'{len(checks) - failed} passed')
print(', '.join(counts))
raise SystemExit(1 if failed or not checks else 0)
'''


def prerequisites():
    if sys.version_info < (3, 10):
        raise ValueError('需要 Python 3.10 或更高版本')
    for tool in ('git', 'node', 'npm'):
        if not shutil.which(tool):
            raise ValueError(f'缺少 {tool}，请先安装')
    version = subprocess.check_output(['node', '--version'], text=True)
    if int(version.strip().lstrip('v').split('.')[0]) < 20:
        raise ValueError('需要 Node 20 或更高版本')


def check_boundary(folder, env):
    result = subprocess.run(['git', 'rev-parse', '--git-dir'], cwd=folder, env=env, capture_output=True)
    if result.returncode == 0:
        raise ValueError(f'实验目录位于 Git 仓库之内，请调整临时目录：{folder}')


def seed_projects(lab, env, provider, sandbox='none'):
    def git(*args, cwd=lab):
        subprocess.run(['git', *args], cwd=cwd, env=env, check=True, stdout=subprocess.DEVNULL)

    seed = lab / 'seed'
    git('init', '-q', '-b', 'main', str(seed))
    shutil.copytree(ROOT / 'demo/scenarios/skills', seed / '.puffin/skills')
    for name, text in {'.puffin/project.json': '{"test_command":"python check.py"}',
                       'calc.py': 'def value(): return 1\n', 'test_calc.py': TEST,
                       'check.py': CHECK, '.gitignore': '__pycache__/\n'}.items():
        (seed / name).write_text(text, encoding='utf8')
    if sandbox == 'docker':
        config = seed / '.puffin/project.json'
        config.write_text(json.dumps({**json.loads(config.read_bytes()), 'image': 'python:3.13-slim'}), encoding='utf8')
    git('add', '--force', '.', cwd=seed)
    git('-c', 'user.name=Puffin Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'sample', cwd=seed)
    projects = []
    if provider:
        projects.append(dict(id='local/calc', path=str(seed), defaultBranch='main', runnerArgs=['--provider', provider]))
    else:
        for scene in (*SCENES, 'reject'):
            project = f'demo-owner/{scene}'
            bare = lab / 'remotes' / project
            bare.parent.mkdir(parents=True, exist_ok=True)
            git('clone', '-q', '--bare', str(seed), str(bare))
            git('config', 'uploadpack.allowFilter', 'true', cwd=bare)
            script = ROOT / 'demo/scenarios' / (('fixed' if scene == 'reject' else scene) + '.json')
            projects.append(dict(id=project, url='https://github.com/' + project, defaultBranch='main',
                                 runnerArgs=['--provider', 'scripted', '--script', str(script)]))
    if sandbox == 'docker':
        for project in projects:
            project['sandbox'] = 'docker'
    (lab / 'projects.json').write_text(json.dumps(projects), encoding='utf8')


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def remove_lab(lab):
    resolved = lab.resolve()
    if resolved.parent != Path(tempfile.gettempdir()).resolve() or not resolved.name.startswith('puffin-demo-'):
        raise ValueError(f'Unexpected demo cleanup path: {resolved}')

    def retry_readonly(func, path, exc_info):
        if not isinstance(exc_info[1], PermissionError) or not Path(path).resolve().is_relative_to(resolved):
            raise exc_info[1]
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
        func(path)

    shutil.rmtree(resolved, onerror=retry_readonly)


def stop(process):
    if process.poll() is not None:
        return
    if os.name == 'nt':
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(process.pid)], capture_output=True)
    else:
        os.killpg(process.pid, signal.SIGTERM)
    process.wait(timeout=15)


def request(url, data=None):
    req = Request(url, data=json.dumps(data).encode() if data is not None else None,
                  headers={'X-Puffin-Client': 'web', 'Content-Type': 'application/json'})
    with urlopen(req, timeout=30) as response:
        return json.load(response)


def ready(url, proc):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f'服务启动失败，退出码 {proc.returncode}')
        try:
            with urlopen(url, timeout=1):
                return
        except (OSError, URLError):
            time.sleep(.1)
    raise TimeoutError(f'服务启动超时 {url}')


def smoke(api, requests):
    print('scene       delivery          draft PR', flush=True)
    for scene in SCENES:
        count = len(requests)
        row = request(api + '/runs', dict(repoId='demo-owner/' + scene, task='Correct the return value',
                                          approvalMode='auto', publish=True))
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            run = next((r for r in request(api + '/state')['runs'] if r['id'] == row['id']), None)
            if run and run.get('finishedAt'):
                break
            time.sleep(.25)
        else:
            raise TimeoutError(scene)
        calls = len(requests) - count
        print(f"{scene:11} {run['status']:17} {calls}", flush=True)
        publish = scene in ('fixed', 'suspicious')
        if run['status'] != ('delivered' if publish else 'delivered_local') or calls != int(publish):
            raise ValueError(f"{scene}: {run.get('delivery')}")
        if scene == 'suspicious' and '[!WARNING]' not in requests[-1]['body']:
            raise ValueError('suspicious: PR 缺少警告')
        if scene == 'missing' and run['syncCheck']['tests'] != 'missing':
            raise ValueError('missing: 未报告缺失测试')
        if scene == 'failed' and run['verification']['status'] != 'failed':
            raise ValueError('failed: 未报告测试失败')


def run(args):
    prerequisites()
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith(('PUFFIN_', 'GIT_', 'VITE_'))}
    if args.provider:
        prefix = args.provider.upper() + '_'
        for key, value in os.environ.items():
            if key.startswith(('PUFFIN_' + prefix, prefix)):
                env[key] = value
    npm = shutil.which('npm')
    for package in (('web',) if args.mock else ('gateway', 'web')):
        folder = ROOT / package
        if not (folder / 'node_modules').is_dir():
            print(f'{package} 将从 npm 安装依赖', flush=True)
            subprocess.run([npm, 'ci'], cwd=folder, env=env, check=True)
        if package == 'gateway':
            subprocess.run([npm, 'run', 'build'], cwd=folder, env=env, check=True)
    with ExitStack() as stack:
        check_boundary(tempfile.gettempdir(), env)
        lab = Path(tempfile.mkdtemp(prefix='puffin-demo-')).resolve()
        print(f'实验目录 {lab}', flush=True)
        if not args.keep:
            stack.callback(remove_lab, lab)
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=str(lab / 'gitconfig'),
                   PUFFIN_HOME=str(lab / 'home'), PYTHONUTF8='1', PUFFIN_PYTHON=sys.executable,
                   PATH=str(Path(sys.executable).parent) + os.pathsep + env['PATH'])
        (lab / 'gitconfig').touch()

        def launch(package, argv, url):
            process = subprocess.Popen(['node', *argv], cwd=ROOT / package, env=env,
                                       start_new_session=os.name != 'nt')
            stack.callback(stop, process)
            ready(url, process)
            return process

        if not args.mock:
            seed_projects(lab, env, args.provider, getattr(args, 'sandbox', 'none'))
            port = free_port()
            api = f'http://127.0.0.1:{port}/api'
            env.update(PUFFIN_GATEWAY_PORT=str(port), PUFFIN_PROJECTS=str(lab / 'projects.json'),
                       PUFFIN_REPO_ALLOWLIST='local/*' if args.provider else 'demo-owner/*',
                       PUFFIN_DEMO_NOTICE=f'真实模型：{args.provider}，只在本地样例仓库运行' if args.provider else NOTICE)
            if not args.provider:
                gh_state = FakeGitHubState()
                if not args.smoke:
                    gh_state.issues['demo-owner/fixed', 14] = {
                        'number': 14,
                        'state': 'open',
                        'title': '修正 calc.value() 返回值与边界测试不一致的问题',
                        'body': '当前 `calc.value()` 返回 `1`，但 `test_calc.py` 期望返回 `2`。\n\n请排查计算逻辑并确认所有测试通过。',
                        'user': {'login': 'demo-owner'},
                        'labels': [{'name': 'bug', 'color': 'd73a4a'}, {'name': 'puffin-ready', 'color': '0e8a16'}],
                        'comments': 1,
                        'updated_at': '2026-11-28T10:15:00Z',
                        'html_url': 'https://github.com/demo-owner/fixed/issues/14',
                    }
                    gh_state.comments['demo-owner/fixed', 14] = [
                        {
                            'id': 1,
                            'user': {'login': 'reviewer'},
                            'body': '修复时请保持 `test_basic` 与 `test_value` 均不被删除。',
                            'updated_at': '2026-11-28T11:00:00Z',
                            'created_at': '2026-11-28T11:00:00Z',
                        }
                    ]
                    gh_state.issues['demo-owner/fixed', 18] = {
                        'number': 18,
                        'state': 'open',
                        'title': '为 calc 模块补充 README 使用说明',
                        'body': '新成员反馈缺少本地运行 `python check.py` 的说明文档，建议补一份简短 README。',
                        'user': {'login': 'alice'},
                        'labels': [{'name': 'documentation', 'color': '0075ca'}],
                        'comments': 0,
                        'updated_at': '2026-11-27T09:30:00Z',
                        'html_url': 'https://github.com/demo-owner/fixed/issues/18',
                    }
                url, requests = stack.enter_context(fake_github(gh_state, demo_repos=['demo-owner/'+scene for scene in SCENES]))
                env.update(PUFFIN_GITHUB_API=url, PUFFIN_GITHUB_GIT_BASE=(lab / 'remotes').as_uri(),
                           PUFFIN_GITHUB_CLIENT_ID='puffin-offline-demo', PUFFIN_GITHUB_OAUTH_URL=url)
            source = subprocess.check_output([sys.executable, '-c', 'import puffin; print(puffin.__file__)'],
                                             cwd=ROOT, env=env, text=True).strip()
            if not Path(source).resolve().is_relative_to(ROOT / 'puffin'):
                raise RuntimeError(f'导入了实验仓库之外的 puffin: {source}')
            print(f'Python {sys.executable}\npuffin {source}', flush=True)
            launch('gateway', ['dist/main.js'], api + '/state')
            if not args.provider:
                request(api + '/github/auth/start', {})
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline:
                    status = request(api + '/github/auth/status')
                    if status['pendingFlow']['status'] == 'approved' and not status.get('syncError'):
                        break
                    if status['pendingFlow']['status'] != 'pending':
                        raise RuntimeError('离线 GitHub App 授权或同步失败')
                    time.sleep(.2)
                else:
                    raise TimeoutError('离线设备授权超时')
            if args.smoke:
                return smoke(api, requests)
        env['VITE_GATEWAY'] = 'mock' if args.mock else 'real'
        web = f'http://127.0.0.1:{args.port}'
        proc = launch('web', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', str(args.port), '--strictPort'], web)
        print(f'{web}\nCtrl+C 退出', flush=True)
        if not (args.mock or args.provider):
            print('fixed 修复后交付；failed 测试失败；suspicious 删测试并标警告；missing 缺测试；reject 在计划卡选择拒绝。', flush=True)
        if not args.no_browser:
            webbrowser.open(web)
        proc.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--smoke', action='store_true')
    modes.add_argument('--mock', action='store_true')
    modes.add_argument('--provider', choices=('deepseek', 'openai', 'anthropic', 'ollama'))
    parser.add_argument('--sandbox', choices=('none', 'docker'), default='none')
    parser.add_argument('--keep', action='store_true')
    parser.add_argument('--port', type=int, default=5173, help='Frontend port')
    parser.add_argument('--no-browser', action='store_true')
    try:
        run(parser.parse_args())
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as err:
        parser.exit(1, f'{err}\n')
