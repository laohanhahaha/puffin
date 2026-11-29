import json
import os
import subprocess
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from demo import run
from demo.fake_github import fake_github


def test_missing_node(monkeypatch):
    monkeypatch.setattr(run.shutil, 'which', lambda tool: None if tool == 'node' else tool)
    with pytest.raises(ValueError, match='node'):
        run.prerequisites()


def test_git_discovery_boundary(tmp_path):
    subprocess.run(['git', 'init', '-q', str(tmp_path)], check=True)
    child = tmp_path / 'nested'
    child.mkdir()
    with pytest.raises(ValueError, match='Git'):
        run.check_boundary(child, os.environ.copy())


def test_stop_process_tree(monkeypatch):
    child = Mock(pid=123)
    child.poll.return_value = None
    kill = Mock()
    if os.name == 'nt':
        monkeypatch.setattr(run.subprocess, 'run', kill)
    else:
        monkeypatch.setattr(run.os, 'killpg', kill)
    run.stop(child)
    kill.assert_called_once()
    child.wait.assert_called_once()


def test_fake_github_records_only_authorized_drafts():
    with fake_github() as (url, received):
        endpoint = url + '/repos/demo-owner/fixed/pulls'
        def submit(token, draft):
            req = Request(endpoint, data=json.dumps({'draft': draft, 'body':'demo body'}).encode(),
                          headers={'Authorization': 'Bearer ' + token})
            with urlopen(req) as response:
                return response.status, json.load(response)
        for token, draft, status in [('wrong', True, 401), ('offline-fixture', False, 422)]:
            with pytest.raises(HTTPError) as err:
                submit(token, draft)
            assert err.value.code == status
        assert submit('offline-fixture', True) == (201, {'number': 1, 'html_url': url + '/pull/1'})
        with urlopen(url + '/pull/1') as response:
            assert json.load(response) == received[0]
        assert received == [{'draft': True, 'body':'demo body'}]
