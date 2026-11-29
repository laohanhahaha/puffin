"""Select trusted reviewers and quote their untrusted text for a follow-up run."""
import os
import re
from dataclasses import dataclass
from datetime import datetime

from puffin.security import redact_text

from .github import list_issue_comments, list_review_comments, list_reviews


@dataclass(frozen=True)
class Feedback:
    text: str
    count: int
    authors: tuple
    truncated: bool


def _instant(value):
    parsed = datetime.fromisoformat(value.removesuffix('Z') + ('+00:00' if value.endswith('Z') else ''))
    if parsed.tzinfo is None:
        raise ValueError('评审时间缺少时区')
    return parsed


def read_feedback(repo, number, *, owner, pushed_at):
    cutoff = _instant(pushed_at)
    allowed = {name.strip().casefold() for name in os.environ.get('PUFFIN_REVIEWERS', owner).split(',') if name.strip()}
    blocks, authors = [], set()
    count = used = 0
    truncated = False
    marker = '\n> [已截断]'
    for kind, fetch in [('行内意见', list_review_comments), ('评审', list_reviews), ('评论', list_issue_comments)]:
        for item in fetch(repo, number):
            user = item.get('user')
            login = user.get('login') if isinstance(user, dict) else None
            body = item.get('body')
            if not isinstance(login, str) or login.casefold() not in allowed or not isinstance(body, str) or not body.strip():
                continue
            if re.search(r'<!--\s*puffin:follow-up\s+root=\S+\s+run=\S+\s*-->', body):
                continue
            if kind == '评审' and item.get('state') not in ('CHANGES_REQUESTED', 'COMMENTED'):
                continue
            created = item.get('created_at') or (item.get('submitted_at') if kind == '评审' else None)
            if not isinstance(created, str):
                continue
            try:
                if _instant(created) <= cutoff:
                    continue
            except ValueError:
                continue
            count += 1
            authors.add(login)
            header = f'{kind} · {login}'
            if kind == '行内意见':
                header += f" · {item.get('path', '')}:{item.get('line') or item.get('original_line') or '?'}"
                hunk = item.get('diff_hunk')
                if hunk:
                    body += f'\n{hunk}'
            remaining = 20000 - used - (2 if blocks else 0)
            text = '\n'.join('> ' + line for line in redact_text(header + '\n' + body).splitlines())
            limit = min(remaining, 4000)
            if len(text) > limit:
                truncated = True
                if limit <= len(marker):
                    # A full preceding block may leave no room for a global notice.
                    if blocks and not blocks[-1].endswith(marker):
                        blocks[-1] = blocks[-1][:-len(marker)] + marker
                    continue
                text = text[:limit - len(marker)] + marker
            blocks.append(text)
            used += len(text) + (2 if len(blocks) > 1 else 0)
    return Feedback('\n\n'.join(blocks), count, tuple(sorted(authors)), truncated)
