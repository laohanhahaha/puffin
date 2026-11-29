import subprocess
import sys
from pathlib import Path

import mini_puffin


def test_mini_puffin_module_and_public_exports():
    assert mini_puffin.Puffin is not None
    assert mini_puffin.FakeModelClient is not None
    assert not hasattr(mini_puffin, "MiniAgent")
    result = subprocess.run([sys.executable, "-m", "mini_puffin", "--help"], capture_output=True, text=True, check=True)
    assert "Teaching-sized Puffin agent harness" in result.stdout


def test_readme_main_mapping_points_to_existing_files():
    repo_root = Path(__file__).resolve().parents[3]
    main_files = [
        "puffin/cli.py",
        "puffin/runtime.py",
        "puffin/agent_loop.py",
        "puffin/context_manager.py",
        "puffin/providers/clients.py",
        "puffin/tool_executor.py",
        "puffin/tools.py",
        "puffin/task_state.py",
        "puffin/run_store.py",
        "puffin/workspace.py",
    ]
    for path in main_files:
        assert (repo_root / path).exists()
