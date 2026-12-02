"""Experimental Cross-Model Blind Referee: zero-context adversarial diff review."""
from __future__ import annotations

import json
import re
import time
from contextlib import nullcontext

from ..tools import decode_output
from ..vcs.credentials import remote_git
from ..vcs.git import git
from .config_guard import check_config

MODES = ('audit', 'strict', 'off')
VERDICTS = ('approve', 'caution', 'reject')
SEVERITIES = ('high', 'medium', 'info')
MAX_DIFF_CHARS = 24_000


def resolve_blind_mode(run) -> str:
    explicit = getattr(run.agent, 'blind_review_mode', None)
    configured = run.settings.get('blind_review')
    mode = explicit or configured or 'off'
    if mode not in MODES:
        raise ValueError(f"blind_review 必须是 {', '.join(MODES)} 之一")
    return mode


def _collect_clean_diff(info, redact) -> str:
    common = (
        '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color',
        '--src-prefix=a/', '--dst-prefix=b/', '-U3',
    )
    excludes = (':(exclude).puffin/runs', ':(exclude).puffin/sessions', ':(exclude).puffin/memory')
    with remote_git(info.remote) if info.remote else nullcontext():
        raw = git(info.path, 'diff', *common, info.base_sha, '--', '.', *excludes).stdout
    text = redact(decode_output(raw)).strip()
    if len(text) > MAX_DIFF_CHARS:
        return text[:MAX_DIFF_CHARS] + '\n... [diff truncated for blind review]'
    return text


def _extract_json(raw: str) -> dict:
    cleaned = raw.strip()
    if cleaned.startswith('<final>') and cleaned.endswith('</final>'):
        cleaned = cleaned[7:-8].strip()
    fence = re.search(r'```(?:json)?\s*(\{.*?\})\s*```', cleaned, flags=re.DOTALL | re.IGNORECASE)
    candidate = fence.group(1) if fence else cleaned
    if not candidate.startswith('{'):
        start = candidate.find('{')
        end = candidate.rfind('}')
        if start >= 0 and end > start:
            candidate = candidate[start:end + 1]
    data = json.loads(candidate)
    if not isinstance(data, dict):
        raise ValueError('盲审输出必须是 JSON 对象')
    return data


def _normalize_review(data: dict, redact) -> dict:
    verdict = str(data.get('verdict', 'caution')).strip().lower()
    if verdict not in VERDICTS:
        verdict = 'caution'
    raw_score = data.get('score', 80 if verdict == 'approve' else 65 if verdict == 'caution' else 35)
    try:
        score = max(0, min(100, int(raw_score)))
    except (TypeError, ValueError):
        score = 70
    summary = redact(str(data.get('summary', '')).strip())[:500] or '已完成独立盲审。'
    raw_findings = data.get('findings')
    findings: list[dict] = []
    if isinstance(raw_findings, list):
        for item in raw_findings[:10]:
            if not isinstance(item, dict):
                continue
            sev = str(item.get('severity', 'medium')).strip().lower()
            if sev not in SEVERITIES:
                sev = 'medium'
            title = redact(str(item.get('title', '')).strip())[:120]
            detail = redact(str(item.get('detail', '')).strip())[:400]
            if not title and not detail:
                continue
            entry: dict = {
                'severity': sev,
                'title': title or '潜在逻辑或边界问题',
                'detail': detail or title,
                'suggestion': redact(str(item.get('suggestion', '建议人工复核此变更片段。')).strip())[:240],
            }
            file_path = str(item.get('file', '')).strip()
            if file_path and '..' not in file_path and not file_path.startswith('/'):
                entry['file'] = redact(file_path)[:200]
            line_no = item.get('line')
            if isinstance(line_no, int) and line_no > 0:
                entry['line'] = line_no
            findings.append(entry)
    return {'verdict': verdict, 'score': score, 'summary': summary, 'findings': findings}


def run_blind_review(run) -> dict:
    """Invoke an isolated referee model with zero coding chain-of-thought to challenge the diff."""
    verification = run.data['verification']
    mode = resolve_blind_mode(run)
    info = run.agent.worktree
    if mode == 'off' or info is None or verification.get('status') != 'passed':
        report = dict(mode=mode, status='off' if mode == 'off' else 'skipped', blocked=False, findings=[])
        if mode != 'off':
            verification['blind_review'] = report
        return report

    check_config(run)
    diff_text = _collect_clean_diff(info, run.agent.redact_text)
    if not diff_text:
        report = dict(
            mode=mode,
            status='skipped',
            verdict='approve',
            score=100,
            blocked=False,
            summary='工作区无实质代码差异，跳过盲审。',
            findings=[],
        )
        verification['blind_review'] = report
        return report

    referee = getattr(run.agent, 'referee_client', None) or run.agent.model_client
    referee_model = getattr(referee, 'model', 'default')
    referee_provider = getattr(run.agent, 'referee_provider', None) or 'same-provider-isolated'
    last_round = verification['rounds'][-1] if verification.get('rounds') else {}

    prompt = (
        "你是独立的「红军盲审裁判（Blind Referee）」。你没有参与编写下面的代码，也看不到编码模型的任何思考辩解。\n"
        "请只根据【原始需求】、【Git Diff】与【客观测试结果】，严格挑刺检查是否存在：\n"
        "1. 偏离原始需求、偷换概念或硬编码假实现（Stub / 固定返回值糊弄）；\n"
        "2. 遗漏边界条件、并发/异常路径、安全风险或破坏既有契约；\n"
        "3. 测试用例表面通过但未真正断言关键业务语义。\n\n"
        f"【原始需求】\n{run.agent.redact_text(run.state.user_request)}\n\n"
        f"【客观测试结果】\n命令：{verification.get('test_command')}\n"
        f"通过：{last_round.get('passed', 0)}，失败：{last_round.get('failed', 0)}，基线用例：{verification.get('testsBefore', 0)}\n\n"
        f"【Git Diff】\n{diff_text}\n\n"
        "请仅返回一个 JSON 对象（不要输出多余解释），格式如下：\n"
        '{"verdict":"approve|caution|reject","score":85,"summary":"一句话总结盲审结论",'
        '"findings":[{"severity":"high|medium|info","file":"path/to/file.py","line":10,'
        '"title":"问题标题","detail":"具体原因","suggestion":"修复建议"}]}'
    )

    started = time.monotonic()
    try:
        raw = referee.complete(prompt, 1536)
        duration_ms = int((time.monotonic() - started) * 1000)
        meta = getattr(referee, 'last_completion_metadata', None) or {}
        tokens = int(meta.get('total_tokens') or 0)
        parsed = _normalize_review(_extract_json(raw), run.agent.redact_text)
        blocked = bool(mode == 'strict' and parsed['verdict'] == 'reject')
        report = dict(
            mode=mode,
            status='completed',
            provider=str(referee_provider),
            model=str(referee_model),
            durationMs=duration_ms,
            tokens=tokens,
            blocked=blocked,
            **parsed,
        )
        if blocked:
            report['reason'] = f"异构红军盲审驳回发布（{referee_model}）：{parsed['summary']}"
    except Exception as exc:
        duration_ms = int((time.monotonic() - started) * 1000)
        err = run.agent.redact_text(str(exc))[:300]
        report = dict(
            mode=mode,
            status='error',
            provider=str(referee_provider),
            model=str(referee_model),
            durationMs=duration_ms,
            verdict='caution',
            score=70,
            blocked=False,
            summary=f'红军盲审调用异常（未阻断主流程）：{err}',
            error=err,
            findings=[],
        )

    verification['blind_review'] = report
    run.emit(
        'blind_review_finished',
        mode=mode,
        status=report['status'],
        verdict=report.get('verdict', 'caution'),
        score=report.get('score', 70),
        model=str(referee_model),
        provider=str(referee_provider),
        blocked=report['blocked'],
        findingCount=len(report.get('findings', [])),
        summary=report.get('summary', ''),
    )
    return report
