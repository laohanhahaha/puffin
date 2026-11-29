"""Per-model-call accounting around the existing provider interface."""


class PhaseStop(Exception):
    def __init__(self, reason, detail):
        super().__init__(detail)
        self.reason = reason


def exhausted_limits(totals, limits):
    messages = []
    for key, label in (('steps', '步数'), ('tokens', 'token')):
        used, limit = totals[key], limits[key]
        if used >= limit:
            messages.append(f'{label}已用 {used}，上限 {limit}。续跑时请将 --max-run-{key} 设为大于 {used} 的值。')
    return ' '.join(messages)


class MeteredClient:
    def __init__(self, client, phase, totals, limits, segment_steps, *, reserve_tokens=False):
        self.client = client
        self.phase = phase
        self.totals = totals
        self.limits = limits
        self.reserve_tokens = reserve_tokens
        self.calls_left = segment_steps
        self.returned = 0

    def __getattr__(self, name):
        return getattr(self.client, name)

    def complete(self, prompt, max_new_tokens, **kwargs):
        totals = self.totals
        phase = self.phase
        if totals['steps'] >= self.limits['steps'] or totals['tokens'] >= self.limits['tokens']:
            raise PhaseStop('run_budget_exhausted', exhausted_limits(totals, self.limits))
        if self.calls_left <= 0:
            raise PhaseStop('phase_budget_exhausted', '本段的模型调用步数已用完。')
        if self.reserve_tokens:
            # Leave room for message framing as well as the UTF-8 input and capped output.
            remaining = self.limits['tokens'] - totals['tokens']
            max_new_tokens = min(max_new_tokens, remaining - len(prompt.encode('utf-8')) - 128)
            if max_new_tokens < 1:
                raise PhaseStop('run_budget_exhausted', '剩余 token 不足以执行本次调用。')
            from ..providers.clients import FakeModelClient
            if isinstance(self.client, FakeModelClient) and self.client.outputs:
                # A fixture returns its entire scripted string regardless of the provider output cap.
                estimate = (len(prompt) + len(self.client.outputs[0]) + 3) // 4
                if estimate > remaining:
                    raise PhaseStop('run_budget_exhausted', '剩余 token 不足以执行本次剧本调用。')
        self.calls_left -= 1
        totals['steps'] += 1
        phase['steps'] += 1
        raw = self.client.complete(prompt, max_new_tokens, **kwargs)
        usage = getattr(self.client, 'last_completion_metadata', {}) or {}
        tokens = usage.get('total_tokens')
        if tokens is None and all(isinstance(usage.get(k), int) for k in ('input_tokens', 'output_tokens')):
            tokens = usage['input_tokens'] + usage['output_tokens']
        if tokens is None:
            tokens = (len(prompt) + len(str(raw)) + 3) // 4
            totals['estimated'] = True
        phase['tokens'] += tokens
        totals['tokens'] += tokens
        if totals['tokens'] > self.limits['tokens']:
            raise PhaseStop('run_budget_exhausted', exhausted_limits(totals, self.limits))
        self.returned += 1
        return raw
