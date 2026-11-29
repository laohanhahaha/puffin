"""Detect changes to the runner-owned verification configuration."""
import hashlib

from .budget import PhaseStop


def config_hash(root):
    path = root / '.puffin/project.json'
    if not path.exists():
        return None
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError('项目配置必须位于仓库内')
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_config(run):
    if config_hash(run.agent.root) != run.config_hash:
        raise PhaseStop('project_config_changed', '项目配置在运行中改变，已停止发布。')
