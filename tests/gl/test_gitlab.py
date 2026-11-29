import json
import os
from pathlib import Path

import pytest

from demo.fake_gitlab import fake_gitlab
from demo.run import seed_projects
from puffin.cli import main
from puffin.vcs.credentials import git_environment, remote_git
from puffin.vcs.git import git
from puffin.vcs.github import PublishError
from puffin.vcs.gitlab import create_merge_request, origin
from puffin.vcs.remote import repository


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(tmp_path / 'gitconfig'))
    monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
    for key in ('PUFFIN_GITLAB_URL','PUFFIN_GITLAB_TOKEN','PUFFIN_GITLAB_GIT_BASE','PUFFIN_GITHUB_OAUTH_TOKEN','PUFFIN_GITHUB_GIT_BASE'):
        monkeypatch.delenv(key, raising=False)


@pytest.mark.parametrize('path', ['g/p','g/sub/p','g/a/b/c/d/p'])
def test_identity(path,tmp_path):
    repo=repository(f'https://gitlab.com/{path}.git')
    assert (repo.host,repo.provider,repo.path)==('gitlab.com','gitlab',path)
    assert repo.cache_dir==tmp_path/'home/repos/gitlab.com'/(path+'.git')
    assert repo.canonical_url=='https://gitlab.com/'+path


@pytest.mark.parametrize('url', ['https://gitlab.com/a/b/c/d/e/f/g','https://gitlab.com/a//p',
    'https://gitlab.com/a/../p','https://gitlab.com/group/p.atom','https://gitlab.com/a.git/p','https://other.invalid/a/p'])
def test_reject_url(url):
    with pytest.raises(ValueError): repository(url)


@pytest.mark.parametrize('value', ['http://gitlab.com','https://someone:secret@example.invalid','https://host/path','http://127.0.0.1:65536'])
def test_invalid_origin(monkeypatch,value):
    monkeypatch.setenv('PUFFIN_GITLAB_URL',value)
    with pytest.raises(ValueError): origin()


def test_isolate_credentials(monkeypatch):
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN','github-fixture-only')
    repo=repository('https://gitlab.com/g/p')
    with pytest.raises(PublishError,match='PUFFIN_GITLAB_TOKEN'):create_merge_request(repo,'t','b','m','d')
    monkeypatch.setenv('PUFFIN_GITLAB_TOKEN','gitlab-fixture-only')
    assert 'PUFFIN_GITLAB_TOKEN' not in git_environment()
    for url,username,token in [(repo.canonical_url,b'oauth2', 'gitlab-fixture-only'),('https://github.com/g/p',b'x-access-token','github-fixture-only')]:
        with remote_git(url):env=git_environment()
        assert env['PUFFIN_GIT_ASKPASS_TOKEN']==token
        assert username in Path(env['GIT_ASKPASS']).read_bytes() and 'PUFFIN_GITLAB_TOKEN' not in env and 'PUFFIN_GITHUB_OAUTH_TOKEN' not in env
    monkeypatch.setenv('PUFFIN_GITLAB_GIT_BASE','https://other.invalid')
    with remote_git(repo.canonical_url),pytest.raises(ValueError,match='file://'):git_environment()


@pytest.mark.parametrize('status',[302,401,503])
def test_api_errors(status,monkeypatch):
    with fake_gitlab('a/b/p',status=status) as (url,requests):
        monkeypatch.setenv('PUFFIN_GITLAB_URL',url);monkeypatch.setenv('PUFFIN_GITLAB_TOKEN','offline-gitlab-fixture')
        with pytest.raises(PublishError,match=str(status)) as err:create_merge_request(repository('https://127.0.0.1/a/b/p'),'t','b','main','d')
        assert len(requests)==1 and 'offline-gitlab-fixture' not in str(err.value)


def test_local_cli_mr(tmp_path,monkeypatch,capsys):
    project='group/sub/project'; seed_projects(tmp_path,os.environ.copy(),'scripted'); remotes=tmp_path/'remotes';bare=remotes/project;bare.parent.mkdir(parents=True)
    git(tmp_path,'clone','--bare',str(tmp_path/'seed'),str(bare));git(bare,'config','uploadpack.allowFilter','true')
    monkeypatch.setenv('PUFFIN_GITLAB_GIT_BASE',remotes.as_uri());monkeypatch.setenv('PUFFIN_GITLAB_TOKEN','offline-gitlab-fixture')
    with fake_gitlab(project) as (url,requests):
        monkeypatch.setenv('PUFFIN_GITLAB_URL',url)
        code=main(['--json','--provider','scripted','--script',str(Path(__file__).resolve().parents[2]/'demo/scenarios/fixed.json'),'--repo','https://127.0.0.1/'+project,'--phases','--approval','auto','--publish','--','repair'])
        lines=capsys.readouterr().out.splitlines();assert code==0,lines[-1];p=Path(json.loads(lines[-1])['report_path']);r=json.loads(p.read_bytes());summary=r['change_summary']
        assert r['delivery']['kind']=='pr',r['delivery'];assert summary['provider']=='gitlab' and summary['pr_number']==7
        [request]=requests;assert request['authorized'] and request['path']=='/api/v4/projects/group%2Fsub%2Fproject/merge_requests'
        assert request['remove_source_branch'] is False and request['source_branch']==summary['branch'] and request['target_branch']=='main'
        for f in (p,p.with_name('trace.jsonl'),p.with_name('pr_body.md')):assert b'offline-gitlab-fixture' not in f.read_bytes()


def test_timeout_omits_transport_details(monkeypatch):
    class Timeout:
        def open(self, request, timeout):
            assert timeout == 30
            raise TimeoutError('sensitive transport detail')
    monkeypatch.setenv('PUFFIN_GITLAB_TOKEN', 'offline-gitlab-fixture')
    monkeypatch.setattr('puffin.vcs.gitlab.build_opener', lambda *_: Timeout())
    with pytest.raises(PublishError) as exc:
        create_merge_request(repository('https://gitlab.com/group/proj'),'title','branch','main','body')
    assert 'sensitive transport detail' not in str(exc.value)
