"""Issue and comment feeds for the loopback trigger fixture."""
import json
from datetime import datetime, timezone
from hashlib import sha256
from urllib.parse import parse_qs


def feed(handler, state, repo, kind, number, collection, query, base):
    issue = state.issues.get((repo, number))
    if kind != 'issues' or handler.command != 'GET':
        return False
    if collection == 'events' and number:
        rows = state.events.get((repo, number), [])
    elif collection == 'comments' and number is None:
        rows = []
        for (name, n), items in state.comments.items():
            if name == repo:
                rows.extend(dict(row, issue_url=f'{base}/repos/{repo}/issues/{n}') for row in items)
        for (name, n), pull in state.pulls.items():
            if name == repo:
                rows.extend(dict(row, issue_url=f'{base}/repos/{repo}/issues/{n}') for row in pull.comments)
        rows.sort(key=lambda row:row['created_at'])
    elif number is None and collection is None:
        labels = parse_qs(query).get('labels', [])
        rows = [row for (name, _), row in state.issues.items() if name == repo and row.get('state') == 'open'
                and all(label in [item['name'] for item in row.get('labels', [])] for label in labels)]
        rows.sort(key=lambda row:row.get('updated_at',''), reverse=True)
    elif number and collection is None:
        pull = state.pulls.get((repo, number))
        if issue is None and pull:
            issue = dict(number=number, state=pull.state, title=pull.payload['title'], body='', pull_request={'url':f'{base}/repos/{repo}/pulls/{number}'})
        handler.reply(200 if issue else 404, issue or {})
        return True
    elif issue and collection == 'comments':
        rows = state.comments.get((repo, number), [])
    else:
        return False
    since = parse_qs(query).get('since', [''])[0]
    if since:
        def stamp(value):
            return datetime.fromisoformat(value.replace('Z','+00:00')).astimezone(timezone.utc)
        rows = [row for row in rows if stamp(row.get('updated_at') or row['created_at']) >= stamp(since)]
    etag = '"' + sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest() + '"'
    cached = handler.headers.get('If-None-Match') == etag
    handler.reply(304 if cached else 200, [] if cached else rows, headers={'ETag':etag})
    return True
