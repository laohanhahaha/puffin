"""Render the plan and verification evidence produced by a four-phase run."""


def pr_sections(data):
    plan = data.get('plan') or {}
    lines = ['## 计划', '', plan.get('goal', '尚未生成计划')]
    lines += [f"- [{s['status']}] {s['title']}" for s in plan.get('subtasks', [])]
    v = data.get('verification') or {}
    if v:
        lines.extend(['', '## 验证', '', f"命令：`{v['test_command']}`", f"基线：{v['testsBefore']} 项，退出码 {v['baseline']['exitCode']}。"])
        for r in v['rounds']:
            lines.append(f"- 第 {r['n']} 轮（{r['purpose']}）：退出码 {r['exitCode']}，{r['passed']} 通过，{r['failed']} 失败。")
        fixes = sum(r['purpose'] == 'fix' for r in v['rounds'])
        lines.append(f"修复 {fixes} 轮。最终验证：{v['status']}。{v.get('reason', '')}")
        if v['suspicious']:
            lines.extend(['', '> [!WARNING]', '> suspicious：' + v['suspiciousReason'].replace('\n', '\n> ')])
        lock = v.get('test_lock')
        if lock and lock.get('verdict') not in (None, 'off', 'skipped'):
            b_lock = lock.get('baselineLock') or {}
            rg = lock.get('redGreen') or {}
            lines.extend([
                '',
                '## 零信任测试锁与红绿证明',
                '',
                f"- 策略模式：`{lock.get('mode', 'audit')}`（结论：`{lock.get('verdict')}`）",
                f"- 基线测试锁：`{b_lock.get('status', 'skipped')}` — {b_lock.get('detail', '')}",
                f"- 红→绿证明：`{rg.get('status', 'skipped')}` — {rg.get('detail', '')}",
            ])
            if rg.get('status') == 'tautological' and not v.get('suspicious'):
                lines.extend(['', '> [!WARNING]', '> test_lock：' + rg.get('detail', '新增测试未形成红→绿证明。')])
        blind = v.get('blind_review')
        if blind and blind.get('status') == 'completed':
            lines.extend([
                '',
                '## 异构红军盲审',
                '',
                f"- 裁判模型：`{blind.get('model', 'default')}`（结论：`{blind.get('verdict')}`，健康分 `{blind.get('score', '-')}/100`）",
                f"- 综述：{blind.get('summary', '')}",
            ])
            for item in (blind.get('findings') or [])[:5]:
                loc = f" (`{item['file']}`)" if item.get('file') else ''
                lines.append(f"  - [{item.get('severity', 'info')}] **{item.get('title', '')}**{loc}：{item.get('detail', '')}")
            if blind.get('verdict') == 'reject':
                lines.extend(['', '> [!WARNING]', '> blind_review：' + blind.get('summary', '红军盲审建议驳回。')])
    sync = data.get('sync_check')
    if sync:
        lines.extend(['', '## 同步检查', ''])
        for key in ('tests', 'docs'):
            lines.append(f"- {key}：{sync[key]}。{sync.get(key+'Reason', '')}")
    return lines
