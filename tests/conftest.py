"""Keep local provider settings and credentials out of the offline test suite."""
import os
import re

import pytest

_OFFLINE_ENV = re.compile(
    r'^(?:PUFFIN_)?(?:OPENAI|ANTHROPIC|DEEPSEEK|OLLAMA)_|^PUFFIN_PROVIDER$|_(?:API_KEY|TOKEN|SECRET|PASSWORD)$',
    re.IGNORECASE,
)


def pytest_configure(config):
    env = pytest.MonkeyPatch()
    config.add_cleanup(env.undo)
    for name in list(os.environ):
        if _OFFLINE_ENV.search(name):
            env.delenv(name)
