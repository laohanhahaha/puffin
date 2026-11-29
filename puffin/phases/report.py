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
    sync = data.get('sync_check')
    if sync:
        lines.extend(['', '## 同步检查', ''])
        for key in ('tests', 'docs'):
            lines.append(f"- {key}：{sync[key]}。{sync.get(key+'Reason', '')}")
    return lines
