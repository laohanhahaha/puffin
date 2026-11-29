import pytest

from puffin.paths import is_within_workspace, validate_windows_path


def test_windows_path_containment_handles_drive_unc_and_device_paths():
    root = r"F:\repo"

    assert is_within_workspace(root, r"F:\repo\src\a.py", platform="nt")
    assert not is_within_workspace(root, r"D:\outside\a.py", platform="nt")
    assert not is_within_workspace(root, r"\\server\share\outside.py", platform="nt")
    assert not is_within_workspace(root, r"\\?\D:\outside\a.py", platform="nt")
    assert not is_within_workspace(root, r"F:\repo-sibling\a.py", platform="nt")


def test_windows_reserved_path_segments_are_rejected():
    invalid_paths = (
        "CON",
        "nul",
        "Aux.txt",
        "com1.py",
        "src/lpt9.log",
        "a.txt:hidden",
        "dir:x/a.txt",
        "name.",
        "name ",
        "CONIN$",
        "COM\u00b9.txt",
    )

    for path in invalid_paths:
        with pytest.raises(ValueError, match="invalid Windows path segment"):
            validate_windows_path(path, rf"F:\repo\{path}", platform="nt")


def test_windows_safe_names_are_accepted():
    safe_paths = ("console.py", "con_test.py", "aux_files/a.txt", ".gitignore")

    for path in safe_paths:
        validate_windows_path(path, rf"F:\repo\{path}", platform="nt")


def test_posix_paths_are_not_subject_to_windows_rules():
    invalid_on_windows = ("CON", "nul", "a.txt:hidden", "name.", "name ")

    for path in invalid_on_windows:
        validate_windows_path(path, f"/repo/{path}", platform="posix")


def test_windows_long_path_has_actionable_error():
    absolute_path = "C:\\" + ("a" * 307)

    with pytest.raises(ValueError) as exc_info:
        validate_windows_path("a" * 307, absolute_path, platform="nt")

    assert "310 chars" in str(exc_info.value)
    assert "limit 259" in str(exc_info.value)
    assert "shorter" in str(exc_info.value)


def test_injected_posix_containment_is_case_sensitive():
    root = "/work/Repo"
    assert is_within_workspace(root, "/work/Repo/src/file", platform="posix")
    assert not is_within_workspace(root, "/work/repo/src/file", platform="posix")
