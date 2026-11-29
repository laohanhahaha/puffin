import json
from types import SimpleNamespace

import pytest

from puffin.phases.profile import build_profile, load_profile, project_settings


@pytest.mark.parametrize(('manifest', 'extra', 'language', 'manager', 'cmd'), [
    ('pyproject.toml', 'uv.lock', 'Python', 'uv', 'python -m pytest -q'),
    ('requirements-dev.txt', '', 'Python', 'pip', 'python -m pytest -q'),
    ('package.json', 'pnpm-lock.yaml', 'JavaScript', 'pnpm', 'npm test'),
    ('package.json', 'yarn.lock', 'JavaScript', 'yarn', 'npm test'),
    ('package.json', 'package-lock.json', 'JavaScript', 'npm', 'npm test'),
    ('go.mod', '', 'Go', 'go', 'go test ./...'), ('Cargo.toml', '', 'Rust', 'cargo', 'cargo test'),
    ('pom.xml', '', 'Java', 'Maven', ''),
])
def test_infer_manifest(tmp_path, manifest, extra, language, manager, cmd):
    (tmp_path / manifest).touch()
    if extra:
        (tmp_path / extra).touch()
    profile = build_profile(tmp_path, {})
    assert profile['languages'] == [language]
    assert (profile['packageManager'], profile['testCommand'], profile['testCommandSource']) == (manager, cmd, 'inferred')


@pytest.mark.parametrize('remote', [True, False])
def test_configured_profile_cache_is_scoped_by_source_and_revision(tmp_path, monkeypatch, remote):
    root, source = tmp_path / 'checkout', tmp_path / 'source'
    root.mkdir(); source.mkdir()
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))
    (root / '.puffin').mkdir()
    (root / '.puffin/project.json').write_text(json.dumps({'test_command': 'pytest tests', 'test_timeout_sec': 3}))
    (root / 'docs' / 'nested').mkdir(parents=True)
    (root / 'docs/nested/invisible.txt').touch()
    (root / 'node_modules').mkdir(); (root / 'README.md').touch()
    info = SimpleNamespace(remote=remote, source=source, base_sha='a'*40, path=root)
    profile = load_profile(info)
    assert profile['testCommand'] == 'pytest tests' and profile['testCommandSource'] == 'configured'
    assert profile['docs'] == ['README.md', 'docs/']
    assert profile['tree'] == ['README.md', 'docs/', 'docs/nested/']
    (root / 'go.mod').touch()
    assert load_profile(info) == profile
    info.base_sha = 'b'*40
    assert load_profile(info)['languages'] == ['Go']
    assert project_settings(root)['test_timeout_sec'] == 3
