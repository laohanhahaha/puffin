import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.parametrize("script", ["collect_resume_metrics.py", "run_large_scale_experiments.py", "run_provider_experiments.py"])
def test_metrics_script_help(script, tmp_path):
    path = Path(__file__).resolve().parents[1] / "scripts" / script
    result = subprocess.run([sys.executable, str(path), "--help"], cwd=tmp_path, capture_output=True)
    assert result.returncode == 0, result.stderr
    assert b"usage:" in result.stdout
