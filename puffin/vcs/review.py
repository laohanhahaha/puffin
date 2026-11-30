"""Run a single PR review round through the existing four-phase agent."""
from ..phases.config_guard import config_hash
from ..phases.report import pr_sections
from ..security import redact_text
from ..task_state import TaskState
from ..workspace import now
from .follow_up_push import push_follow_up
from .git import GitError
from .github import PublishError, create_issue_comment
from .publish import decision
from .remote import prepare_remote
from .rounds import load_root, preflight, review_round


def deliver_review(agent, state, info):
    root, current, feedback = agent.review_context
    summary = agent.change_summary
    summary.update(remote=info.remote, pr_number=root.number, pr_url=root.pr_url)
    title = f'推送到已有分支 {root.branch}、PR #{root.number}'
    result, reason = decision(agent, state, info, summary, title)
    agent.emit_trace(state, 'publish_decision', dict(decision=result, reason=reason))
    if result != 'approved':
        return dict(kind='local', reason=reason, manualCommands=[])
    if config_hash(agent.root) != agent.phase_config_hash:
        return dict(kind='local', reason='项目配置在发布前改变，最终版本未复测。', manualCommands=[])
    head = summary['head_sha']
    data = state.phase_data
    unresolved = [s for s in (data.get('plan') or {}).get('subtasks', []) if s.get('status') != 'done']
    lines = ['## 评审回合', '', f'提交 `{head}`', '', '### 收到的意见', '', feedback.text,
             '', *pr_sections(data), '', '### 未完成的子任务', '']
    lines.extend([f"- {s['title']}（{s['status']}）" for s in unresolved] or ['本轮计划中的子任务均已完成。'])
    marker = f'<!-- puffin:follow-up root={root.run_id} run={info.run_id} -->'
    body = agent.redact_text('\n'.join(lines)) + '\n\n' + marker + '\n'
    path = agent.run_store.run_dir(state) / 'comment_body.md'
    path.write_bytes(body.encode('utf8'))
    stage = 'push'
    try:
        old = current.record['expectedHead']
        push_follow_up(info, head, old, root.branch)
        pushed = now()
        current.update(head=head, pushedAt=pushed)
        summary['pushed_at'] = pushed
        agent.emit_trace(state, 'branch_updated', dict(branch=root.branch, old_head=old, new_head=head))
        stage = 'comment'
        url = create_issue_comment(root.repo, root.number, body)
        current.update(commentUrl=url)
        agent.emit_trace(state, 'pr_commented', dict(comment_url=url))
        return dict(kind='pr_update', comment_url=url)
    except (OSError, GitError, PublishError) as exc:
        reason = agent.redact_text(str(exc))
        agent.emit_trace(state, 'publish_failed', dict(stage=stage, error=reason))
        if stage == 'comment':
            reason = f'分支已推送。请将 {path.name} 的内容粘贴至 PR #{root.number}。{reason}'
        return dict(kind='local', reason=reason, manualCommands=[])


def run_review(args, note):
    from ..cli import Puffin, _json_approval, _json_event, build_agent
    root = load_root(args.follow_up)
    run_id = Puffin.new_run_id()
    args.phases = True
    with review_round(root, run_id) as current:
        stop, feedback = preflight(root, current.record)
        if stop:
            return _finish_local(args, root, current, stop, feedback)
        work = prepare_remote('https://github.com/' + root.repo, run_id, root.branch, args.publish)
        if work.base_sha != current.record['expectedHead']:
            return _finish_local(args, root, current, 'pr_head_moved', feedback)
        agent = build_agent(args, worktree=work, approval_handler=_json_approval if args.json else None)
        agent.review_context = (root, current, feedback)
        agent.phase_limits = (args.max_run_steps or 120, args.max_run_tokens or 400000)
        store = agent.run_store
        if args.json:
            _json_event('run_started', run_id=run_id, workspace=str(work.path), run_dir=str(store.run_dir(run_id)),
                        trace_path=str(store.trace_path(run_id)), worktree=dict(path=str(work.path), branch=work.branch, base_sha=work.base_sha))
        task = '逐条处理下面的评审意见。引用块包含评审原文。\n\n' + feedback.text
        if note:
            task += '\n\n补充说明：\n' + note
        agent.ask(agent.redact_text(task), run_id=run_id)
        report = store.load_report(run_id)
        current.update(status='delivered' if (report.get('delivery') or {}).get('kind') == 'pr_update' else report['status'])
        _finish_output(args, store, report)
        return 0


def _finish_local(args, root, current, reason, feedback):
    from ..cli import _json_event
    from ..run_store import RunStore
    from .credentials import puffin_home
    run_id = current.record['runId']
    store = RunStore(puffin_home() / 'follow-up-runs')
    state = TaskState.create(run_id, '处理 PR 评审意见', run_id)
    state.status = 'completed' if reason == 'no_new_feedback' else 'stopped'
    state.final_answer = state.stop_reason = reason
    store.start_run(state)
    if args.json:
        _json_event('run_started', run_id=run_id, workspace=None, worktree=None,
                    run_dir=str(store.run_dir(run_id)), trace_path=str(store.trace_path(run_id)))
    metadata = dict(of=root.run_id, round=current.record['round'], pr_number=root.number)
    for event, fields in [('run_started', {}), ('follow_up_feedback', dict(count=feedback.count if feedback else 0,
                          authors=list(feedback.authors) if feedback else [], truncated=feedback.truncated if feedback else False)),
                          ('run_finished', dict(status=state.status, stop_reason=reason))]:
        store.append_trace(state, dict(event=event, run_id=run_id, created_at=now(), **fields))
    report = dict(run_id=run_id, follow_up=metadata, status=state.status, stop_reason=reason,
                  delivery=dict(kind='local', reason=reason, manualCommands=[]), change_summary=None, final_answer=reason)
    store.write_report(state, report)
    current.update(status=state.status, stopReason=reason)
    _finish_output(args, store, report)
    return 0


def _finish_output(args, store, report):
    from ..cli import _json_event
    if args.json:
        _json_event('run_finished', run_id=report['run_id'], report_path=str(store.report_path(report['run_id'])),
                    **{k: report[k] for k in ('status', 'stop_reason', 'final_answer', 'change_summary')})
    else:
        print(redact_text(report['final_answer']))
        print(store.report_path(report['run_id']))
