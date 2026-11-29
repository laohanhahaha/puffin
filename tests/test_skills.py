import json

import pytest

from puffin import FakeModelClient, Puffin, SessionStore, WorkspaceContext
from puffin.cli import build_arg_parser
from puffin.skills import SkillCatalog, parse


def place(root, name, body='正文'):
    path = root / name / 'SKILL.md'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'---\nname: {name}\ndescription: {"描" * 200}\n---\n{body}', encoding='utf8')


@pytest.mark.parametrize('name,description,body', [('a!', 'd', 'b'), ('b', 'd', 'b'), ('a', '', 'b'),
                                                  ('a', 'd' * 201, 'b'), ('a', 'd', 'b' * 8001)])
def test_format(name, description, body):
    with pytest.raises(ValueError):
        parse(f'---\nname: {name}\ndescription: {description}\n---\n{body}', 'a', 'repo')
    with pytest.raises(ValueError):
        parse('---\nname: a\n---\nbody', 'a', 'repo')


def test_precedence_and_bounded_listing(tmp_path):
    home = tmp_path / 'home'
    place(home / 'skills', 'a', 'user version')
    place(tmp_path / '.puffin/skills', 'a', 'repo version')
    for i in range(21):
        place(tmp_path / '.puffin/skills', f'skill-{i:02d}')
    catalog = SkillCatalog(tmp_path, home)
    assert len(catalog.entries) == 20 and len(catalog.listing()) <= 1500
    assert catalog.require('a').body == 'user version'
    assert [row['reason'] for row in catalog.notices] == ['user_override', 'limit', 'limit']
    assert all(name in catalog.listing() for name in catalog.entries)


def test_runtime_disclosure_and_protection(tmp_path, monkeypatch):
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))
    body = 'x' * 7500 + 'tail-marker'
    folder = tmp_path / '.puffin/skills'
    place(folder, 'sample', body)
    place(folder, 'pre', 'preloaded-marker')
    client = FakeModelClient(['<tool>{"name":"load_skill","args":{"name":"sample"}}</tool>', '<final>ok</final>'])
    names = build_arg_parser().parse_args(['--skill', 'pre', '--skill', 'pre']).skill
    agent = Puffin(client, WorkspaceContext.build(tmp_path), SessionStore(tmp_path/'.puffin/sessions'), preload_skills=names)
    assert 'load_skill' in agent.prefix and '仅作参考' in agent.prefix and body not in agent.prefix
    agent.ask('inspect', run_id='run_skill')
    assert body not in client.prompts[0] and 'preloaded-marker' in client.prompts[0]
    assert body in client.prompts[1]
    report = agent.run_store.load_report('run_skill')['skills']
    assert report['loaded'] == ['sample'] and report['preloaded'] == ['pre']
    events = [json.loads(line) for line in agent.run_store.trace_path('run_skill').read_bytes().splitlines()]
    assert [e['name'] for e in events if e['event'] == 'skill_loaded'] == ['pre', 'sample']
    assert next(e for e in events if e['event'] == 'skills_available')['available'] == report['available']
    assert '找不到 skill' in agent.run_tool('load_skill', {'name': 'other'})
    agent.phase_limits = (8, 5000)
    for method, args in [('write_file', {'content': 'replace'}), ('patch_file', {'old': body, 'new': 'replace'})]:
        result = agent.run_tool(method, dict(path='.puffin/skills/sample/SKILL.md', **args))
        assert 'skills' in result and body in (folder / 'sample/SKILL.md').read_text('utf8')


def test_empty_catalog_matches_p2_prefix_bytes(tmp_path, monkeypatch):
    from puffin.prompt_prefix import build_prompt_prefix

    class FixedWorkspace:
        def text(self): return 'static workspace'
        def fingerprint(self): return 'static fingerprint'

    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))
    agent = Puffin(FakeModelClient([]), WorkspaceContext.build(tmp_path), SessionStore(tmp_path/'.puffin/sessions'))
    prefix = build_prompt_prefix(FixedWorkspace(), agent.tools, platform='nt', skill_listing=agent.skills.listing())
    # SHA-256 of the UTF-8 bytes and serialized tool schemas (updated for the Puffin rename).
    assert prefix.hash == '669692d4b059d59998abfb5e8b86f7213f4ea13bf1d9ee436dd11403c4fa22f8'
    assert prefix.tool_signature == '4426765ffaaf28349778456b4696f3dae2f5ff87eb4b74ad4e8c4e86ee0437fb'
