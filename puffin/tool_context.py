"""Narrow context passed from runtime into tool functions."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from .tools import HostExecutor


class ShellExecutor(Protocol):
    def run(self, command: str, timeout: int, env: dict) -> tuple[int, str, str, bool, bool]: ...


@dataclass
class ToolContext:
    root: Path
    path_resolver: Callable[[str], Path]
    shell_env_provider: Callable[[], dict]
    depth: int
    max_depth: int
    spawn_delegate: Callable[[dict], str]

    protected_write_paths: Callable[[], tuple[Path, ...]] = tuple

    shell_executor: ShellExecutor | None = None

    def __post_init__(self):
        if self.shell_executor is None:
            self.shell_executor = HostExecutor(self.root)

    def write_path(self, raw_path):
        destination = self.path(raw_path)
        for protected in self.protected_write_paths():
            if destination.resolve().is_relative_to(protected.resolve()):
                raise ValueError(f'四阶段运行禁止修改 {protected.relative_to(self.root).as_posix()}。')
        return destination

    def path(self, raw_path):
        return self.path_resolver(str(raw_path))

    def shell_env(self):
        return self.shell_env_provider()
