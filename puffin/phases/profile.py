"""Deterministic repository profile keyed by the checkout's immutable base."""
import hashlib
import json
import os

from ..run_store import RunStore
from ..vcs.credentials import puffin_home
from ..workspace import IGNORED_PATH_NAMES

IGNORE = IGNORED_PATH_NAMES | {'node_modules', 'vendor', 'target', 'dist', 'build', '.tox', '.mypy_cache'}


def project_settings(root):
    path = root / '.puffin/project.json'
    if not path.exists():
        return {}
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError('项目配置必须位于仓库内')
    settings = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(settings, dict):
        raise ValueError('项目配置必须为 JSON 对象')
    cmd = settings.get('test_command', '')
    if not isinstance(cmd, str):
        raise ValueError('test_command 必须是字符串')
    for name, minimum in [('test_timeout_sec', 1), ('max_fix_rounds', 0), ('max_sync_rounds', 0)]:
        value = settings.get(name, minimum)
        if type(value) is not int or value < minimum:
            raise ValueError(f'{name} 必须是大于等于 {minimum} 的整数')
    lock_mode = settings.get('test_lock')
    if lock_mode is not None and lock_mode not in ('audit', 'strict', 'off'):
        raise ValueError('test_lock 必须是 audit、strict 或 off')
    blind_mode = settings.get('blind_review')
    if blind_mode is not None and blind_mode not in ('audit', 'strict', 'off'):
        raise ValueError('blind_review 必须是 audit、strict 或 off')
    return settings


def build_profile(root, settings):
    items = sorted(root.iterdir(), key=lambda p: p.name)
    names = {p.name for p in items if p.is_file()}
    languages, managers, commands = [], [], []
    if 'pyproject.toml' in names or any(p.startswith('requirements') and p.endswith('.txt') for p in names):
        manager = 'uv' if 'uv.lock' in names else 'poetry' if 'poetry.lock' in names else 'pip'
        languages.append('Python'); managers.append(manager); commands.append('python -m pytest -q')
    if 'package.json' in names:
        manager = 'pnpm' if 'pnpm-lock.yaml' in names else 'yarn' if 'yarn.lock' in names else 'npm'
        languages.append('TypeScript' if 'tsconfig.json' in names else 'JavaScript')
        managers.append(manager); commands.append('npm test')
    for manifest, language, manager, command in [('go.mod', 'Go', 'go', 'go test ./...'),
                                                  ('Cargo.toml', 'Rust', 'cargo', 'cargo test'),
                                                  ('pom.xml', 'Java', 'Maven', '')]:
        if manifest in names:
            languages.append(language); managers.append(manager); commands.append(command)
    def entries(items):
        for child in items:
            if child.name not in IGNORE:
                yield child, child.relative_to(root).as_posix() + ('/' if child.is_dir() else '')
    tree = []
    for child, name in entries(items):
        tree.append(name)
        if child.is_dir() and not child.is_symlink() and child.resolve().is_relative_to(root):
            tree.extend(name for _, name in entries(sorted(child.iterdir(), key=lambda p: p.name)))
    docs = [name for _, name in entries(items) if name == 'docs/' or name.upper().startswith(('README', 'CHANGELOG'))]
    configured = settings.get('test_command', '').strip()
    return dict(languages=languages, packageManager=', '.join(managers), testCommand=configured or next(filter(None, commands), ''),
                testCommandSource='configured' if configured else 'inferred', docs=docs, tree=tree)


def load_profile(info):
    key = hashlib.sha256(os.fsencode(os.path.normcase(str(info.source.resolve())))).hexdigest()
    directory = info.source / 'puffin/profiles' if info.remote else puffin_home() / 'profiles' / key
    filename = directory / (info.base_sha + '.json')
    if filename.exists():
        return json.loads(filename.read_text(encoding='utf-8'))
    profile = build_profile(info.path, project_settings(info.path))
    directory.mkdir(parents=True, exist_ok=True)
    RunStore._write_json_atomic(filename, profile)
    return profile
