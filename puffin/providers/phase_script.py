"""Select scripted responses per phase while preserving flat scripts and provider prompts."""
from .clients import FakeModelClient


class PhaseScript(FakeModelClient):
    def __init__(self, script, *, delay_ms=0, child_id=None):
        super().__init__([], delay_ms=delay_ms)
        self.child_id = child_id
        self.model = 'scripted'
        self.script = script

    def select(self, label, key, offset):
        segment = self.script.get(label, [])
        if label == 'execute':
            if isinstance(segment, dict):
                segment = segment.get(self.child_id, segment.get(key, []))
            else:
                segment = []
        elif label == 'fix' or (label == 'sync' and segment and isinstance(segment[0], list)):
            segment = segment[key - 1] if isinstance(segment, list) and 0 < key <= len(segment) else []
        if not isinstance(segment, list) or not all(isinstance(s, str) for s in segment):
            raise ValueError(f'剧本段格式无效：{label} {key}')
        self.outputs = segment[offset:]
