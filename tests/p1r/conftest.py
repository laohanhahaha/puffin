import pytest


@pytest.fixture(autouse=True)
def isolate(tmp_path, monkeypatch):
    config = tmp_path / 'global.gitconfig'
    config.touch()
    monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(config))
    monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
    monkeypatch.setenv('PUFFIN_HOME', str(tmp_path / 'Puffin home'))
    for name in ('PUFFIN_GITHUB_OAUTH_TOKEN', 'PUFFIN_GIT_ASKPASS_TOKEN', 'PUFFIN_GITHUB_GIT_BASE', 'PUFFIN_GITHUB_API'):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def remote_repo(tmp_path, monkeypatch):
    from puffin.vcs.git import git, git_text

    remotes = tmp_path / 'offline remotes'
    bare = remotes / 'demo-org' / 'sample'
    bare.parent.mkdir(parents=True)
    git(tmp_path, 'init', '--bare', '-b', 'trunk', str(bare))
    git(bare, 'config', 'uploadpack.allowFilter', 'true')
    seed = tmp_path / 'seed'
    git(tmp_path, 'init', '-b', 'trunk', str(seed))
    (seed / 'README.md').write_bytes(b'initial\n')
    git(seed, 'add', '.')
    git(seed, 'commit', '-m', 'base', config=('user.name=fixture', 'user.email=fixture@example.invalid'))
    git(seed, 'push', bare.as_uri(), 'trunk')
    monkeypatch.setenv('PUFFIN_GITHUB_GIT_BASE', remotes.as_uri())
    monkeypatch.setenv('PUFFIN_GITHUB_OAUTH_TOKEN', 'ghu_clone_fixture')
    return 'https://github.com/demo-org/sample', bare, git_text(seed, 'rev-parse', 'HEAD')
