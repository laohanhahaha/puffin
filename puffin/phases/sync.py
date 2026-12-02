"""Classify the final diff and request at most the configured number of sync rounds."""
import json

from ..vcs.git import file_roles
from .changes import working_changes
from .config_guard import check_config
from .verification import record_round, repair


def classify(changes, docs, reasons, rounds):
    tests = {path: kind for path, kind in changes.items() if file_roles(path)[0]}
    source_changed = any(not any(file_roles(path)) for path in changes)
    planned_docs = {path: changes[path] for path in docs if path in changes}
    result = {'rounds': rounds}
    for field, matches, needed, default in (
        ('tests', tests, source_changed, '没有改动非测试源文件'),
        ('docs', planned_docs, bool(docs), '计划判断不涉及公开接口'),
    ):
        reason = reasons.get(field + '_reason', '') if needed else default
        if not needed:
            result[field] = 'unchanged_with_reason'
        elif 'A' in matches.values():
            result[field] = 'added'
        elif matches:
            result[field] = 'updated'
        elif reason:
            result[field] = 'unchanged_with_reason'
        else:
            result[field] = 'missing'
        if result[field] == 'unchanged_with_reason':
            result[field + 'Reason'] = reason
    return result


def read_reasons(answer):
    try:
        obj = json.loads(answer)
    except ValueError:
        return {}
    if not isinstance(obj, dict):
        return {}
    return {key: value.strip() for key, value in obj.items() if key in ('tests_reason', 'docs_reason')
            and isinstance(value, str) and value.strip()}


def synchronize(run):
    v = run.data['verification']
    progress = run.progress.setdefault('sync', {'rounds': 0, 'reasons': {}})
    docs = run.state.plan['docs_to_update']
    def assess():
        return classify(working_changes(run.agent.worktree), docs, progress['reasons'], progress['rounds'])

    result = assess()
    while (v['status'] == 'passed' and ('before' in progress or 'missing' in (result['tests'], result['docs']))
           and progress['rounds'] < run.settings.get('max_sync_rounds', 1)):
        check_config(run)
        if 'before' not in progress:
            progress['before'] = run.agent.capture_workspace_snapshot()
            progress['fields'] = [field for field in ('tests','docs') if result[field] == 'missing']
        fields = progress['fields']
        prompt = (f"补齐缺失项 {', '.join(fields)}。计划文档：{docs}。不需更改时，"
                  '在 <final> 内用 JSON 的 tests_reason 或 docs_reason 说明理由。')
        answer = run.segment('sync', prompt, key=progress['rounds'] + 1)
        check_config(run)
        progress['reasons'].update(read_reasons(run.agent.redact_text(answer)))
        progress['rounds'] += 1
        progress.pop('fields')
        changed = progress.pop('before') != run.agent.capture_workspace_snapshot()
        if changed:
            if v['rounds'][-1]['n'] >= v['maxFixRounds']:
                v.update(status='failed', reason='同步后文件已变更，修复轮次已用完，最终版本未复测。')
            else:
                record_round(run, purpose='sync')
                repair(run)
        result = assess()
        run.checkpoint('sync_round')
    run.data['sync_check'] = result
    run.emit('sync_check', **result)


def local_reason(data):
    verification = data.get('verification', {})
    if verification.get('status') != 'passed':
        return verification.get('reason', '验证未通过。')
    lock = verification.get('test_lock') or {}
    if lock.get('blocked'):
        return lock.get('reason', '测试锁严格拦截了远程发布。')
    blind = verification.get('blind_review') or {}
    if blind.get('blocked'):
        return blind.get('reason', '异构红军盲审拦截了远程发布。')
    check = data.get('sync_check', {})
    missing = [key for key in ('tests', 'docs') if check.get(key, 'missing') == 'missing']
    if missing:
        return '同步检查缺失：' + '、'.join(missing) + '。'
    return ''
