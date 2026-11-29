"""Publication policy, create-only push, and draft PR delivery."""
import os

from ..workspace import now
from .credentials import SESSION_REQUIRED, github_session
from .git import GitError, git, git_text
from .github import PublishError, create_pull_request
from .remote import repository
from .worktree import validate_run_id


def push_branch(info, head):
    ref = 'refs/heads/puffin/' + validate_run_id(info.run_id)
    expected_url = info.remote
    identity = repository(expected_url)
    transport = os.environ.get(f'PUFFIN_{identity.provider.upper()}_GIT_BASE')
    if transport:
        expected_url = transport.rstrip('/') + '/' + identity.path
    if git_text(info.source, 'remote', 'get-url', '--push', '--all', 'origin').splitlines() != [expected_url]:
        raise GitError('推送地址与已注册仓库不一致')
    # Git supplies the advertised old OID on stdin. An up-to-date ref produces no row.
    # Only the exact committed tip and a single new remote ref may pass this hook.
    guard = f'''#!/bin/sh
reject() {{ echo 'Remote branch exists or push differs from approved commit' >&2; exit 1; }}
read -r src tip dst old || reject
[ "$src" = "{ref}" ] && [ "$dst" = "{ref}" ] && [ "$tip" = "{head}" ] || reject
case "$old" in ''|*[!0]*) reject ;; esac
if read -r extra; then reject; fi
exit 0
'''
    git(info.source, 'push', 'origin', f'{ref}:{ref}', pre_push=guard,
        config=('push.followTags=false', 'remote.origin.mirror=false', 'push.recurseSubmodules=no'))


def decision(agent, state, info, summary, title):
    if state.status != 'completed':
        return 'skipped', f'运行未完成：{state.stop_reason}'
    if summary.get('commit_error') or not summary.get('head_sha'):
        return 'skipped', summary.get('commit_error') or '这次运行没有产生改动，没有提交。'
    if getattr(state, 'phase_data', None) is not None:
        from ..phases.sync import local_reason
        reason = local_reason(state.phase_data)
        if reason:
            return 'skipped', reason
    if agent.approval_policy == 'never':
        return 'skipped', '审批策略 never 禁止发布。'
    if agent.approval_policy == 'auto' and not info.publish:
        return 'skipped', '自动发布需要 --publish。'
    identity = repository(info.remote)
    if identity.provider == 'github' and os.environ.get('PUFFIN_GITHUB_READ_ONLY') == '1':
        return 'skipped', 'GitHub 仓库只读，改动保留在本地。'
    if identity.provider == 'github' and not github_session():
        return 'skipped', SESSION_REQUIRED
    if identity.provider == 'gitlab' and not os.environ.get('PUFFIN_GITLAB_TOKEN'):
        return 'skipped', '没有设置 PUFFIN_GITLAB_TOKEN'
    if agent.approval_policy == 'ask':
        repo = repository(info.remote).path
        stat = summary['diff_stat']
        detail = f"{info.branch} → {info.base}\n{title}\n{stat['files']} 个文件，+{stat['additions']} / -{stat['deletions']}"
        if not agent.request_approval(state, 'publish', 'publish', {'branch': info.branch, 'base': info.base},
                                      f'发布到 {repo}', detail):
            return 'rejected', '发布审批被拒绝。'
    return 'approved', '已批准发布。'


def publish(agent, state, info, body):
    summary = agent.change_summary
    title = agent.redact_text(state.user_request).splitlines()[0][:72]
    outcome, reason = decision(agent, state, info, summary, title)
    agent.emit_trace(state, 'publish_decision', dict(decision=outcome, reason=reason))
    if outcome != 'approved':
        return dict(kind='local', reason=reason)
    stage = 'push'
    try:
        if getattr(state, 'phase_data', None) is not None:
            from ..phases.config_guard import config_hash
            if config_hash(agent.root) != agent.phase_config_hash:
                return dict(kind='local', reason='项目配置在发布前改变，最终版本未复测。')
        push_branch(info, summary['head_sha'])
        summary['pushed_at'] = now()
        agent.emit_trace(state, 'branch_pushed', dict(remote=info.remote, branch=info.branch, pushed_at=summary['pushed_at']))
        stage = 'api'
        identity = repository(info.remote)
        if identity.provider == 'gitlab':
            from .gitlab import create_merge_request
            url, number = create_merge_request(identity, title, info.branch, info.base, body)
        else:
            url, number = create_pull_request(identity.path, title, info.branch, info.base, body)
        summary.update(pr_url=url, pr_number=number)
        agent.emit_trace(state, 'pr_created', dict(pr_url=url, pr_number=number, provider=identity.provider))
        return dict(kind='pr')
    except (GitError, PublishError, OSError) as exc:
        message = agent.redact_text(str(exc))
        agent.emit_trace(state, 'publish_failed', dict(stage=stage, error=message))
        return dict(kind='local', reason=f'发布失败：{stage} {message}')


def _ps_path(path):
    # Double-quoted PowerShell arguments must keep interpolation characters literal.
    return '"' + str(path).replace('`', '``').replace('$', '`$').replace('"', '`"') + '"'


def deliver_remote(agent, state, info):
    summary = agent.change_summary
    summary['remote'] = info.remote
    summary['provider'] = repository(info.remote).provider
    body_path = agent.run_store.run_dir(state) / 'pr_body.md'
    lines = [state.user_request, '', f'Run: {state.run_id}', f'状态：{state.status}', '', '## 文件改动', '']
    for item in summary['changed_files']:
        lines.append(f"- {item['path']} (+{item['additions']} / -{item['deletions']})")
    stat = summary['diff_stat']
    lines.extend(['', f"共 {stat['files']} 个文件，+{stat['additions']} / -{stat['deletions']}。", ''])
    if getattr(state, 'phase_data', None) is not None:
        from ..phases.report import pr_sections
        lines.extend(pr_sections(state.phase_data))
    else:
        lines.append('单阶段模式没有运行测试验证。')
    lines.append('')
    if getattr(agent, 'issue_number', None):
        lines.extend([f'Refs #{agent.issue_number}', ''])
    body = agent.redact_text('\n'.join(lines))
    body_path.write_bytes(body.encode('utf-8'))
    result = publish(agent, state, info, body)
    if result['kind'] == 'local':
        repo = repository(info.remote).path
        result['manualCommands'] = [f'git -C {_ps_path(info.path)} push origin {info.branch}',
                                   f'gh pr create --repo {repo} --draft --base {info.base} --head {info.branch} '
                                   f'--body-file {_ps_path(body_path)}',
                                   f'{info.remote}/compare/{info.base}...{info.branch}?expand=1']
    if result['kind'] == 'local' and summary['provider'] == 'gitlab':
        result['manualCommands'] = [result['manualCommands'][0], f'glab mr create --repo {info.remote} --draft --source-branch {info.branch} --target-branch {info.base}']
    return result
