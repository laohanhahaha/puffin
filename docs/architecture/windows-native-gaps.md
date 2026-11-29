# Windows 原生兼容缺口清单

本阶段修复 #1–#6、#8–#12，共 11 项。#7 沿用既有修复。探针在本机 `tmp/fin/windows-probes/`，`before/*.out` 是修复前的备份，同名的根目录输出是复跑结果。

## #1 run_shell 输出解码

- **问题 / 严重程度：** 中文 Windows 上 `run_shell` 用系统代码页解码混合编码输出，UTF-8 中文会导致读线程解码异常或乱码，退出码和输出随之丢失；多行 stdout 还会泄漏模板缩进。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1a_encoding.py`、`p1a.out`；中文输出出现 `[CRASH]` 或 `[MOJIBAKE/MISSING]`，多行结果带多余空格。
- **预期行为：** 按行稳健识别 UTF-8 和 Windows OEM / 本机编码，Python 子进程优先输出 UTF-8；保留退出码和三段结果格式，不缩进正文。
- **修法：** 子进程按字节捕获；增加不会抛异常的按行解码器和 Windows 子进程 `PYTHONIOENCODING=utf-8` 默认值。
- **回归用例：** `tests/test_tools.py::test_decode_output_handles_utf8_gbk_mixed_lines_and_invalid_bytes`、`tests/test_tools.py::test_run_shell_environment_adds_python_encoding_only_on_windows`、`tests/test_tools.py::test_run_shell_environment_preserves_python_encoding_override`、`tests/test_tools.py::test_run_shell_decodes_utf8_child_output`、`tests/test_tools.py::test_run_shell_decodes_gbk_child_output_on_windows`、`tests/test_tools.py::test_run_shell_multiline_output_has_no_template_indentation`、`tests/test_tools.py::test_run_shell_decodes_chinese_git_commit_on_windows`。
- **状态：** 已修复（WIN-2b）。
- **提交：** `471eba3`。

## #2 超时后不杀进程树

- **问题 / 严重程度：** `subprocess.run` 超时只终止 shell 父进程，后续无限等待继承管道的子进程；已有输出也会随异常丢失。Windows 和 POSIX 都有影响。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1b_timeout.py`、`p1b.out`；孙进程睡满 25 秒，超时前输出丢失且孙进程残留。
- **预期行为：** 到时限后约 3 秒内返回非零退出码，标记超时并保留已有 stdout/stderr，整棵常见前台子进程树被终止。
- **修法：** 使用 `Popen` 和有界 `communicate`；Windows 以绝对路径调用 `taskkill /F /T`，POSIX 使用新 session 和 `killpg`。
- **回归用例：** `tests/test_tools.py::test_shell_process_options_start_new_session_only_on_posix`、`tests/test_tools.py::test_kill_process_tree_uses_taskkill_on_windows`、`tests/test_tools.py::test_kill_process_tree_uses_killpg_on_posix`、`tests/test_tools.py::test_run_shell_timeout_kills_process_tree_and_preserves_output`、`tests/test_tools.py::test_run_shell_returns_on_timeout_when_shell_exits_before_pipe_closes`；`tests/test_safety_invariants.py::test_bound_tool_methods_delegate_into_tools_module`。
- **状态：** 已修复（WIN-2c）。
- **提交：** `92aed2e`、`06f05d8`、`488c109`。

## #3 prompt 缺少系统与 shell 信息

- **问题 / 严重程度：** prompt 没说明 Windows 的 `cmd.exe` shell，模型会调用 PATH 不存在的 POSIX 命令。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1c_platform.py`、`p1c.out`；prefix 没有 OS / shell 指引，示例依赖 `uv`。
- **预期行为：** prefix 明示 Windows / `cmd.exe` 或 POSIX / `/bin/sh`，shell 示例跨平台可用。
- **修法：** `build_prompt_prefix` 增加可注入的平台参数，加入精简平台说明并统一示例为 `python -m pytest -q`。
- **回归用例：** `tests/test_prompt_prefix.py::test_build_prompt_prefix_includes_platform_shell_guidance`。
- **状态：** 已修复（WIN-2f）。
- **提交：** `ac9e97a`。

## #4 shell 环境变量缺少用户目录信息

- **问题 / 严重程度：** Windows 环境白名单没有用户目录和系统信息变量；PowerShell 7 不提供 `HOME` 时 git 等命令失败。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1c_platform.py`、`p1c.out`、`p1i_more.py`、`p1i.out`；`USERPROFILE` / `APPDATA` 丢失，git 报 `$HOME not set`。
- **预期行为：** Windows 子进程能拿到明确列出的用户 / 系统变量；`HOME` 缺失时取 `USERPROFILE`；敏感变量仍不进入环境，POSIX 行为不变。
- **修法：** 仅在 nt 分支补充大小写不敏感的固定变量名白名单，并按需回填 `HOME`。
- **回归用例：** `tests/test_security.py::test_shell_env_includes_windows_user_vars_and_home_fallback`、`tests/test_security.py::test_shell_env_preserves_explicit_home`、`tests/test_security.py::test_shell_env_does_not_add_windows_vars_on_posix`、`tests/test_security.py::test_windows_shell_env_names_are_not_sensitive`；`tests/test_safety_invariants.py::test_run_shell_receives_windows_user_environment`、`tests/test_safety_invariants.py::test_run_shell_uses_allowlisted_environment_only`。
- **状态：** 已修复（WIN-2d）。
- **提交：** `78ab1ad`。

## #5 write_file / patch_file 改写换行符

- **问题 / 严重程度：** 文本 I/O 的通用换行转换会把 LF 文件写成 CRLF，或把 CRLF 文件变成 LF，导致整文件 diff。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1d_eol.py`、`p1d.out`；LF 文件 patch 后全为 CRLF，numstat 显示整文件变化，新建文件也被转换。
- **预期行为：** 新文件保留传入换行；覆盖和 patch 保留既有行尾风格、未修改字节及 BOM。
- **修法：** 使用不做换行转换的 I/O；patch 在原始文本中匹配，并按原文件的主导行尾风格规范 old / new 文本。
- **回归用例：** `tests/test_tools.py::test_patch_file_preserves_lf_bytes`、`tests/test_tools.py::test_patch_file_preserves_crlf_bytes`、`tests/test_tools.py::test_patch_file_preserves_mixed_unmodified_line_endings`、`tests/test_tools.py::test_write_file_creates_lf_bytes`、`tests/test_tools.py::test_write_file_preserves_existing_crlf_bytes`、`tests/test_tools.py::test_patch_file_git_numstat_reports_one_line_each`、`tests/test_tools.py::test_write_file_preserves_existing_utf8_bom_once`。
- **状态：** 已修复（WIN-2e）。
- **提交：** `49570d2`、`273a30f`。

## #6 search 的 rg 输出解码

- **问题 / 严重程度：** rg 输出有中文时，`text=True` 按系统代码页解码会失败。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1f_search.py`、`p1f.out`；搜索中文返回 `NoneType` 的 `.strip()` 错误。
- **预期行为：** UTF-8 中文搜索结果正确，#7 对参数的安全约束不变。
- **修法：** rg 按字节捕获，复用 #1 解码器，保留 `--no-config` 和 `-e <pattern> -- <path>` 顺序。
- **回归用例：** `tests/test_tools.py::test_search_decodes_rg_output_bytes`、`tests/test_tools.py::test_search_decodes_utf8_chinese_with_real_rg`。
- **状态：** 已修复（WIN-2b）。
- **提交：** `471eba3`。

## #7 search pattern 可作为 rg 选项执行程序

- **问题 / 严重程度：** `--pre=<程序>` 可借只读搜索工具执行程序。高。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1j_rgpre.py`、`p1j.out` 记录了原路径触发的正则错误，`before/p1k.out` 记录了修复前实际执行程序的对照。
- **预期行为：** pattern 始终作为搜索数据，配置文件不能注入选项。
- **修法：** 以 `-e` 传 pattern、路径前使用 `--`，并加 `--no-config`。
- **回归用例：** `tests/test_tools.py::test_search_passes_pattern_to_rg_as_data_not_options`、`tests/test_tools.py::test_search_cannot_run_a_program_through_rg_pre`。
- **状态：** 已修复（`496cbcf`）。
- **提交：** `496cbcf`。

## #8 search 备用实现扫描依赖目录且路径分隔符不统一

- **问题 / 严重程度：** 无 rg 时递归扫描 `node_modules` 等依赖目录，速度慢，输出路径使用反斜杠。中。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1f_search.py`、`p1f.out`；`web/` 搜索耗时 11.4 秒且路径为反斜杠。
- **预期行为：** git 仓库遵从 ignore 规则；非 git 回退跳过常见依赖目录；两条路径都输出相对根目录且用 `/` 分隔。
- **修法：** git 优先 `git ls-files -co --exclude-standard -z`；Git 不可用或返回失败时，用 `os.walk` 在进入子目录前剪枝，保留 `.puffin` 等原有忽略项；rg 使用相对路径及 `--path-separator /`。
- **回归用例：** `tests/test_tools.py::test_search_fallback_skips_dependencies_in_git_repo`、`tests/test_tools.py::test_search_fallback_skips_dependencies_outside_git`、`tests/test_tools.py::test_search_rg_outputs_relative_forward_slash_paths`、`tests/test_tools.py::test_search_fallback_honors_custom_gitignore_in_subdirectory`、`tests/test_tools.py::test_search_fallback_prunes_internal_and_dependency_directories`；共享忽略目录兼容：`tests/test_puffin.py::test_list_files_hides_internal_agent_state`。
- **状态：** 已修复（WIN-2g）。
- **提交：** `ec57fbb`、`c89aca9`、`f6de38e`。

## #9 跨盘符、UNC 和设备路径未归类为越界

- **问题 / 严重程度：** `commonpath` 对跨盘符等路径抛出 `ValueError`，导致工具错误没有 `path_escape` 安全事件。低。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1g_paths.py`、`p1g.out`、`p1g2.out`；路径被拒绝但没有越界错误文字和安全事件。
- **预期行为：** 跨盘符、UNC、`\\?\` 和普通工作区外路径都明确报告 `path escapes workspace` 并记录 `path_escape`。
- **修法：** 提取支持注入平台的纯 containment helper；Windows 使用 `ntpath`，不同卷导致的 `ValueError` 作为越界。
- **回归用例：** `tests/test_tool_executor.py::test_windows_outside_paths_are_recorded_as_path_escape`、`tests/test_runtime_paths.py::test_windows_path_containment_handles_drive_unc_and_device_paths`、`tests/test_runtime_paths.py::test_injected_posix_containment_is_case_sensitive`，`tests/test_tool_executor.py::test_absolute_path_inside_workspace_is_accepted`、`tests/test_tool_executor.py::test_junction_to_outside_workspace_is_rejected`，以及现有 `tests/test_safety_invariants.py::test_workspace_escape_is_rejected`、`tests/test_safety_invariants.py::test_symlink_path_traversal_is_rejected`。
- **状态：** 已修复（WIN-2h）。
- **提交：** `6d2eb95`、`55c4424`。

## #10 Windows 保留名、备用数据流与长路径

- **问题 / 严重程度：** 路径校验允许设备保留名、NTFS 备用数据流和超过传统长度限制的路径，导致隐藏数据、工具不兼容或 WinError 206。中。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1g_paths.py`、`p1g.out`、`p1g2.out`；`CON`、`aux.txt`、`:hidden` 等未被前置拒绝，长路径泄漏系统错误。
- **预期行为：** Windows 拒绝保留段名、非法字符、备用数据流及绝对路径超过 259 字符；错误包含重命名 / 缩短建议。POSIX 行为不变。
- **修法：** 在 `puffin/paths.py` 实现 Python 3.10 兼容的 nt 规则检查，`Puffin.path()` 调用；对工作区内路径用 `PureWindowsPath.relative_to` 取词法路径，避免 `ntpath.relpath` 提前将 `NUL` 展开成设备路径。这些输入错误不归类为 `path_escape`。
- **回归用例：** `tests/test_runtime_paths.py::test_windows_reserved_path_segments_are_rejected`、`tests/test_runtime_paths.py::test_windows_safe_names_are_accepted`、`tests/test_runtime_paths.py::test_posix_paths_are_not_subject_to_windows_rules`、`tests/test_runtime_paths.py::test_windows_long_path_has_actionable_error`、`tests/test_tool_executor.py::test_write_file_rejects_nul_before_device_resolution`、`tests/test_tool_executor.py::test_windows_invalid_paths_are_not_recorded_as_path_escape`。
- **状态：** 已修复（WIN-2h）。
- **提交：** `6d2eb95`、`4fdf222`。

## #11 JSON 路径反斜杠转义产生控制字符

- **问题 / 严重程度：** JSON 中未正确转义的 Windows 风格反斜杠可变成 tab、退格、换行，或令整个 JSON 解析失败。中。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1h_misc.py`、`p1h.out`、`p1i_more.py`、`p1i.out`；控制字符被当作路径或只返回笼统 JSON 重试提示。
- **预期行为：** 任意平台拒绝含控制字符的路径，并提示 JSON 反斜杠可能被当作转义、应使用 `/`；合法 JSON 路径仍可用；坏 JSON 中若含反斜杠，重试提示给出 `/` 建议。
- **修法：** 在 `Puffin.path()` 入口检查控制字符；增强 `retry_notice` 的路径建议；prompt 明确要求路径统一用 `/`。
- **回归用例：** `tests/test_safety_invariants.py::test_json_escaped_path_control_characters_are_rejected_with_guidance`、`tests/test_safety_invariants.py::test_malformed_tool_json_with_backslash_suggests_forward_slashes`、`tests/test_safety_invariants.py::test_correctly_escaped_windows_path_is_accepted`；`tests/test_prompt_prefix.py::test_build_prompt_prefix_includes_platform_shell_guidance`。
- **状态：** 已修复（WIN-2f）。
- **提交：** `ac9e97a`。

## #12 read_file 对 BOM 和本机编码支持不足

- **问题 / 严重程度：** UTF-8 BOM 被展示为 `\ufeff`，GBK 文件被替换字符破坏。低。
- **复现 / 修复前：** `tmp/fin/windows-probes/p1h_misc.py`、`p1h.out`；GBK 中文乱码，BOM 出现在首行。
- **预期行为：** 去除 UTF-8 BOM；UTF-8 按原标题格式展示；Windows 本机 fallback 解码时在标题标注编码。patch 只接受 UTF-8，拒绝非 UTF-8 且不改文件字节，并保留 BOM。
- **修法：** 按字节读取，先识别 / 剥离 BOM，再严格 UTF-8，失败时复用 #1 解码器并标注所用编码；patch 在 UTF-8 严格解码失败时明确拒绝。
- **回归用例：** `tests/test_tools.py::test_read_file_decodes_gbk_and_marks_encoding_on_windows`、`tests/test_tools.py::test_read_file_strips_utf8_bom`、`tests/test_tools.py::test_patch_file_rejects_non_utf8_without_changing_bytes`、`tests/test_tools.py::test_patch_file_preserves_utf8_bom`。
- **状态：** 已修复（WIN-2i）。
- **提交：** `dac01c7`。

## Windows 验收记录（2026-11-19）

使用 PowerShell 7.6.9 和项目 venv 的 Python 3.13.18。父环境没有 `HOME`，`where.exe` 找不到 `printf`、`ls`、`cat`、`grep`、`sh` 或 `rg`。全量测试使用 `-q -p no:cacheprovider -rfs`。

两次全量均在代码提交 `55c4424` 上运行。开工基线 149 项全过，阶段共新增 50 项。两轮各有 6 条已有的 `datetime.utcnow()` 弃用警告。

| `PUFFIN_TEST_RG` | 通过 | 失败 | 跳过 | 用时 | 本机日志 |
|---|---:|---:|---:|---:|---|
| VS Code 通用 rg 15.0.0 | 199 | 0 | 0 | 286.27 秒 | `tmp/win-55c4424-with-rg.log` |
| 未设置 | 196 | 0 | 3 | 278.93 秒 | `tmp/win-55c4424-without-rg.log` |

无 rg 时跳过的三项均在 `tests/test_tools.py`，分别是 `test_search_decodes_utf8_chinese_with_real_rg`、`test_search_cannot_run_a_program_through_rg_pre` 和 `test_search_rg_outputs_relative_forward_slash_paths`。

| 探针 | 复跑结果 |
|---|---|
| `p1a` | Git 中文提交、UTF-8 文件、Python 输出和 cmd 中文文件名均正确。6 条中 5 条标记 `[OK]`。缺失文件仍被探针标为 `[MOJIBAKE/MISSING]`，它只接受中文文案。在同一 cwd 和子进程环境下，原生 cmd 返回 1、stdout 为空、stderr 原始字节为 `b'File Not Found\r\n'`。puffin 的退出码和错误正文与之相同，见 `tmp/fin/windows-probes/p1a-manual.log`。 |
| `p1b` | A 的 3 秒超时从 25.3 秒降到 3.5 秒，退出码为 `-1`，返回时没有存活的孙进程或标记文件。原始 subprocess 对照 B 为 25.1 秒，C 为 3.0 秒且留有 1 个孤儿。另用独立临时 Git 仓库验证，超时前的 stdout 和 stderr 均保留。无改动时记为 `error`，写入文件时记为 `partial_success`，见 `tmp/fin/windows-probes/p1b-manual-verified.log`。 |
| `p1c` | prefix 给出 Windows / `cmd.exe` 和 `python -m pytest -q` 示例。所列 Windows 变量缺失数为 0。干净 PATH 下的 POSIX 命令按预期报错。 |
| `p1d` | LF 单行 patch 的 numstat 由 `3 3` 变为 `1 1`，patch 后和新建文件均为 `crlf=0`。CRLF 文件多行 patch 后仍有 3 个 CRLF。 |
| `p1f` | 两个搜索分支均返回 UTF-8 中文与 `/` 相对路径。`web/` 的备用搜索单次实测从 11.4 秒降到 0.2 秒。此探针自带 Copilot 的 rg 路径，全量用例使用 VS Code 的 `@vscode/ripgrep-universal`。 |
| `p1g` | 工作区外路径、UNC、扩展路径及指向外部的 junction 被拒绝。`NUL` 等设备名和 ADS 给出改名建议，310 字符路径给出 259 字符上限。跨盘符及 `path_escape` 事件另由 Windows 集成用例验证。 |
| `p1h` | GBK 正文读出“旧编码文件”，标题标注 `cp936`。UTF-8 BOM 文件首行从“带 BOM”开始。错误 JSON 的重试提示建议改用 `/`。 |
| `p1i` | 去掉父进程 `HOME` 后，子进程补回用户目录。Git 查询全局用户名返回 1、输出为空，未报 `$HOME not set`。#7 的执行标记为 `False`。探针只解析两个含控制字符的 JSON 路径，另经实际 `read_file` 入口核验，两者均被拒绝并提示改用 `/`。 |

## 附带修复

- WIN-2a 将 `tests/test_puffin.py::test_run_shell_nonzero_with_workspace_change_is_recorded_as_partial_success` 和 `tests/test_puffin.py::test_partial_success_creates_process_note_for_exploration_history` 中的 `printf` 命令替换为跨 shell 的 Python 写文件命令，断言保持不变。两个用例均通过，提交 `92a49f0`。

## 后续

- `capture_workspace_snapshot` 在 risky 工具调用前后扫描整个仓库，仍可能遍历 `node_modules`；本阶段不调整其扫描范围。
- 本阶段未实现 Windows Job Object；已覆盖 shell 仍等待子进程的常见进程树。shell 已先退出、例如经 `start /b` 启动的 detached 子进程，可能脱离 `taskkill /T` 可见的进程树。第二次收集超时后，Windows 后台读线程在管道 EOF 时关闭句柄，工具按时返回，此时输出可能不完整。
- POSIX 分支按要求只做注入式测试，本阶段不在 Linux 上实测。
- 本机工作区没有可用的 8.3 短路径别名，探针将此项标为 `n/a`。本阶段只在 Python 3.13 实测，没有运行 Python 3.10。
- Python 备用搜索按 UTF-8 读取文件，探针中的 GBK 文件命中行仍有替换字符。#12 的本机编码识别覆盖 `read_file`。
- `scripts/` 的 `puffin.metrics` 导入问题不属于 WIN 阶段。
