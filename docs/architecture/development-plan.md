# 开发计划

> 依据：[cloud-platform-v1.md](cloud-platform-v1.md) §12、§13。设计稿写「做什么、为什么」，这份文件写「按什么顺序做、做到哪了」。
> 两者冲突时，阶段的范围和验收以设计稿为准，进度以这份文件为准。
>
> 更新于 2026-11-24。工时均为预算，子任务按阶段预算拆分。真实模型 API 费用另计，可选的外部操作和标签单独决定。

## 总览

按表中顺序开发。PUB 完成后可展示作品集，P2 完成后平台核心能力齐备。

| 顺序 | 阶段 | 预算 | 状态 | 依赖 |
|---|---|---|---|---|
| 1 | P1-W 前端界面（演示数据） | 4h | 完成 | 无 |
| 2 | WIN Windows 原生兼容 | 6h | 完成 | P1-W |
| 3 | P0 变更交付 | 3h | 完成 | WIN |
| 4 | P1-G 网关与审批链路 | 4h | 完成 | P0、P1-W |
| 5 | P1-R 远程仓库与 PR | 3.5h | 完成 | P0；前端部分依赖 P1-G |
| 6 | P1-V 计划与验证闭环 | 6h | 完成 | P1-R；前端部分依赖 P1-G |
| 7 | H 收尾加固与网关续跑 | 3.5h | 完成 | P1-V |
| 8 | M 真实模型验收与评测 | 4h | 完成 | H |
| 9 | D 演示与文档 | 4h | 已验收，保留验收 clone | M |
| 10 | PUB 公开发布准备 | 2h | 本地验收完成 | D |
| 11 | RV PR 评审回合 | 4h | 离线验收完成 | D |
| 12 | P1-S 执行隔离 | 5h | 离线验收完成 | H |
| 13 | EV 事件触发 | 3h | 离线验收完成 | RV、P1-S |
| 14 | P2 Team 并发 | 6h | 已验收 | H |
| 15 | P4 Skills 与观测 | 4h | 完成 | P2 |
| 16 | P3 Workflow | 4h | 完成 | RV |
| 17 | GL GitLab MR | 3h | 离线通过 | D |
| 18 | FIN 终版材料 | 2h | 本地验收完成 | 以上全部 |
| — | 缓冲 | 3h | 预算预留 | — |
| | **合计** | **74h** | | |

每个阶段都要过设计稿 §6 的三道门：可以单独演示；`pytest` 全绿且新行为有用例；做完当场提交，不跨阶段攒改动。
P1-W 只改 `web/`，第二道门换成 `tsc -b`、`oxlint`、`vite build` 通过。

状态写法：`完成`、`进行中`、`待办`。

## 1. P1-W 前端界面（4h）

用 `web/src/mock/` 的预置剧本把整套界面做出来，界面按 §9、§10 的最终形态做。后端的数据形状先在 `web/src/types.ts` 里定下来，后端照此实现。

| 编号 | 任务 | 状态 |
|---|---|---|
| W-1 | Vite + React + TS 工程、设计 token、三栏外壳与路由 | 完成 |
| W-2 | mock Gateway 与三条剧本：ledger-api 修 1 轮后开草稿 PR，console-web 同步检查阻断，edge-proxy 3 轮修不好 | 完成 |
| W-3 | 对话线程：步骤折叠、内联计划 / 发布审批、Y / N 快捷键、超时自动拒绝 | 完成 |
| W-4 | 审阅面板：变更、计划、验证、PR 描述、报告五个标签页 | 完成 |
| W-5 | 新任务页、仓库页改成对话式布局；删除旧组件和旧样式 | 完成 |
| W-6 | 演示数据标注：侧栏底部常驻一句「演示模式：未连接 Gateway，会话内容和数字都来自预置剧本」（§6.1 额外验收门第 1 条）。界面重做后数字很少，改为全局标注，不逐个数字标 | 完成 |
| W-7 | 在预览里走完三条剧本（含 console-web、edge-proxy 两条失败路径）；失败原因改成不含内部字段名的白话 | 完成 |
| W-8 | 收尾：`useApprovalKeys` 移到 `src/keys.ts`，oxlint 零警告；1440 / 1024 / 375 三种宽度回归；`tsc -b`、`oxlint`、`vite build` 通过 | 完成 |
| W-9 | 界面重做（用户反馈杂乱）：默认两栏，审阅面板按需打开；IBM Plex Sans / Mono，字号三档；琥珀色只用在审批卡；对话去掉多余的框 | 完成 |

验收：浏览器内用演示数据走完「提交任务 → 看步骤 → 批准计划 → 看 diff → 批准发布 → 拿到 PR 卡片」，以及两条失败路径；三种宽度无横向溢出；三项检查通过。

## 2. WIN Windows 原生兼容（6h）

本阶段涵盖原排查清单第 1–6 项和第 8–12 项，共 11 项。第 7 项 `search` 安全修复已在 `496cbcf` 合入。逐项现象、修法、回归用例和提交记录见 [Windows 原生缺口清单](windows-native-gaps.md)。

| 步骤 | 任务 | 状态 |
|---|---|---|
| WIN-1 | 按原排查编号补齐 11 项明细和预期行为 | 完成 |
| WIN-2 | 逐项修复，用回归用例验证对应的预期行为，在清单中记录结果 | 完成 |

2026-11-19 在原生 Windows 的 PowerShell 7.6.9 下，使用项目 venv（Python 3.13.18）和 `PUFFIN_TEST_RG` 指定的 VS Code ripgrep 15.0.0，实测全量 `pytest` **199 passed、0 failed、0 skipped**，耗时 286.27 秒。基线为 149 项，本阶段新增 50 项。移除 `PUFFIN_TEST_RG` 后，196 passed、0 failed、3 skipped，跳过的 3 项都需要真实 rg。

## 3. P0 变更交付（3h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| P0-1 | 前提：源码目录纳入 git | — | 完成（基线 `472730a`） |
| P0-2 | run 结束后在 worktree 内自动 commit | 1h | 完成 |
| P0-3 | `report.json` 增加 `change_summary`：base_sha、head_sha、changed_files、diff_stat、worktree_path | 0.5h | 完成 |
| P0-4 | 新增 `--json` 输出 | 0.5h | 完成 |
| P0-5 | `Puffin.__init__` 接受 `approval_handler`，默认仍是终端 `input()`；只改 `runtime.py` 的 `approve()` | 0.5h | 完成 |
| P0-6 | 用例：worktree 生命周期；原有测试全绿 | 0.5h | 完成 |

2026-11-19 完成 P0。开工基线为 199 项，本阶段新增 40 项。全量运行在干净的 PowerShell 7.6.9 下，使用项目 venv 的 Python 3.13。两轮各有 6 条已有的弃用警告。

| 环境 | 通过 | 失败 | 跳过 | 用时 | 本机日志 |
|---|---:|---:|---:|---:|---|
| `PUFFIN_TEST_RG` 指向 VS Code 通用 rg | 239 | 0 | 0 | 362.93 秒 | `tmp/p0-final-with-rg.log` |
| 移除 `PUFFIN_TEST_RG`，PATH 无 rg | 236 | 0 | 3 | 359.71 秒 | `tmp/p0-final-without-rg.log` |

跳过的三项均需要真实 rg，分别验证中文输出、参数安全和相对路径格式。P0 使用脚本化模型在原生 Windows 上验收。Linux、Python 3.10 和真实模型未实测。

### 本地交付演示（2026-11-19）

模型输出是脚本化的 `FakeModelClient`。脚本通过 `cli.main` 运行 `--worktree --json --approval auto`，写入 `hello.py` 并修改 `README.md`。样例仓库只给初始提交临时提供身份。交付使用备用身份 `puffin <puffin@localhost>`。

| 核验项 | 实测结果 |
|---|---|
| 分支与提交 | `puffin/run_20261119-174000-b97efc`，`a52dec1` → `9d8515e puffin: Update sample` |
| Git 和报告 | `README.md` 增 1 删 1，`hello.py` 增 1 删 0。`diff_stat` 为 2 个文件、增 2 删 1 |
| CLI 与源仓库 | stdout 恰有 `run_started`、`run_finished` 两行。源仓库 `main` 的 HEAD 仍为 `a52dec1`，`git status --porcelain` 为空 |

可重复运行的脚本是 `tests/p0/demo.py`。本机验收保存在 `tmp/p0-demo/demo.log`，包含脚本、完整 JSON Lines、`git log`、`git show --stat` 和 `git diff --numstat`。样例 worktree 保留。生命周期回归另在临时仓库验证删除后分支和提交可读。

### P1-G 接口

- `--json` 的 stdout 是 ASCII JSON Lines，`schema_version` 为 `1`。`run_started` 携带 `run_id`、`workspace`、`run_dir`、`trace_path` 和可空的 `worktree`，可据此开始 tail。`run_finished` 携带 `run_id`、`status`、`stop_reason`、`final_answer`、`report_path` 和脱敏后的 `change_summary`。创建或模型错误发 `error`，含 `run_id` 和 `error`。消费方忽略未知类型。`run_finished` 对应退出码 0，`error` 对应 1，参数错误为 2。
- `change_summary` 按 `ChangeSummary` / `ChangedFile` / `Hunk` 提供两个提交之间的 diff。普通 run 为 `null`，worktree 没有新提交时省略 `head_sha` 和 `commit_message`。P1-G 需决定是否将 `diff_stat`、`author_source`、`commit_error`、`hunks_truncated` 及文件级 `binary` 加入前端类型。hunk 最多保留 2000 行，汇总始终来自 Git numstat。
- `approval_handler(request) -> bool` 的请求字段为 `id`、`run_id`、`category`、`tool`、`args`、`title`、`detail`、`requested_at`。当前类别为 `tool`，时间为带时区 ISO 字符串，`args` 先脱敏。Gateway 负责将 `run_id`、`requested_at` 映射到前端的 `runId`、毫秒时间戳 `requestedAt` 并补全队列状态。仅 `True` 批准，异常和 EOF 均拒绝。CLI 的 JSON 模式在 stderr 提示，从 stdin 读决定。
- `approval_requested`、`approval_decided` 共用审批 id，记录类别、工具、决定及可能的错误。`worktree_commit` 位于 `run_finished` 之前，记录 `status`（`committed` / `no_changes` / `failed`）、`head_sha`、`files`、`additions`、`deletions`，失败时附 `error`。
- 自动交付限定在明确传入的顶层可写 worktree。Runner 的 VCS 命令用进程级 `-c core.hooksPath=<受控空目录>` 禁用仓库 hooks；本地自动提交同时使用 `--no-verify`。

### 后续

- worktree 内的 `--resume` 留待后续设计。
- worktree 默认保留。`remove_worktree()` 会连同 `.puffin/runs` 工件一起删除目录，保留 Git 分支与提交。删除入口和工件归档已在 H-7 完成。
- 每个 worktree 使用自己的会话、run 工件和持久记忆。跨 worktree 共享源仓库持久记忆留待后续。

## 4. P1-G 网关与审批链路（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| G-1 | NestJS 工程，只监听 `127.0.0.1`；`PUFFIN_REPO_ALLOWLIST` 校验（`owner/repo` 或 `owner/*`） | 0.5h | 完成 |
| G-2 | project / run 模块：spawn runner 子进程（`--json`），读取 report | 1h | 完成 |
| G-3 | `trace.jsonl` 转 SSE，刷新后可从头续看 | 0.5h | 完成 |
| G-4 | approval 模块：队列、等待、超时即拒绝；审批记录带 `category` 字段，先只有默认类别 | 1h | 完成 |
| G-5 | 前端：`web/src/store.ts` 的 `gateway` 换成 HTTP + SSE 客户端，mock 保留为离线演示模式 | 1h | 完成 |

2026-11-19 在 Windows 11、PowerShell 7.6.9、项目 venv 的 Python 3.13 和 Node 24.11.1 下验收。runner 基线为 239 项，本阶段新增 6 项。

| 检查 | 实测结果 | 本机日志 |
|---|---|---|
| pytest，指定 VS Code rg | 245 passed，0 failed，0 skipped，290.13 秒 | `tmp/p1g-accept-with-rg.log` |
| pytest，不指定 rg | 242 passed，0 failed，3 skipped，291.42 秒。三条跳过均依赖真实 rg | `tmp/p1g-accept-without-rg.log` |
| Gateway | build、lint 通过。`node --test` 23 passed，0 failed，0 skipped，含真实 Python runner 的交付用例 | `tmp/p1g-accept-node.log` |
| Web | mock 和 real 模式的 `tsc -b`、`vite build` 均通过，`oxlint` 通过 | `tmp/p1g-web-real-build.log`、`tmp/p1g-accept-web-build.log`、`tmp/p1g-accept-web-lint.log` |

**浏览器验收。** 模型输出是脚本化剧本。Edge 通过 Vite 同源代理连接本地 Gateway，分别批准 `write_file` 和 `patch_file`，审批中途刷新后可继续。样例仓库的分支 `puffin/run_20261119-225624-495060` 从 `a6dec3a` 前进到 `1dc1a9f`。界面和 `git diff --numstat` 一致，`README.md` 为 +1/−1，`hello.txt` 为 +1/−0。另一次 run 拒绝了两项操作，两个文件均未改动。超时用例在 20.123 秒记为 `timed_out`。取消结束了正在睡眠的 Python 孙进程。`local/other` 被服务端以 403 拦截。重启后四个 run 的步骤、审批、变更和终态均与重启前一致。diff 页在 1440、1024、375 像素宽度下均无横向溢出。三条离线剧本均从界面发起并运行到原有结局，浏览器未发 `/api` 请求。

剧本、截图、`browser.log`、`mock.log` 和 `acceptance.json` 在 `tmp/p1g-demo/`。样例仓库是 `sample-final/`，本次网关工件在 `home-final/`。这些是本机验收材料，Git 忽略该目录。

### 给 P1-R、P1-V 的接口

- **HTTP。** `GET /api/state` 返回 `{repos, runs, allowlist}`。`POST /api/runs` 接收 `repoId`、`task`、可选的 `base`、`approvalMode`、`publish`，在 runner 发出 `run_started` 后返回 `201 {id}`。`POST /api/approvals/:id` 接收 `{approve: boolean}`。`POST /api/runs/:id/cancel` 取消运行。修改请求要求 `X-Puffin-Client: web`。参数错误返回 400，白名单或 Host 拦截返回 403，找不到记录返回 404，重复决定或无法控制的运行返回 409，错误体为 `{error}`。项目路径及 `runnerArgs` 来自本地配置，任务文本在参数列表的 `--` 后传入。
- **SSE。** 连接 `GET /api/events` 后先收 `state` 完整快照，随后每个 `run` 事件携带完整 Run，按 id 替换。断线重连再次收到完整快照。服务端每 15 秒发送 ping 注释，每 250 毫秒读取 trace 的完整行，结束时补读最后几行。
- **运行状态。** 创建子进程后为 `queued`，收到 `run_started` 转 `running`，待决审批为 `awaiting_approval`。收到 `run_finished` 后依次判断下表。runner 报错或在完成前退出记 `failed`，记录错误原因。主动取消记 `cancelled`，保留 worktree。`publish` 原样记录，P1-G 交付本地结果。`changes` 取自 `change_summary`，终态写入 `finishedAt`、`finalAnswer`。

| 首个满足的条件 | 状态及交付说明 |
|---|---|
| 缺少摘要或摘要为 `null` | `failed`，提示 runner 没有返回变更摘要 |
| 摘要有 `commit_error` | `failed`，说明提交错误和改动所在 worktree。runner 未完成时附 `stop_reason`。`changed_files` 为空，`manualCommands` 提供 `git -C "<worktree_path>" status` |
| runner 状态非 `completed` | `failed`，展示 `stop_reason` 和已有提交的变更 |
| 有 `head_sha` | `delivered_local`，展示本地提交及 diff |
| 其余已完成运行 | `delivered_local`，明确说明没有改动、没有提交 |

- **审批。** 记录含 `id`、`runId`、`category`、`title`、`detail`、`requestedAt`、`timeoutSec`、`status` 和决定后的 `decidedAt`，时间戳单位为毫秒。本阶段类别为 `tool`。写一行 `y` 或 `n` 驱动持有 stdin 的 runner。超时发送 `n` 并保持 `timed_out`。拒绝阻止当前工具执行，模型仍能继续处理任务。终止整个 run 用取消接口。
- **前端契约。** `Repo.host` 接受 `local` 和 `github.com`，`Repo.path`、`Repo.profile`、`Run.finalAnswer` 为可选字段。`create` 返回 Promise。后续阶段可以沿用完整 Run 快照和审批记录，分别接入 `publish` 或 `plan`。

### 后续与验证范围

- 多用户、鉴权和执行隔离留待开放给本机之外的用户前处理。本阶段的部署边界是回环地址、严格 Host、仓库白名单、自定义请求头和同源访问。
- 四阶段 worktree 的网关续跑已在 H-5 完成。Gateway 重启后的存活 runner 控制权和审批通道交接留待后续。当前用 PID 只判断存活，重启后只读跟踪已有 trace/report，不能回写原 stdin 或取消遗留进程。PID 复用时只判断进程存在，无法确认其身份。
- 已在 Windows 验证取消会清理孙进程。未实测 Linux/macOS。POSIX 按进程组取消，`run_shell` 另起会话的子 shell 可能残留。未使用真实模型，未验证远程推送、PR 或多用户部署。
- 早期测试的临时仓库路径曾导致 Git 向上发现 puffin 源仓库，误建两次 worktree。相应分支和 worktree 已清理，记录在 `tmp/p1g-incident/`。最终 pytest 使用源仓库之外的 `--basetemp` 并预检 Git 发现边界。pytest 与网关临时目录的统一检查已在 H-1、H-2 完成。

## 5. P1-R 远程仓库与 PR（3.5h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| R-1 | `puffin/vcs/`：bare 缓存（`--filter=blob:none`）、每个 run 一个 worktree、分支 `puffin/<run_id>`；CLI `--repo` / `--base`，与 `--cwd` 互斥 | 1h | 完成 |
| R-2 | 凭据：网关注入的 GitHub App 会话凭据走 `GIT_ASKPASS`；拒绝把 token 加进 `shell_env_allowlist`；安全用例：模型执行 `env` 看不到 token | 0.5h | 完成 |
| R-3 | `publish` 审批类别；push；`puffin/vcs/github.py` 开草稿 PR（`urllib.request`，固定 `draft: true`） | 1h | 完成 |
| R-4 | PR 正文写入 `pr_body.md`；`change_summary` 增加 remote、branch、pr_url、pr_number、pushed_at；push 或 API 失败记 `delivered_local`，不重试、不 force push | 0.5h | 完成 |
| R-5 | 前端：仓库 URL 输入和 PR 链接卡片接真实数据 | 0.5h | 完成 |

验收：对自有测试仓库执行 `puffin --repo <url> "<任务>" --publish`，远程出现 `puffin/<run_id>` 分支和草稿 PR；
HTTP 层用本地假服务器测，不打真实 API；token 安全用例通过；浏览器内走完「填仓库 URL 和任务 → 批准发布 → 拿到 PR 链接」。

### P1-V 与演示阶段使用的接口（2026-11-20）

- Runner 把 `--repo` 解析成规范的 GitHub HTTPS 地址。首次建缓存时用 `clone --bare --filter=blob:none --revision=refs/heads/<base>`，只取目标基线，避免远端已有的 `puffin/*` 占用本地分支。此组合在 Git for Windows 2.50.1 上实测。每次运行都用显式 refspec 更新 `refs/remotes/origin/<base>`。缓存写入受进程间锁保护。
- 发布要求远程模式、`status == completed`、有 `head_sha`、无 `commit_error`。`ask` 单独请求 `category: publish`，批准后执行。`auto` 还需要 `--publish`。`never`、缺少 token、拒绝和超时都保留本地结果。P1-V 可在这个入口加入验证与同步条件。
- 普通 push 仅允许创建本次运行的分支。仅该命令使用受控的临时 `pre-push` hook，检查远端引用的旧 SHA 和获批的本地 SHA。新分支、同名可快进和同名同 SHA 三种情况均有离线回归。API 每次发布最多调用一次，固定 `draft: true`。push 成功后 API 失败，远端分支保留，报告提供手动命令。
- 远程 run 的报告有顶层 `delivery`。草稿 PR 成功时为 `{"kind":"pr"}`，其余为 `{"kind":"local","reason":...,"manualCommands":[...]}`。UTF-8 的 `pr_body.md` 在 run 目录中，手动命令用 `--body-file` 引用。`change_summary` 中有 `remote`、`branch`，push 成功后有 ISO 时间 `pushed_at`，创建 PR 成功后有 `pr_url` 和 `pr_number`。模型 shell 的 git 没有发布凭据，部分克隆缺少私有对象时可能取不到。
- `run_finished` 的 JSONL 键与 P0 相同。发布 trace 先于 `run_finished`，事件依次对应 `publish_decision`、`branch_pushed`、`pr_created` 或 `publish_failed`（`stage` 为 `push` 或 `api`）。工具与发布审批共用请求、决定、超时处理。
- Gateway 只为注册且在白名单内的远程项目构造 `--repo` 参数。发布审批与步骤显示在 `verify` 阶段。网关从 report 读取 `delivery`，先依次检查摘要缺失、提交错误、运行未完成，再把 `pr` / `local` 映射成 `delivered` / `delivered_local`，把 `pushed_at` 换算成毫秒。历史运行从索引、trace 和 report 恢复。
- 私有仓库能否创建草稿 PR 取决于 GitHub 账号套餐。离线验收覆盖了 API 返回 422 的情况，界面保留错误原文并区分已推送分支和已创建 PR。

### 离线验收与真实 GitHub 验收

模型输出是脚本化剧本，GitHub 是本地假服务器。Edge 中跑通输入地址、批准工具、批准发布和打开草稿 PR 链接。第二次拒绝发布，第三次模拟 API 422。刷新和重启网关后，三次运行的步骤、审批、摘要和交付结果一致。PR 和仅本地交付页面在 1440、1024、375 像素宽度均通过横向溢出检查。默认 mock 的三个剧本全部通过。演示截图、日志和 run ID 见 `tmp/p1r-demo/`。

Windows 11、干净的 PowerShell 7.6.9、Python 3.13。全量 pytest 带 rg 为 **296 passed，0 skipped**（528.06 秒），不带 rg 为 **293 passed，3 skipped**（525.38 秒），只跳过原有的 3 个 rg 用例。两轮均有 6 条既有的弃用警告。日志见 `tmp/p1r-final-with-rg.log` 和 `tmp/p1r-final-without-rg.log`。

Gateway 构建、`node --test`（31 passed，0 skipped）、lint 和 Web 的 TypeScript、Vite 构建、lint 通过。

2026-11-20，在仓库所有者授权的 `laohanhahaha/PaperChat` 上用脚本化模型执行 `--approval auto --publish`。本次只在 `README.md` 末尾追加一行 `puffin 演示`。远端分支 `puffin/run_20261120-032619-ba6c5c`、报告和[草稿 PR #1](https://github.com/laohanhahaha/PaperChat/pull/1) 的 head 均为 `24fb637ddec7ed9eef5aa7fb75b0fd2e439d4929`，验收时 PR 为 open、draft。此次真实发布走 CLI，浏览器流程使用上述本地假服务器。

只读核验脚本在持有令牌的终端完成，退出码为 0。它扫描 `tmp/` 下的普通文件（含终端日志、trace、report 和 PR 正文），检查令牌的 UTF-8、UTF-16 LE/BE 编码及 Git Basic 认证值的 Base64 表示，匹配数为 0。报告位于 `tmp/p1r-demo/real-home/worktrees/run_20261120-032619-ba6c5c/.puffin/runs/run_20261120-032619-ba6c5c/report.json`。

### 后续

- 进程异常终止可能留下缓存锁。超时报告持有者 PID、加锁时间及存活状态已在 H-8 完成。操作者核实后可手动清理。
- 需要支持其他 Git 版本时，先验证部分克隆和 `clone --revision`。本阶段实际验证的是 Windows 上的版本。
- 真实验收脚本把发布输出写入日志，随后的凭据扫描只在结束时打印结果。后续演示可在开始扫描时提示进度，以便区分发布和核验。

## 6. P1-V 计划与验证闭环（6h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| V-1 | 仓库画像：语言、包管理、测试命令（`.puffin/project.json` 优先，否则推断并标 `inferred`）、文档位置、深度 2 目录树；按 `(repo, base_sha)` 缓存 | 1h | 完成 |
| V-2 | 计划阶段：只读工具，JSON 计划写入 `task_state.plan`；`plan` 审批类别 | 1h | 完成 |
| V-3 | 执行阶段：按子任务串行推进，记录每个子任务实际改动的文件；`phase_started` / `phase_finished` 事件；阶段之间 checkpoint，可 `--resume` | 1h | 完成 |
| V-4 | 验证闭环：`test_command` 独立超时（默认 600s），失败输出尾部 200 行交给模型，最多 3 轮；测试数减少或新增 skip 记 `suspicious` | 1h | 完成 |
| V-5 | 同步检查（阻断）：缺测试、缺文档时补齐最多 1 轮，结论写入 `sync_check`，`missing` 时停在本地 commit | 0.5h | 完成 |
| V-6 | 分阶段预算（计划 8 步 / 2048，执行 20 / 4096，修复 10 / 4096）和全 run 总上限；单阶段模式的默认参数不变 | 0.5h | 完成 |
| V-7 | 前端：计划视图、按阶段折叠步骤流、验证与同步检查结果接真实数据 | 1h | 完成 |

验收：预埋一个失败用例，3 轮内修好，PR 正文写明修了几轮；预埋一个修不好的用例，3 轮后停在本地 commit 不 push；
删测试的作弊路径被标为 `suspicious`；只改源码、不补测试也不写理由时停在本地 commit 不 push。

### M1 验收（2026-11-20）

在 Windows 11 的干净 PowerShell 7.6.9 中，用项目 Python 3.13 和指定的 rg 跑全量 pytest。开工基线为 296 passed、0 skipped，502.57 秒。V-0 重构后为 297 passed、0 skipped，460.56 秒。单阶段 trace 回归核对了原版实际写出的 11 个事件及其顺序，包括工具步数耗尽后的最后一次模型请求。

M1 新增共 34 个用例，覆盖上述 trace、模型调用和 token 的累计用量、阶段事件、预算 checkpoint、画像缓存和计划校验及审批。M1 全量为 **330 passed、0 failed、0 skipped，534.01 秒**，含 6 条既有弃用警告。日志在 `tmp/p1v-baseline-pytest.log`、`tmp/p1v-v0-pytest.log` 和 `tmp/p1v-m1-pytest.log`。本阶段将一次模型调用计为一步，读取 provider 用量，缺少用量时按输入输出字符总数除以 4 向上取整，记录 `budget.estimated`。

本地 CLI 演示用了独立 Git 仓库和脚本化模型。计划采用仓库配置的 `python -m pytest -q`。拒绝计划后，报告的 `stop_reason` 为 `plan_rejected`，执行和验证阶段保持 pending，无新提交。记录见 `tmp/p1v-demo/m1/acceptance.json`。

验证按可信仓库的边界设计。Runner 负责冻结命令和基线，文件工具负责保护项目配置。宿主机进程隔离留给设计稿 §11。

### M2 执行与续跑

阶段边界和已完成的子任务会保存 checkpoint。`puffin --resume <run_id>` 复用原 worktree 和 trace，并沿用累计的步数、token 和两项上限。预算耗尽时，CLI 显示已用量和需要提高的参数。`--max-run-steps 6` 表示整个 run 的上限为 6，已用 3 步时还可使用 3 步。只指定一项时，另一项沿用 checkpoint 中的上限。

M2 在 PowerShell 7.6.9 下的全量 pytest 为 **352 passed，0 failed，0 skipped，616.58 秒**。随后新增的同步轮中断续跑用例通过定向回归（13 passed，39.36 秒）。四个 CLI 场景、计划拒绝和预算续跑到草稿 PR 已在本地假服务器验收。模型输出是脚本化剧本，GitHub 是本地假服务器。

### M3 验收（2026-11-20）

Windows 11、PowerShell 7.6.9、项目 Python 3.13.18、Node 24.11.1、npm 11.6.2。带 rg 的最终全量为 **353 passed、0 failed、0 skipped，791.00 秒**，比 P1-R 的 528.06 秒多 262.94 秒。`--durations=20` 中，既有的 benchmark 报告和 memory ablation 分别用了 160.39 和 111.42 秒，P1-V 用时最长的是同步中断续跑（11.77 秒）。日志在 `tmp/p1v-final-serial-with-rg.log`。

不带 rg 的最终全量为 **350 passed、0 failed、3 skipped，425.34 秒**，只跳过 `test_tools.py` 的三个真实 rg 用例。两轮各有 6 条既有弃用警告。两次完整测试各用一个新的仓库外 `--basetemp` 并串行执行。网关 build、lint 通过，`node --test` 为 **40 passed、0 failed、0 skipped，16.31 秒**。Web 的 `tsc -b`、`vite build` 和 `oxlint` 全部通过。日志保存在 `tmp/p1v-final-serial-without-rg.log`、`tmp/p1v-final-gateway-*.log` 和 `tmp/p1v-final-web-*.log`。V-7 提交为 `ea855e0`。

此前一轮用了 800.94 秒，4 个验证用例在发 `verify_round` 时遇到 `KeyError: testsBefore`。按约定暂停并获得确认后，事件改为读取执行前保存的 `baseline.total`。原断言原样通过（4 passed，0.10 秒），上方是修复后的串行全量结果。

### 给演示阶段的接口

- **启用。** CLI 在 `--worktree` 或 `--repo` 后加 `--phases`；不传时保留单阶段行为。网关的受信项目配置默认 `phases: true`，旧剧本可设为 `false`；网页请求不能覆盖它。一次任务只有一个 run_id、一份 trace 和一份 report。画像不调用模型，计划只读；`ask` 模式批准计划后，才跑基线、串行执行子任务。
- **报告。** `profile` 记录仓库画像和测试命令来源；`plan` 保存冻结的 `test_command`、子任务状态和实际 `changedFiles`；`phases` 记录四个阶段及用量。`verification.baseline` 是执行前的独立结果；`rounds[0]` 是所有子任务完成后的首次验证，之后以 `purpose: fix` 或 `sync` 区分修复和同步后复测。`sync_check` 保留 tests/docs 各自的结论、理由和补齐轮数。`budget` 记录累计用量和是否估算。P0 的 stdout `run_finished` 键不变，网关从 report 读取扩展字段。
- **事件。** 同一份 trace 中，`phase_started` / `phase_finished` 给出阶段、状态及预算；`profile_ready`、`plan_ready` 提供画像和计划；`subtask_started` / `subtask_finished` 标记子任务，结束事件带 `changed_files`。`verify_round`、`verification_finished`、`sync_check` 在 worktree 提交和最终 `run_finished` 之前写出。CLI 从 checkpoint 继续时追加 `run_resumed`，不另起一条 trace。网关用现有 SSE 发送更新，刷新或重启后可从工件重建视图。
- **交付。** 正常远程发布除 P1-R 条件外，还要求验证通过且同步检查无 `missing`。验证失败或缺测试/文档 → `delivered_local`，保留报告中的原因和手动命令；测试数减少、新增 skip 或测试 diff 命中规则 → `suspicious`，在 PR 中警告，但不单独阻断。计划拒绝或超时 → `cancelled`，无新提交；总预算用完 → `failed`，提示 CLI 续跑；原有的摘要缺失、提交错误仍优先判定失败。
- **复测。** 修复与同步后复测共用 `max_fix_rounds`。同步只说明理由、未动文件时不再跑测试；同步改了文件但没有轮次可用时，不运行第 4 轮，历史第 3 轮结果保留，最终版本标为未复测、不发布。

### 离线演示证据

模型输出是脚本化剧本，GitHub 是本地假服务器。下表每个场景均分别通过 CLI 和 Edge + Gateway 运行；空远程分支列表与本地假 API 的请求数分别核对，不以界面文案代替发布证据。

| 场景 | CLI 与浏览器结果 | 每次运行的开 PR 请求数 | 浏览器截图（`tmp/p1v-demo/`） |
|---|---|---:|---|
| 可修复 | 第 0 轮失败，修 1 轮后通过；草稿 PR 正文写明轮数 | 1 | `fixed-verify.png` |
| 无法修复 | 3 轮后仍是 `test_calc.py::test_value` 失败；仅本地提交，无远程分支 | 0 | `failed-verify.png` |
| 删掉失败测试 | 标为 `suspicious`，验证页和草稿 PR 正文均有警告 | 1 | `suspicious-verify.png` |
| 只改源码 | 验证通过，但 `sync_check.tests = missing`；仅本地提交，无远程分支 | 0 | `missing-verify.png` |

`tmp/p1v-demo/cli-acceptance.json` 与 `browser-acceptance.json` 可按 run_id 对照 trace、报告和本地假远程。`plan-approval.png` 展示计划审批，`reject.png` 展示拒绝后未提交。另有同一 run 提高预算后 CLI 续跑至交付的记录。Edge 在 1440、1024、375 像素宽度检查了计划、验证、PR 和报告四个页签，未出现横向溢出。浏览器的两份草稿标题和 Markdown 原文与假 API 收到的请求一致，截图见 `fixed-pr.png` 和 `suspicious-pr.png`。重启后比对的五条完整运行记录一致，包括拒绝计划的摘要和审批。`budget.png` 显示了预算耗尽时的 CLI 续跑提示。三条 mock 剧本均正常，未请求 `/api`。

### 后续与边界

- CLI 支持续跑，网关续跑接口和界面按钮已在 H-5 完成。子任务只串行执行，Team 并发按 §10.2 留待后续。
- 测试计数只识别 pytest 风格汇总；其他输出标记 `countsKnown: false`，退出码和超时仍决定是否通过。diff 检查不是宿主机隔离，不应用于不可信仓库。
- 慢用例标记与开发检查脚本已在 H-1 完成。全量 pytest 的 benchmark 和 ablation 用例耗时较长，用 `--durations=20` 保留证据，里程碑验收串行跑，日常改动先定向测试。Windows 的 pytest `--basetemp` 必须使用本仓库**之外**的新目录；否则未初始化 Git 的临时样例可能向上找到开发仓库。前期误建的两个分支及附属 worktree 已按授权清理，运行记录保存在 `tmp/fin/archived-session-reports/`。

## 7. H 收尾加固与网关续跑（3.5h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| H-1 | 测试基线与协议 | 0.75h | 完成 |
| H-2 | 网关测试的临时目录 | 0.25h | 完成 |
| H-3 | 过时文案、脚本导入、弃用警告 | 0.25h | 完成 |
| H-4 | 网关解释器路径 | 0.25h | 完成 |
| H-5 | 网关续跑 | 0.75h | 完成 |
| H-6 | Python lint | 0.25h | 完成 |
| H-7 | worktree 的删除与工件归档 | 0.75h | 完成 |
| H-8 | 缓存锁的持有者信息 | 0.25h | 完成 |

验收时，核对两种 rg 环境下的基线和临时目录增量。在浏览器离线演示预算耗尽、执行取消两条续跑到交付的路径，删除已结束的 worktree 后重启网关仍能查看历史。

### H 开工基线（2026-11-21）

PowerShell 7.6.10、Python 3.13.18。清除子进程继承的 Git 命令行配置后，原先失败或报错的 29 例全部通过（76.64 秒）。带 rg 全量 353 passed、0 failed、0 skipped，502.25 秒，比 P1-V 的 791.00 秒少 288.75 秒。两条超过 20 秒的用例均位于 `tests/test_metrics.py`，分别是 `test_write_benchmark_core_report_marks_resume_safe_metrics`（89.47 秒）和 `test_run_memory_ablation_v2_writes_expected_artifact`（59.72 秒）。日志见 `tmp/h-isolated-20261121-224212-{focused,with-rg}.log`。

不带 rg 全量为 350 passed、3 skipped、0 failed，572.29 秒。三个 skip 全在 `tests/test_tools.py`，与带 rg 结果逐项对应。两轮各有 6 条既有弃用警告。该轮期间还运行了检查入口的故障探针，耗时仅供参考。网关 40 passed，18.30 秒，网关与前端 build 和 lint 均通过。日志见 `tmp/h-isolated-20261121-224212-without-rg.log`、`tmp/h-node-baseline-20261121-230130-*.log`。

此后里程碑运行 `scripts/check.ps1 -Gateway -Web`，带 rg 的全量之后只需补跑不带 rg 的 `tests/test_tools.py`。`-Quick` 供日常开发使用。通过仓库内 TEMP 和临时失败用例分别验证边界检查及失败退出码，证据见 `tmp/h1-unsafe-parent.log` 和 `tmp/h1-exit-check.log`。

### H 第一轮里程碑

H-1、H-2、H-3、H-4、H-6、H-8 已提交。Python 全量 358 passed、0 failed、0 skipped，502.85 秒。不带 rg 的工具测试 33 passed、3 skipped，12.03 秒。网关 41 passed、0 failed、0 skipped，17.15 秒。网关与 Web 构建、lint 全部通过。检查日志在 `tmp/check-20261121-230819-36873e4a/`。H-2 定向验证前后仓库 tmp 子目录均为 394 个。Ruff 报告 192 项存量问题，按 H-6 约定记录为后续清理项目，统计在 `tmp/h6-ruff.log`。

### H 验收场景与接口

| 任务 | 代表用例或证据 | 提交 |
|---|---|---|
| H-1 测试快速与全量入口 | 失败用例退出码及仓库内临时目录预检，见上文 | `5806128` |
| H-2 网关测试临时目录 | `tmp/h2-directory-count.log`，测试前后目录数相同 | `9cce438` |
| H-3 脚本、单阶段文案、UTC 时间戳 | `tmp/h3-focused.log`，32 passed | `a32af94` |
| H-4 跨平台 Python 默认路径 | `tmp/h4-default-python.log`，Windows 与 Linux 路径断言 | `ef03562` |
| H-5 网关续跑 | `tmp/h5-resume-v2.log`，预算耗尽后重启和手动取消两条路径 | `3c25247` |
| H-6 lint 现状 | `tmp/h6-ruff.log`，192 项超出本段清理范围 | `4f48485` |
| H-7 工件归档 | `tmp/h7-cli.log`、`tmp/h7-history.log`，归档字节和重启历史一致 | `7f00197` |
| H-8 缓存锁诊断 | `tmp/h8-locks.log`，3 passed | `0e932ec` |

模型输出是脚本化剧本，GitHub 是本地假服务器。Edge 页面完成了两条续跑路径，分别交付草稿 PR #1 和 #2。`tmp/h-demo/results.json` 保存 run_id。检查点和交付截图见 `tmp/h-demo/{budget,cancel}-{checkpoint,delivered}.png`。另外三条 mock 剧本的截图见 `tmp/h-demo/mock-*.png`，`tmp/h-mock.log` 记录了结果与 API 请求数。

`POST /api/runs/:id/resume` 接收 `maxRunSteps` 和 `maxRunTokens` 两个可选正整数。网关向界面提供 `checkpoint` 和预算耗尽时的 `resumeBudget`，沿用原 run_id 处理 `run_resumed`。`puffin --remove-worktree <run_id>` 归档已结束运行的工件并保留分支。历史索引在网关重启时切换到归档路径。

现有网关测试残留清单为 368 个目录、11,969,017 字节，包含开工基线的旧版夹具留下的 30 个目录。明细口径见 `tmp/h-dir-inventory.log`。本阶段仅实测 Windows 运行环境，Linux 默认解释器路径由纯函数用例覆盖。Ruff 的 192 项存量问题留待后续。

最终验收在 Windows 11、PowerShell 7.6.10、Python 3.13.18、Node 24.11.1 下完成。带 rg 的全量 363 passed、0 failed、0 skipped，455.71 秒，比开工基线少 46.54 秒。不带 rg 的工具测试 33 passed、3 skipped，12.15 秒。网关 44 passed、0 failed、0 skipped，24.94 秒。网关与 Web 构建和 lint 全部通过。日志位于 `tmp/check-20261121-233037-7e71f933/`。新工件凭据扫描记录在 `tmp/h-final-audit.log`（files 1253 matches 0）。从 22:30 首次开工基线到 23:39 完成验收，墙钟约 69 分钟，含暂停及重测。

## 8. M 真实模型验收与评测（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| M-1 | 冒烟 | 0.5h | 完成 |
| M-2 | 修问题（评测驱动） | 0.75h | 完成 |
| M-3 | 真实模型评测集 | 1.5h | 完成，Pro 10 次、Flash 8 次 |
| M-4 | 网关和浏览器里的真实模型 | 0.75h | 完成 |
| M-5 | （可选）真实 GitHub | 另议（可选） | 本轮跳过 |
| M-6 | 文档 | 0.5h | 完成 |

验收时，在 calc 样例走完四阶段，归档 6 个任务各 3 次的结果（缩减规模须确认）。保留浏览器工件，每次真实调用后扫描密钥并核对累计 token。

### 真实模型问题记录

| 现象与依据 | 回归用例 | 修复提交 | 真实复测 |
|---|---|---|---|
| Pro 首次运行 calc 时，画像耗时 6 ms。计划阶段调用 8 次，消耗 6,036 token 后返回 `plan_invalid`。Trace 第 26 行记录了格式重试，checkpoint 中有三次「必填文本为空」。工件仅能定位到字段校验环节。 | `test_plan_repair_names_the_missing_field_and_shows_valid_shape` | `616417d` 在阶段提示中给出完整 JSON 示例，在校验错误中标明字段路径。17 项计划回归通过。 | `run_20261122-004441-4a8b91` 走完四阶段，14 步、11,405 token。修复 `calc.py` 并新增两个测试，3 项通过，测试同步为 `updated`。 |

首次运行使用提交 `662c3af`，复测使用 `616417d`。两次合计 17,441 个 provider 报告的 token，凭据扫描均为 0。逐阶段耗时和原始工件索引见 `tmp/m-real/smoke.md`，脚本化回归首次失败的日志见 `tmp/m-real/regression-before.log`。

### 批量评测与浏览器验收

提交 `99ce9f5` 包含六项样例和评测入口。8 项定向用例通过，覆盖样例基线、脚本化 Python 与 Node run、预算、断点续写及凭据扫描。已归档的 10 次真实评测共 158,403 个 provider token，7 次满足自动交付条件。首轮矛盾任务改写了原测试断言，人工核对发现一次漏报。第二轮第四题收到 HTTP 402，计划的 18 次还剩 8 次。详见 `benchmarks/results/real-2026-11-22/`。

浏览器 run `run_20261122-114914-88f532` 在 Edge 完成计划、验证与发布审批，DeepSeek 报告 8,964 token，本地假 GitHub 收到一条草稿 PR 请求。截图、trace、report 与零匹配凭据扫描见 `tmp/m-demo/browser-f1HjAG/`。未执行可选的真实 GitHub 写入。

M 阶段切换模型前的全量回归通过，pytest 372 passed（507.95 秒），无 rg 工具测试 33 passed、3 skipped，网关 44 passed。网关与 Web 构建和 lint 均通过。日志在 `tmp/check-20261122-115724-b105c74e/`。Flash 通过第三方网关的 Responses 接口接入，结果归入独立目录。八条 Flash 终态记录均与原始报告匹配，合计 247,948 个 provider token，7 次自动交付。人工复核发现两轮 `py-conflict` 的实现仍返回 `OPEN`，第三轮 `py-docs-api` 只改了文档。详见 `benchmarks/results/real-2026-11-22-flash/review.md`。

M-3 的六题各三轮共归档 18 次，其中包含 Pro 返回 HTTP 402 的一次。两个批次合计 406,351 个 provider token；加上两次冒烟和浏览器验收，已记录用量共 432,756 token。中断时尚未形成报告的请求用量未知。Flash 的四次续跑从 16:06 至 16:30 左右，约 25 分钟。收尾时八份 Flash 报告与日志凭据扫描匹配数为 0。

Windows 全量回归 383 passed、0 failed、0 skipped，396.17 秒；无 rg 工具测试 33 passed、3 skipped，11.94 秒。网关 45 passed，网关与 Web 的构建和 lint 全部通过。日志 `tmp/check-20261122-161607-91408dfb/`。D 阶段可引用两个模型各自的汇总、交付定义和人工复核记录。后续改进应覆盖「验证通过但需求仍未实现」的检测。

## 9. D 演示与文档（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| D-1 | 一键 demo 脚本：干净机器 clone 后一条命令起全链路 | 1h | 已通过干净 clone 自检 |
| D-2 | Mermaid 架构图、README 更新 | 0.5h | 已完成并提交 |
| D-3 | benchmark 结果表（来自真实工件，不用 mock 数字） | 1h | 已完成并提交 |
| D-4 | 60 秒内的完整链路录屏和截图 | 0.5h | 已完成并提交 |
| D-5 | review pack 与对外口径 | 1h | 已完成并提交 |

验收时，在干净 clone 用一条命令通过离线自检，确认导入该 clone 的 puffin。在 Edge 走完四个场景和拒绝计划路径，核对 README 数字、截图和录屏。

2026-11-22，D-1 对应 `f02cd06`。项目 venv 启动仓库外干净 clone，从 clone 的 `puffin/__init__.py` 导入 runner。fixed 和 suspicious 各创建一条本地草稿 PR，后者正文含警告。failed 和 missing 只交付到本地。日志为 `tmp/d1-clean-clone.log`。首次清理遇到 Windows Git 只读对象，修复后普通自检和干净 clone 自检均以 0 退出。临时 clone 的清理操作被本机策略拦截，目录记录在 `tmp/d1-clone.txt`。

D-3 `0c3ff32` 重跑四组实验。D-4 `953d5bf` 归档九张截图，原始视频 `tmp/d-demo/workflow.webm` 长 11.8 秒。Edge 验收四类交付、拒绝计划和预算耗尽后的续跑卡，结果在 `tmp/d-demo/browser-results.json`。D-2、D-5 的文档与审阅入口见 `e8809d0`、`39a9455`。后续可在发布时核实 GitHub Mermaid 渲染。D 阶段第一次全量回归暴露了审阅指南原有英文索引缺失，以及强制 UTF-8 环境下 Windows OEM 编码标记的差异。补回章节标题并恢复常规测试环境后，两项定向测试通过；整套复测见 `tmp/d-full-retry.log`。

D 收尾回归在 Windows 11、PowerShell 7、Python 3.13 下通过。带 rg 的全量 378 passed、0 failed、0 skipped，491.91 秒。无 rg 工具测试 33 passed、3 skipped，12.35 秒。网关 45 passed、0 failed、0 skipped，网关和 Web 的构建与 lint 全部通过。原始记录 `tmp/check-20261122-123318-f1b55350/`。独立评测入口随后补充了 Flash 协议用例，四项相关定向测试通过。前端 mock 的三个剧本均已通过，运行期间对 `/api` 的请求数为 0，见 `tmp/d-demo/mock.log`。D-3、D-5 已同步 M 阶段最终结果。验收 clone 的 origin 已核对为本仓库，HEAD 为 `a11fb8b`，已跟踪文件干净。目录清理待完成，位置见 `tmp/d1-clone.txt`。

## 10. PUB 公开发布准备（2h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| PUB-1 | 公开前审计 | 0.75h | 已复核测试夹具与示例命中项，见 `tmp/pub/audit.md` |
| PUB-2 | 许可证 | 0.25h | 完成，选择暂不添加，README 已说明 |
| PUB-3 | CI | 0.5h | 配置已通过本地结构检查，线上待验证 |
| PUB-4 | Linux 和 Python 3.10 兼容 | 0.5h | Linux 两版快速测试、3.13 全量均通过 |
| PUB-5 | 推送 | 另议（可选） | 本轮未推送 |

在 `f194e25` 复核所有本地引用的 1,223 个可达对象、全历史补丁和 270 个已跟踪文件。当前环境的 7 个不同凭据精确匹配为 0。15 个模式候选均来自测试夹具、示例或注释。历史提交和后续提交沿用 `puffin-dev <dev@puffin.local>`，保留公开草稿 PR 的署名，便于核验 P1-R。当前选择暂不添加许可证，包元数据沿用现状。实际推送前需指定目标仓库并按待发布提交复扫，推送后再记录首次绿色 CI 和核对 Mermaid 渲染。

当前仓库仅在本地。CI 在 push 和 pull request 时运行，使用只读权限。Windows、Ubuntu 分别覆盖 Python 3.10 和 3.13 的快速测试，Ubuntu 另跑 3.13 全量测试、网关与 Web 检查。本地已解析工作流并核对触发器、矩阵和网关解释器。Docker Linux 引擎已启动。提交 `4d88097` 在禁用网络的容器中完成复测。Python 3.10.22 快速测试 369 passed、11 skipped、2 deselected，34.36 秒。Python 3.13.18 快速测试结果相同，31.83 秒。3.13 全量 371 passed、11 skipped，38.40 秒。11 项跳过均为 Windows 专用用例。日志在 `tmp/pub/linux-310-4d88097.log`、`tmp/pub/linux-313-fast-4d88097.log` 和 `tmp/pub/linux-313-4d88097.log`。

Linux 初测暴露了旧 Git 缺少 `clone --revision`、仅适用 cmd 的验证命令、会话时间戳并列时排序不稳定，以及同秒等长编辑复用旧 Python 字节码的问题。远程缓存现在通过显式 refspec 只抓取基线，成功后才安装。每一轮验证使用独立的 Python 字节码缓存。

Windows 收尾回归中，带 rg 的全量测试 382 passed，耗时 721.35 秒。上一轮为 491.91 秒，本轮增加 46.6%。无 rg 的工具测试 33 passed、3 skipped，耗时 13.11 秒。网关测试 45 passed，网关和 Web 的构建与 lint 全部通过。日志在 `tmp/check-20261122-152616-cad2c18f/`。

2026-11-22，默认 DeepSeek 测试受本机配置干扰，失败日志经原地脱敏，用户已更换密钥。`74bcbc7` 在离线检查进程和直接运行 pytest 的入口隔离继承的凭据与模型配置。保留原断言，用假密钥、模型和提供方覆盖复测通过。Windows 带 rg 全量 383 passed，535.96 秒，相比上次绿色基线 396.17 秒增加 35.3%。无 rg 工具测试 33 passed、3 skipped，12.49 秒。网关 45 passed，网关与 Web 构建、lint 均通过。七份日志位于 `tmp/check-20261122-195132-40d44d73/`，凭据精确匹配为 0。对该提交的 1,235 个可达对象、历史补丁和已跟踪文件复扫，当前环境可用的 7 个凭据精确匹配为 0，15 个模式候选仍来自原夹具与示例。后续阶段可沿用同一离线检查入口。

## 11. RV PR 评审回合（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| RV-1 | 入口与约束 | 0.5h | 完成（`4cbf08b`） |
| RV-2 | 读评审意见（`puffin\vcs\github.py`） | 0.5h | 完成 |
| RV-3 | 回合的工作区和阶段 | 1h | 完成（`4cbf08b`） |
| RV-4 | 快进推送（安全关键） | 0.75h | 完成（`9afea28`、`4cbf08b`） |
| RV-5 | 网关与前端 | 0.75h | 完成（`42a482c`） |
| RV-6 | 假 GitHub | 0.5h | 完成 |

M1 在 `9afea28` 完成基础接口回归。评审读取、作者与时间过滤、分页和假 GitHub 见 `6f79c0b`。快进推送使用本地 file 远程验收。Windows 带 rg 全量 396 passed，558.05 秒，无 rg 工具测试 33 passed、3 skipped，12.68 秒。网关 45 passed，网关和 Web 构建与 lint 通过。七份日志凭据匹配为 0，见 `tmp/check-20261122-200437-d0b804be/`。RV-4 的汇总评论与四阶段交付在 M2 接入。

CLI 已用 `tests/p1r/test_review_cli.py` 验收首轮草稿 PR、两条评审意见、同分支追加一个提交和一条汇总评论。再次发起回合返回 `no_new_feedback`。模型为分段剧本，远端为本地 Git 和假 GitHub。

浏览器从根 PR 卡片发起回合，在原分支追加一个提交，假 GitHub 收到一条评论。第二轮返回 `no_new_feedback`。`tmp/rv-demo/` 中的 `git.json`、`round-result.json`、`empty-result.json` 和 `04-history.png` 分别记录分支、两轮结果和界面。`test_follow_up_push.py` 以本地 Git 远程覆盖旧 head 被移动和非快进两个拒绝场景，并核对拒绝后远程引用的 SHA。网关端到端用例覆盖重启后恢复回合历史。真实 GitHub 评审回合为可选项，本次验收使用离线夹具。

2026-11-22 在 Windows、PowerShell 7、项目 venv 对 `42a482c` 完整复测。带 rg 的 pytest 408 passed、0 failed、0 skipped，823.71 秒。无 rg 的工具测试 33 passed、3 skipped，13.35 秒。网关 47 passed、0 skipped，34.64 秒。网关和 Web 的 build、lint 均通过。七份日志在 `tmp/check-20261122-220335-a0fbc593/`，连同 13 份浏览器工件扫描当前环境凭据及常见密钥格式，匹配数为 0。此前 17% 中断的一轮保留原日志，计时取恢复后的完整运行。

后续阶段可从 `POST /api/runs/:id/follow-up` 或 `--follow-up <root_run_id>` 发起回合。结果通过 `followUpOf`、`round`、`rounds` 和 `delivery.kind=pr_update` 读取。trace 记录 `follow_up_feedback`、`branch_updated` 和 `pr_commented`。

后续跟踪全量耗时。相较开工 383 项、535.96 秒，本轮新增 25 项、耗时增加 53.7%，越过 50% 提示线。原有 benchmark 和 memory ablation 分别由 90.25、58.31 秒升至 126.32、81.86 秒，新增 CLI 回合用例耗时 38.64 秒。原因待同机复测。阶段墙钟跨度约 2 小时 17 分（20:02 上一阶段提交至约 22:19 完整检查结束，含断盘及等待恢复）。

## 12. P1-S 执行隔离（5h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| S-1 | 执行器接缝 | 0.75h | 完成 |
| S-2 | DockerExecutor | 1.5h | 执行器验收通过 |
| S-3 | CLI 与 report | 0.75h | 完成（`e7b9fc3`） |
| S-4 | 网关与前端 | 0.5h | 完成（`aee698b`） |
| S-5 | 测试替身 | 0.75h | 执行器测试通过 |
| S-6 | 演示与文档 | 0.75h | 四场景与截图已验收 |

S-1 重构后全量测试 410 passed、0 skipped，563.59 秒。无 rg 的工具测试 33 passed、3 skipped。日志在 `tmp/check-20261122-222359-c629e174/`。开工基线为 RV 的 408 项全量测试。Docker Desktop 29.6.1 的 Linux 引擎已在 F 盘与系统临时目录通过真实绑定挂载测试，`python:3.13-slim` 内的 uid 1000 写入后，宿主机读回了相同内容。

M1 在 Python 镜像上验证了命令、网络、挂载和清理。默认全量 418 passed、2 skipped，560.85 秒。无 rg 工具测试 33 passed、3 skipped，12.00 秒。启用真实 Docker 的执行器定向测试 10 passed，14.07 秒。日志在 `tmp/check-20261122-223457-967973d4/` 和 `tmp/p1s-docker-69c366eb9f96402e907df4e9dc01852e.log`。

通过真实网关启动四阶段 CLI，本地 Git 远程和假 GitHub 负责交付，模型使用脚本。以下耗时从 HTTP 创建请求到读到终态，每种模式各一次，单位为秒。

| 场景 | 验证与交付 | 宿主机 | Docker |
|---|---|---:|---:|
| fixed | 测试通过，草稿 PR | 6.53 | 12.38 |
| failed | 测试失败，本地提交 | 5.57 | 7.03 |
| suspicious | 测试通过，草稿 PR 带测试变更警告 | 5.78 | 6.86 |
| missing | 测试通过，缺少同步更新，仅本地提交 | 4.28 | 5.58 |

原始毫秒值、运行 ID、报告中的 `sandbox_detail` 和浏览器隔离标识截图位于 `tmp/p1s-demo/`。续跑用例覆盖预算耗尽后销毁容器并在同一 worktree 重建。CLI `--sandbox docker`、项目的 `sandbox` 字段以及 `PUFFIN_REQUIRE_SANDBOX=1` 可供 EV 使用。

2026-11-22 收尾。在 Windows 上显式开启 Docker 集成，全量 424 passed、0 skipped，552.09 秒。网关 48 passed，30.54 秒，网关与 Web 的 build、lint 全部通过。关闭 Docker 集成后 422 passed、2 skipped，579.89 秒。两轮无 rg 工具测试均为 33 passed、3 skipped，耗时分别为 12.09、12.50 秒。相比开工 823.71 秒，两轮全量均在更短时间内结束。日志在 `tmp/check-20261122-225414-8b6e4760/` 和 `tmp/check-20261122-230424-2c22de18/`，连同演示目录共 16 个文件的凭据匹配数为 0。

阶段墙钟约 56 分钟，含实机验收和两轮全量检查。真实容器验收使用 Python 镜像。Node 项目的默认镜像选择由单元测试覆盖。后续关注网关强制终止 runner 进程或机器掉电后的容器回收，当前用例验证正常退出、应用异常、预算耗尽和命令超时的清理。

## 13. EV 事件触发（3h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| EV-1 | 触发源与授权 | 0.5h | 作者、协作者身份、标签及去重策略已测试 |
| EV-2 | 轮询（网关新增 `triggers` 模块，TypeScript） | 0.75h | 离线通过 |
| EV-3 | 启动与回复 | 0.75h | 离线通过 |
| EV-4 | 界面 | 0.5h | 浏览器验收通过 |
| EV-5 | 假 GitHub | 0.5h | issue 列表、事件、评论、条件请求及限流已测试 |

网关 HTTP、授权策略和项目级持久化去重的 4 项定向测试通过。假 GitHub 的 issue feed 与既有 CLI 评审回合共 2 项通过。开工基线取 P1-S 的 422 passed、2 skipped 和网关 48 passed。网关重启用例恢复了最近的 run，并在下一轮忽略已处理评论。真实 runner 和 Docker 配合脚本化模型、本地 Git 远程、假 GitHub 完成三种触发。标签和 issue 评论各交付一个草稿 PR，PR 评论在原分支交付 `pr_update`。首个草稿 PR 正文含 `Refs #7`。运行 ID、来源和三张浏览器截图见 `tmp/ev-demo/`。可选的真实 GitHub 验收留作后续。

Windows 全量 426 passed、2 skipped，619.34 秒。相较阶段开工增加 4 项通过、39.45 秒。无 rg 的工具测试 33 passed、3 skipped，12.56 秒。网关 53 passed，38.29 秒，网关与 Web 均通过构建和 lint。七份检查日志在 `tmp/check-20261122-233255-704247f3/`，日志和演示共 14 个文件的凭据匹配数为 0。阶段墙钟约 30 分钟。后续可从 `Run.trigger` 获取来源。事件通过持久化登记防止重复启动；登记完成到 runner 成功启动之间发生故障时，需人工核对该事件。

## 14. P2 Team 并发（6h）

| 编号 | 实现与代表用例 | 提交 | 状态 |
|---|---|---|---|
| T-1、T-2 | 计划依赖、任务类型和批次。Windows 路径大小写冲突分批处理 | `834b228` | 已验收 |
| T-3 | 受控子入口、独立分支、工件与预算。三个调查任务并发创建工作树 | `d4285b9` | 已验收 |
| T-4、T-5 | 按计划顺序合并，冲突时串行重做。中断批次换序号重做并记录旧子运行 | `d056870` | 已验收 |
| T-6、T-7 | 网关跟读子 trace、重启回放、父子取消、前端泳道、分段脚本和延迟 | `2f9c356` | 已验收 |

**2026-11-23 离线验收。** Windows 本地 Python 全量 443 passed、2 skipped，653.90 秒。跳过的是需要显式开启的真实 Docker 测试。移除 rg 后工具测试 33 passed、3 skipped，12.20 秒。EV 基线为 426 passed、2 skipped，619.34 秒。网关最终 56 项通过，39.37 秒，网关、Web 构建和 lint 通过。日志见 `tmp/check-20261123-182849-ea260954/` 和 `tmp/p2-demo/gateway-verified.log`。开发跨两次在线工作时段，现有记录只支持逐次验收耗时。

真实 runner 配合脚本化模型、临时 Git 仓库和本地假 GitHub，验证了三项调查并行、两个修改合并后执行依赖任务并生成三提交草稿 PR，以及冲突 abort 后在父运行重做。假 Docker 覆盖父子隔离设置。固定每次脚本返回延迟 1000 ms，同一双调查任务串行 8.808 秒，Team 2 为 8.997 秒，各运行一次。原始记录在 `tmp/p2-demo/results.json`。浏览器连接本地网关，交互截图在 `tmp/p2-demo/lanes.png`、`child-steps.png`、`conflict.png`。

**给后续阶段的接口。** CLI `--team 2..4`，脚本化 provider `--script-delay-ms`，计划的 `kind`、`depends_on`，父 report 的 `team`、`budget.children`，子 report 的 `parent_run_id`、`subtask_id`，网关子 Run 的 `parentId`、`subtaskId`。统计全局 token 时应按父运行去重。工作树归档后可从 `archive/<child_id>/runs/` 回放原始 trace。

**后续。** 并行开销和模型等待时长有关，真实模型、真实 Docker 的 Team 耗时仍待实测。此次验收使用本地凭据扫描，命中数为 0。

## 15. P4 Skills 与观测（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| K-1 | 格式与来源 | 0.5h | 完成 |
| K-2 | 注入方式（渐进披露） | 0.75h | 完成 |
| K-3 | 安全 | 0.5h | 完成 |
| K-4 | 记录与示例 | 0.25h | 完成 |
| O-1 | 指标（网关新增 `observability` 模块） | 0.75h | 完成 |
| O-2 | 模型调用耗时 | 0.5h | 完成 |
| O-3 | 界面 | 0.75h | 完成 |

2026-11-23 离线验收。K-1 至 K-4 在 `851d890`，O-1 和 O-2 在 `efb286f`，O-3 在 `09ab49c`。最终提交全量 pytest 451 passed、2 项真实 Docker 测试按配置跳过，650.15 秒。P2 基线为 443 passed、653.90 秒。无 rg 的工具测试 33 passed、3 skipped，12.67 秒。网关 60 passed，35.73 秒。网关与 Web 构建和 lint 全部通过。七份日志在 `tmp/check-20261123-194640-4dd21eaa/`。

计划阶段读取一次 `pytest-style` 后耗尽预算，续跑交付并在 report 保留加载记录。观测页连接本地网关，10 个脚本化父 run 的步数、token 和修复轮数逐份与 report 对账。3 次通过全部检查，3 次同步缺失，2 次验证失败，2 次预算耗尽。页面交付率为 30%，token 中位数为 4683.5。三种宽度及深浅配色的截图、对应报告和核对表放在 `tmp/p4-demo/`。3 条 mock 剧本通过。凭据扫描命中 0。

后续阶段可用重复的 `--skill` 和本地项目 `skills` 配置，以及只读 `GET /api/metrics`、`GET /api/runs/:id/metrics` 接口。观测页按父运行汇总，单个子运行保留独立指标。此次使用脚本化 provider，token 包含 runner 的估算值。开发跨两个接续时段，工时仅有分次验收记录。

## 16. P3 Workflow（4h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| W-1 | 定义（可信、只在本机） | 0.5h | 完成 |
| W-2 | 模板（有界） | 0.5h | 完成 |
| W-3 | 实例与持久化（网关新增 `workflows` 模块） | 1.5h | 完成 |
| W-4 | 接口 | 0.75h | 完成 |
| W-5 | 界面 | 0.75h | 完成 |

W-1、W-2 的定义与模板在 `e651e3b`，W-3 实例与恢复在 `f59bf67`，W-4、W-5 接口与界面在 `20066d7`。2026-11-23 全量 pytest 451 passed、2 项真实 Docker 测试跳过，616.53 秒。无 rg 的工具测试 33 passed、3 skipped，12.74 秒。网关 64 passed，39.50 秒。网关和 Web 构建、lint 通过。P4 基线为 451 项 Python 和 60 项网关测试通过。日志在 `tmp/check-20261123-201220-cff4f682/`。

浏览器连接本地网关与脚本化 runner，启动 `fix-and-review`。流程在草稿 PR 建立后等待人工批准，重启网关能恢复等待中的审批。批准后第二个 run 快进同一分支，假 GitHub 收到一条回合评论。三个宽度的截图和提交 SHA 在 `tmp/p3-demo/`。三条旧 mock 剧本与新流程剧本通过。凭据扫描命中 0。

后续阶段可从 `run.workflow` 回溯实例与节点，通过只读定义列表查看加载错误。工作流用 `workflow` SSE 事件通知界面，定义变更在网关重启后生效。演示采用本地 Git 远端与回环 API。

## 17. GL GitLab MR（3h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| GL-1 | 仓库标识 | 0.5h | 完成 |
| GL-2 | 凭据 | 0.5h | 完成 |
| GL-3 | 开 MR（新文件 `puffin\vcs\gitlab.py`） | 0.75h | 完成 |
| GL-4 | report、trace 与网关 | 0.75h | 完成 |
| GL-5 | 假 GitLab | 0.5h | 完成 |

2026-11-23，GL-1 `fb78c85` 保留原有 GitHub 行为，GL-2、3、5 `d082448` 隔离凭据并验证多级项目路径，GL-4 `8a5c134` 接入白名单、报告和网页。CLI 和浏览器均通过本地 Git 远端与回环假 GitLab 验收。浏览器显示 MR !9，请求路径编码和草稿标题见 `tmp/gl-demo/result.json`。三条原有 mock 剧本均通过，无 API 请求。真实 GitLab 发布未执行。凭据扫描命中 0。

相对 P3，pytest 通过数从 451 增到 470，2 项 Docker 集成测试按配置跳过，耗时 734.69 秒。无 rg 工具测试 33 passed、3 skipped，12.11 秒。网关从 64 增到 66 passed，34.40 秒，网关和 Web 均通过构建和 lint。七份日志在 `tmp/check-20261123-204348-89c8f584/`。后续沿用 `pr_url`、`pr_number` 和交付字段，按 `provider` 区分 PR 与 MR。GitLab 的评审回合与事件触发在本阶段范围外。

## 18. FIN 终版材料（2h）

| 编号 | 任务 | 预估 | 状态 |
|---|---|---|---|
| F-1 | README 与架构图 | 0.5h | 完成 |
| F-2 | 数字与口径 | 0.25h | 完成 |
| F-3 | 截图与录屏 | 0.5h | 完成 |
| F-4 | review pack | 0.25h | 完成 |
| F-5 | 最终检查 | 0.5h | 完成 |
| F-6 | （可选）本地标签 | 另议（可选） | 本次未打 |

2026-11-23。F-1 `e461453` 更新个人用户的启动入口、组件图、时序图和隔离说明。F-3 `a479d33` 刷新九张基础截图，增加七张带数据来源的阶段截图。归档的 19 张图片每张均小于 300 KB。`tmp/fin-demo/workflow.webm` 保存 10.24 秒的离线交付录屏。F-2、F-4 `bf13933` 补全可引用数字与审阅指南的证据索引。Pro、Flash 的用量按原始报告列出，费用缺少账单依据。

F-5 全量在 Windows、项目 venv 与临时 PUFFIN_HOME 中执行。功能代码基线为 `8a5c134`，FIN 复跑开始时为 `e461453`。带 rg 的 pytest 470 passed、0 failed、2 项实机 Docker 测试按配置跳过，614.56 秒。无 rg 工具测试 33 passed、3 skipped，12.21 秒。网关 66 passed，33.97 秒。网关、前端均通过构建和 lint，七项检查退出码均为 0。日志见 `tmp/check-20261123-210420-3e01122a/`。与 GL 基线的通过数和跳过数一致。

从系统临时目录的干净 clone 按 README 安装依赖并执行自检，npm 仅使用本机缓存。四种结果与草稿请求数均符合预期。另从默认浏览器入口完成计划、工具和发布审批，收到本地草稿 PR。记录在 `tmp/fin/clone-check.md`。五项数字核对见 `tmp/fin/spot-check.json`。PUB 后的历史与新验收工件已审计，当前环境凭据精确匹配命中 0。用户终端的多编码复核脚本为 `tmp/fin/exact.py`。扫描说明见 `tmp/fin/audit.md`。

本机残留清单见 `tmp/fin/residue.json`，包含临时 clone、测试工作树和 bare 缓存、测试 home、依赖和浏览器缓存。Docker Desktop 本地 daemon 离线，容器和镜像存量未知。主仓库只有 main 工作树，根目录的运行时数据均受忽略规则保护。三份已跟踪的 `.puffin/project.json` 是基准任务的项目配置。验收保留本地工件、临时目录和现有标签状态。FIN 从界面采集到最终回归约 16 分钟。

## 路线图

收尾加固与网关续跑见 §7 H，真实模型验收与评测见 §8 M，演示与文档见 §9 D，公开发布准备见 §10 PUB。PR 评审回合见 §11 RV，执行隔离见 §12 P1-S，事件触发见 §13 EV，Team 并发见 §14 P2。Skills 与观测见 §15 P4，Workflow见 §16 P3，GitLab MR见 §17 GL，终版材料见 §18 FIN。

仍在范围之外的项目包括 webhook 公网入口、多租户、鉴权和计费、自动合并、fork 流程、拖拽式编排器、用 TypeScript 重写核心、自建向量库。

## 不在计划内的改动

Windows 兼容（已审阅并合入）：`shell_env` 在 Windows 上补上 `SYSTEMROOT`、`COMSPEC`、`PATHEXT`、`WINDIR`；
evaluator 在 Windows 上把 `python3 -c '...'` 形式的 verifier 改成不经 shell 执行；`_git_value` 和 `WorkspaceContext.build`
按 UTF-8 解码 git 输出（中文 Windows 默认按 GBK 解码，中文提交说明会静默丢失）。Windows 上 `pytest` 147 个用例全部通过。

安全修复（已合入）：`search` 工具把模型给的 pattern 原样作为 rg 的位置参数。`search` 不需要审批，pattern 写成
`--pre=<程序>` 时 rg 会把它当选项，对每个被搜索的文件执行该程序。Linux、macOS 和 Windows 都受影响。
现在 pattern 用 `-e` 传入，路径前加 `--`，并加 `--no-config` 防止配置文件注入选项。用例里用真实 rg 复现过程序被执行。

### GitHub App 账户连接（2026-11-24）

设备授权、自动续期、安装仓库同步和 Web 仓库选择已接入。GitHub 远程运行、评审回合和事件轮询都要求有效的 GitHub App 会话和安装范围内的仓库。退出后需要重新连接。应用只需 Contents、Pull requests、Issues 读写和 Metadata 只读，Administration 关闭。应用注册、安装和启动命令见 [README](../../README.md#连接自己的-github-仓库)。

离线回归通过回环假服务验证短码等待、降速、拒绝、到期、续期、恢复与退出，并使用真实 Python Runner、临时 Git 远端和草稿 PR 接口验收交付。运行 `./scripts/check.ps1 -Gateway -Web` 执行完整检查。

2026-11-24 清理旧阶段运行目录。11 月 23 日前的 `tmp/check-*` 路径仅作为历史运行编号留档。Windows 探针集中在 `tmp/fin/windows-probes/`，归档会话的报告与 trace 位于 `tmp/fin/archived-session-reports/`。
