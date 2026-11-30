"""The CLI opens a fixture PR, advances it one commit and ignores its own reply."""
import json
import os
from pathlib import Path

from demo.fake_github import FakeGitHubState, fake_github
from demo.run import seed_projects
from puffin import cli
from puffin.vcs.git import git_text
from puffin.workspace import now


def test_cli_review_cycle(tmp_path, monkeypatch, capsys):
    seed_projects(tmp_path, os.environ.copy(), None)
    state = FakeGitHubState()
    repo = 'demo-owner/fixed'
    bare = tmp_path / 'remotes' / repo
    monkeypatch.setenv('PUFFIN_GITHUB_GIT_BASE', (tmp_path/'remotes').as_uri())
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'offline-fixture')
    script = Path(__file__).resolve().parents[2] / 'demo/scenarios/fixed.json'
    common = ['--json', '--approval', 'auto', '--publish', '--provider', 'scripted', '--script']
    def run(*args):
        code = cli.main(list(args))
        out = capsys.readouterr().out
        assert code == 0, out
        start, finish = map(json.loads, out.splitlines())
        assert start['run_id'] == finish['run_id']
        report = Path(finish['report_path'])
        return json.loads(report.read_bytes()), report.parent
    with fake_github(state) as (api, _):
        monkeypatch.setenv('PUFFIN_GITHUB_API', api)
        root, _ = run(*common, str(script), '--repo', 'https://github.com/'+repo, '--phases', '--', 'repair calculator')
        assert root['delivery']['kind'] == 'pr'
        root_id = root['run_id']
        pull = state.pulls[repo, 1]
        before = pull.sha = root['change_summary']['head_sha']
        item = {'user': {'login': 'demo-owner'}, 'created_at': now()}
        pull.inline.append(dict(item, path='calc.py', line=2, body='Document the return value'))
        pull.reviews.append(dict(item, state='COMMENTED', body='Keep the return value two'))
        scenario = json.loads(script.read_bytes())
        scenario['execute']['s1'][0] = '<tool>'+json.dumps({'name':'write_file','args':{'path':'calc.py','content':'"""Return the value two."""\ndef value(): return 2\n'}})+'</tool>'
        revised = tmp_path / 'review.json'
        revised.write_text(json.dumps(scenario), encoding='utf8')
        args = (*common, str(revised), '--follow-up', root_id)
        updated, folder = run(*args)
        assert updated['delivery']['kind'] == 'pr_update', updated['delivery']
        pull.sha = git_text(bare, 'rev-parse', 'refs/heads/puffin/'+root_id)
        assert updated['change_summary']['pr_url'] == root['change_summary']['pr_url']
        assert pull.sha == updated['change_summary']['head_sha']
        assert git_text(bare, 'rev-parse', pull.sha+'^') == before
        assert updated['follow_up'] == dict(of=root_id, round=1, pr_number=1)
        [comment] = pull.comments
        assert comment['body'] == (folder/'comment_body.md').read_text(encoding='utf8')
        assert all(text in comment['body'] for text in (pull.sha, 'puffin:follow-up', 'python check.py', 'Document the return value'))
        assert all(b'offline-fixture' not in file.read_bytes() for file in folder.iterdir() if file.is_file())
        trace = [json.loads(line)['event'] for line in (folder/'trace.jsonl').read_bytes().splitlines()]
        assert all(event in trace for event in ('follow_up_feedback', 'branch_updated', 'pr_commented'))
        empty, _ = run(*args)
        rounds_data = json.loads((Path(os.environ['PUFFIN_HOME']) / 'follow-ups' / f'{root_id}.json').read_bytes())
        assert empty['stop_reason'] == 'no_new_feedback' and empty['follow_up']['round'] == 2, (
            f"empty={empty.get('stop_reason')!r} follow_up={empty.get('follow_up')!r} "
            f"rounds={rounds_data!r} comment_tail={comment['body'][-160:]!r} "
            f"inline={pull.inline!r} reviews={pull.reviews!r}"
        )
        assert len(pull.comments) == 1 and git_text(bare, 'rev-parse', 'puffin/'+root_id) == pull.sha

        prior_head = pull.sha
        pull.reviews.append(dict(item, created_at=now(), state='CHANGES_REQUESTED', body='Expand the module documentation'))
        scenario['execute']['s1'][0] = scenario['execute']['s1'][0].replace('Return the value two.', 'Return the integer two.')
        revised.write_text(json.dumps(scenario), encoding='utf8')
        third, _ = run(*args)
        assert third['change_summary']['base_sha'] == prior_head and third['follow_up']['round'] == 3
        pull.sha = git_text(bare, 'rev-parse', 'puffin/'+root_id)
        assert git_text(bare, 'rev-parse', pull.sha+'^') == prior_head and len(pull.comments) == 2
        pull.comments.append(dict(item, created_at=now(), body='Exercise an incompatible change'))
        failed_script = json.loads(script.with_name('failed.json').read_bytes())
        revised.write_text(json.dumps(failed_script), encoding='utf8')
        failed, _ = run(*args)
        assert failed['verification']['status'] == 'failed' and failed['delivery']['kind'] == 'local'
        assert failed['change_summary']['head_sha'] != pull.sha
        assert git_text(bare, 'rev-parse', 'puffin/'+root_id) == pull.sha and len(pull.comments) == 3
