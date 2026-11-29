"""Platform-aware workspace path validation helpers."""

import ntpath
import os
import posixpath

WINDOWS_RESERVED_DEVICE_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "CONIN$",
    "CONOUT$",
    *(f"COM{number}" for number in range(1, 10)),
    *(f"LPT{number}" for number in range(1, 10)),
    "COM\u00b9",
    "COM\u00b2",
    "COM\u00b3",
    "LPT\u00b9",
    "LPT\u00b2",
    "LPT\u00b3",
}


def is_within_workspace(root, candidate, platform=None):
    platform = os.name if platform is None else platform
    path_module = ntpath if platform == "nt" else posixpath
    root = path_module.normpath(str(root))
    candidate = path_module.normpath(str(candidate))
    try:
        common = path_module.commonpath([root, candidate])
    except ValueError:
        return False
    return path_module.normcase(common) == path_module.normcase(root)


def validate_windows_path(relative_path, absolute_path, platform=None):
    platform = os.name if platform is None else platform
    if platform != "nt":
        return

    for segment in str(relative_path).replace("/", "\\").split("\\"):
        if segment in {"", ".", ".."}:
            continue
        if segment.endswith((".", " ")):
            raise ValueError(
                f"invalid Windows path segment {segment!r}; choose a name without a trailing dot or space"
            )
        if any(ord(char) < 32 or ord(char) == 127 or char in '"*:<>?|' for char in segment):
            raise ValueError(
                f"invalid Windows path segment {segment!r}; choose a name without reserved characters"
            )

        device_name = segment.split(".", 1)[0].rstrip(" ").upper()
        if device_name in WINDOWS_RESERVED_DEVICE_NAMES:
            raise ValueError(
                f"invalid Windows path segment {segment!r}; choose a name that is not a reserved device name"
            )

    path_length = len(str(absolute_path))
    if path_length > 259:
        raise ValueError(
            f"path too long for Windows: {path_length} chars (limit 259); choose a shorter path"
        )
