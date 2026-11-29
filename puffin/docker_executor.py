"""One Linux container per run. Only the worktree is shared with the host."""
import csv
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from .vcs.worktree import validate_run_id


class SandboxError(RuntimeError):
    pass


def select_image(settings, languages):
    if 'image' in settings:
        image = settings['image']
        if not isinstance(image, str) or not re.fullmatch(r'[a-z0-9][a-z0-9./:@_-]*', image):
            raise ValueError('invalid sandbox image')
        return image
    for language in languages:
        if language == 'Python':
            return 'python:3.13-slim'
        if language in ('JavaScript', 'TypeScript'):
            return 'node:24-slim'
    raise SandboxError('sandbox_image_unknown')


def _mount_argument(root):
    stream = io.StringIO()
    csv.writer(stream).writerow(['type=bind', f'source={root}', 'target=/workspace'])
    return stream.getvalue().rstrip('\r\n')


class DockerExecutor:
    def __init__(self, root, run_id, image, *, setup_command='', setup_timeout_sec=600, emit=None):
        self.root = Path(root).resolve(strict=True)
        self.run_id = validate_run_id(run_id)
        self.name = 'puffin-' + run_id
        self.image = select_image({'image': image}, [])
        if not isinstance(setup_command, str) or type(setup_timeout_sec) is not int or setup_timeout_sec < 1:
            raise ValueError('invalid sandbox setup configuration')
        self.setup = setup_command
        self.setup_timeout = setup_timeout_sec
        self.emit = emit or (lambda event, **fields: None)
        self.detail = dict(image=image, container=self.name, network=None, setup=None)
        executable = os.environ.get('PUFFIN_DOCKER') or 'docker'
        # Python CLI fixtures accept the same argv without going through cmd.exe.
        self.cli = [sys.executable, executable] if executable.endswith('.py') else [executable]
        self.batch_fixture = os.name == 'nt' and Path(executable).suffix.lower() in ('.bat', '.cmd')
        self.container = None
        self.ready = False

    def _call(self, args, timeout, check=True):
        # For Windows batch adapters, keep all command text out of cmd.exe's command line.
        argv = self.cli if self.batch_fixture else self.cli + args
        environment = dict(os.environ, PUFFIN_DOCKER_ARGV=json.dumps(args)) if self.batch_fixture else None
        result = subprocess.run(argv, env=environment, stdin=subprocess.DEVNULL, capture_output=True,
                                encoding='utf-8', errors='replace', timeout=timeout)
        if check and result.returncode:
            raise SandboxError(f'docker {args[0]} failed ({result.returncode}): {result.stderr.strip()}')
        return result

    def __enter__(self):
        if self.container:
            raise SandboxError('sandbox already running')
        with tempfile.TemporaryDirectory() as directory:
            cidfile = Path(directory) / 'cid'
            args = ['run', '-d', '--cidfile', str(cidfile), '--pull', 'never', '--name', self.name,
                    '--label', 'puffin.run=' + self.run_id, '--cpus', '2', '--memory', '4g', '--pids-limit', '512',
                    '--security-opt', 'no-new-privileges', '--mount', _mount_argument(self.root), '-w', '/workspace',
                    '--network', 'bridge' if self.setup else 'none', '--entrypoint', '/bin/sleep', self.image, 'infinity']
            try:
                try:
                    self._call(args, 90)
                finally:
                    # On a name collision, the other run's container is never ours to remove.
                    if cidfile.is_file():
                        cid = cidfile.read_text(encoding='ascii').strip()
                        if re.fullmatch('[0-9a-f]{64}', cid):
                            self.container = cid
                if not self.container:
                    raise SandboxError('docker did not return a container id')
                self.emit('sandbox_started', container=self.name, image=self.image)
                if self.setup:
                    self._setup_and_disconnect()
                self.detail['network'] = 'none'
                self.ready = True
                self.emit('sandbox_isolated', container=self.name, network='none')
                return self
            except BaseException:
                self.close()
                raise

    def _setup_and_disconnect(self):
        started = time.monotonic()
        result = self._call(['exec', '--user', '0:0', self.container, '/usr/bin/timeout', '-k', '5',
                             str(self.setup_timeout), '/bin/sh', '-c', self.setup], self.setup_timeout + 15, False)
        self.detail['setup'] = dict(command=self.setup, exitCode=result.returncode,
                                    durationMs=round((time.monotonic() - started) * 1000))
        self.emit('sandbox_setup', **self.detail['setup'])
        if result.returncode:
            raise SandboxError(f'sandbox_setup_failed ({result.returncode})')
        self._call(['network', 'disconnect', 'bridge', self.container], 20)
        networks = self._call(['inspect', '--format', '{{json .NetworkSettings.Networks}}', self.container], 15)
        if json.loads(networks.stdout) not in ({}, None):
            raise SandboxError('sandbox_network_not_isolated')
        # Require a local no-route result. DNS failure or an unresponsive peer is ambiguous.
        probe = '''if command -v python >/dev/null; then
exec python -I -c 'import socket,errno,sys; s=socket.socket(); s.settimeout(2); sys.exit(s.connect_ex(("192.0.2.1", 443)) != errno.ENETUNREACH)'
fi
exec node -e 'const s=require("net").connect(443,"192.0.2.1"); s.on("connect",()=>process.exit(1)); s.on("error",e=>process.exit(e.code==="ENETUNREACH"?0:1)); s.setTimeout(2000,()=>process.exit(1))' '''
        if self._call(['exec', '--user', '1000:1000', self.container, '/bin/sh', '-c', probe], 10, False).returncode:
            raise SandboxError('sandbox_network_not_isolated')

    def run(self, command, timeout, env):
        if not self.ready:
            raise SandboxError('sandbox is not ready')
        variables = ['-e', 'HOME=/tmp/home', '-e', 'LANG=C.UTF-8']
        if 'PYTHONPYCACHEPREFIX' in env:
            variables += ['-e', 'PYTHONPYCACHEPREFIX=/tmp/pycache-' + uuid.uuid4().hex]
        args = ['exec', '-i', '--user', '1000:1000', '-w', '/workspace', *variables,
                self.container, '/usr/bin/timeout', '-k', '5', str(timeout), '/bin/sh', '-c', command]
        try:
            result = self._call(args, timeout + 15, False)
        except subprocess.TimeoutExpired:
            # Without a responsive exec client, only whole-container teardown confirms termination.
            self.close()
            return -1, '', 'sandbox command exceeded the host timeout', True, True
        timed_out = result.returncode == 124
        return result.returncode, result.stdout.strip(), result.stderr.strip(), timed_out, timed_out

    def close(self):
        self.ready = False
        if self.container:
            self._call(['rm', '-f', self.container], 30)
            self.container = None
            self.emit('sandbox_removed', container=self.name)

    def __exit__(self, *exc):
        self.close()
