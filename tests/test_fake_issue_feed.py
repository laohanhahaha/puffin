import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from demo.fake_github import FakeGitHubState, fake_github


def test_issue_feed_and_conditional_poll():
    repo = 'demo-org/sample'
    state = FakeGitHubState()
    stamp = '2026-01-02T03:04:05Z'
    state.issues[repo, 7] = dict(number=7,title='sample',state='open',updated_at=stamp,labels=[{'name':'puffin'}])
    state.events[repo, 7] = [dict(id=1,event='labeled',actor={'login':'admin'},label={'name':'puffin'})]
    state.comments[repo, 7] = [dict(id=1,created_at=stamp,body='/puffin fix',author_association='MEMBER')]
    with fake_github(state) as (base, _):
        def get(path, **headers):
            req = Request(base+'/repos/'+repo+path,headers={'Authorization':'Bearer offline-fixture',**headers})
            with urlopen(req,timeout=5) as r:
                return json.load(r), r.headers
        rows, headers = get('/issues?labels=puffin&since=2026-01-01T00:00:00Z')
        assert [r['number'] for r in rows] == [7]
        with pytest.raises(HTTPError) as cached:
            get('/issues?labels=puffin', **{'If-None-Match':headers['ETag']})
        assert cached.value.code == 304
        assert get('/issues/7/events')[0][0]['actor']['login'] == 'admin'
        assert get('/issues/comments')[0][0]['issue_url'].endswith('/issues/7')
        assert not get('/issues?labels=none')[0]
        state.throttle[len(state.requests)+1]=5
        with pytest.raises(HTTPError) as limited:
            get('/issues/comments')
        assert limited.value.code == 429 and limited.value.headers['Retry-After']=='5'
