# Cloud Platform v1 — 从本地 CLI 到可编排平台

> 2026-11-22 已实现 CLI、worktree、Gateway、四阶段验证与草稿 PR。§13.1 至 §13.3 记录工程回归、真实模型评测与离线演示。进度见 [开发计划](development-plan.md)。改造前的源码快照提交为 `472730a`。
>
> v1.1 修订（2026-11-17）：目标改为面向远程 GitHub 仓库、以 PR 为交付物；GitLab 与执行隔离后置。新增 §8–§12，
> 与 §5、§6 冲突处以 §12 为准；§1–§7 原文保留。

## 1. 边界

puffin 是 Python 写的本地编码 agent：运行时零第三方依赖，一次 `ask()` 就是一个 run，
审计工件落在 `.puffin/runs/<run_id>/`（`task_state.json` / `trace.jsonl` / `report.json`）。

`context_manager`、`checkpoint`、`evaluation` 三块是既有资产。改造的策略是**加接缝，不重写**：
编排、界面、隔离都在外层做，核心保持单进程可测。

## 2. 唯一原则

**run 是唯一的执行单元。**

- Project 是 run 的作用域：一个仓库 + 一个 worktree
- Team 是 run 的并发编排：N 个 run 同时跑，角色与工具集不同
- Workflow 是 run / 工具 / 审批之间的依赖编排（DAG）
- Approval 是 run 的阻断点
- Observability 是 run 的投影：`trace.jsonl` 的读模型

新增的编排层只做一件事——决定**何时、以什么参数再起一个 run**。不引入第二套执行引擎，
否则 puffin 已有的 checkpoint、断点恢复和评测基线全部作废。

## 3. 分层

| 层 | 语言 | 职责 | 是否改动 puffin |
|---|---|---|---|
| Runner | Python | 执行单次 run、写工件 | 只加 3 个接缝 |
| Gateway | TypeScript / NestJS | run 生命周期、SSE、审批队列、worktree、Team、Workflow | — |
| Web | TypeScript / React | 任务与实时步骤、diff 审查、run 历史 | — |

Web 层原计划先用零依赖静态原型锁定页面结构与操作路径，再切 React + TypeScript，以对齐岗位 JD 的前端要求。
v1.1 起跳过静态原型，直接做 React 单页，见 §12。

## 4. Gateway 模块

| 模块 | 职责 | 依赖 |
|---|---|---|
| project | 注册仓库、基线 sha、worktree 生命周期（`.worktrees/<run_id>`） | git |
| run | spawn runner 子进程、tail `trace.jsonl` 转 SSE、读取 report | project |
| approval | 替代 `runtime.approve()` 的阻塞 `input()`：队列 + 等待 + 超时 + 超时即拒绝 | run |
| team | N 个 run 并行、角色模板、结果聚合 | run |
| workflow | DAG，四类节点 `agent` / `tool` / `approval` / `condition`，支持串行与并行 | team |
| skill | 命名指令包，注入 runtime prefix | runner |
| observability | trace 聚合、步骤耗时、失败原因分类 | run |

## 5. 与 puffin 的三处接缝

1. **结构化输出**：新增 `--json` 或 `serve` 子命令，让 gateway 不必解析人类可读文本。
2. **可注入的审批**：`Puffin.__init__` 接受 `approval_handler`，默认仍是终端 `input()`；
   gateway 注入「发到前端并等待回调」。改动点只有 `runtime.py` 的 `approve()`。
3. **隔离工作区**：`--cwd` 已存在，只需保证它指向 worktree 而非仓库本体。

三处都是加参数或加分支，不触碰核心控制流。

## 6. 分期与工期

前提：这是自有项目，没有外部截止日，每周可投入约 20 小时。因此按「深度优先」排，
不按「功能铺满」排。总预算约 20 小时，P3/P4 只写设计、不写代码。工期为估算，非实测。

| 阶段 | 预算 | 产出 | 验收 |
|---|---|---|---|
| P0 变更交付 | 3h | run 结束后在 worktree 内自动 commit；`report.json` 增加 `change_summary`（base_sha / head_sha / changed_files / diff_stat / worktree_path）；新增 `--json` 输出；`approval_handler` 可注入 | 样例仓库跑一次 run，`git log` 出现新提交且 diff 非空；原测试全绿并新增 worktree 生命周期用例 |
| P1-G 网关与审批链路 | 4h | NestJS gateway（project / run / approval）+ `trace.jsonl` 转 SSE、审批队列与超时即拒绝 | 提交任务后前端能收到实时步骤；批准 / 拒绝能驱动 runner 继续或中止 |
| P1-W 前端界面 | 4h | 静态交互原型（1h）+ React 单页（3h）：任务输入、实时步骤流、diff 审查、批准与拒绝、run 历史、变更交付卡片 | 浏览器内走完「提交任务 → 看步骤 → 看 diff → 批准 → 拿到 commit」；静态原型零依赖可直接打开，React 版一条命令起全链路 |
| P2 Team 并发 | 4h | team 模块：N 个 run 并行、各自独立 worktree、结论聚合回父 run；前端加多 run 视图 | 并行跑 3 个调查类子任务，各自 trace 独立可回放，父 run 有汇总 |
| 演示与文档 | 3h | 一键 demo 脚本、Mermaid 架构图、benchmark 结果表、截图或短录屏 | 干净机器 clone 后一条命令可复现完整链路 |
| 缓冲 | 2h | — | — |

路线图（不写代码，仅保留设计意图）：

- **P3 Workflow**：只实现 `agent` / `approval` 两类节点 + 串行执行，`condition` 与并行后置。
- **P4 Skills + Observability 视图**：指令包注入与 trace 聚合展示。

### 每阶段的强制验收门

1. 可独立演示，不依赖未完成的后续阶段；
2. `pytest` 全绿，且新增行为有对应用例；
3. 当场提交，不跨阶段攒改动。

### 6.1 前端界面专项日程

> 已被 §12 取代：W0 静态原型跳过，W1–W3 的界面部分并入 §12 的 P1-W（演示数据），接真实数据的部分并入 P1-G / P1-R / P1-V。下表保留原文。

前端界面单列为可验收阶段，不再作为网关的附属产出。排期按「先锁交互、再上框架」：
静态原型用零依赖 HTML/CSS/JS，不引入 Node 工具链，先把页面结构与操作路径跑通；
正式版才切到 React + TypeScript。W0–W3 为相对周次，按每周约 20 小时投入折算。

| 日程 | 投入 | 交付物 | 完成标准 |
|---|---|---|---|
| W0 原型 | 1h | 静态控制台：三栏布局、任务输入、模拟步骤流、diff 审查、批准 / 拒绝、commit 卡片、run 历史 | `python -m http.server` 直接打开即可点通全链路；所有数值标注为演示数据并附免责声明 |
| W1 骨架 | 1h | Vite + React + TS 工程、设计 token、三栏布局与路由 | 空态与错误态齐全，`npm run dev` 起得来 |
| W2 实时链路 | 1h | 任务提交、run 列表、SSE 步骤流 | 步骤随 `trace.jsonl` 实时追加，刷新后可续看 |
| W3 审查与交付 | 1h | diff 审查、批准 / 拒绝、commit / PR 卡片、run 历史回放 | 批准后在 worktree 出现真实提交，卡片显示 base / head sha 与 changed_files |

前端界面的额外验收门（在通用三门之外）：

1. 任何耗时、通过率、token 等数值都必须标注「演示数据」或来自真实工件，禁止把 mock 当实测展示；
2. 静态原型不得引入图片、视频、CDN 或构建步骤，保证干净机器 clone 即可运行；
3. W3 完成后录一段 60 秒内的完整链路录屏，作为作品集材料。

## 7. 明确不做

- 把核心重写成 TypeScript
- 自建向量库 / RAG（`features/memory.py` 的持久记忆已够用）
- 拖拽式可视化编排器（先用 JSON 定义 + 只读 DAG 渲染）
- 多租户鉴权与计费

## 8. v1.1 目标定位

> puffin 是你的云端编码智能体：理解仓库结构、自动拆解任务、跨文件改动、运行测试并修复报错，
> 同步补齐测试与文档，最终输出可直接审阅和合并的变更（PR / 提交）。

与 v1 的差异：仓库来源从「本地目录」改为「远程 GitHub 仓库」，交付物从「worktree 内的 commit」
延伸到「远程分支 + PR」。GitLab MR 后置到路线图（§12）。§2 的唯一原则不变：拆解、验证、交付都发生在同一个 run 内部或由编排层再起 run，
不引入第二套执行引擎。

| 能力 | 现状（源码） | v1.1 要补的 |
|---|---|---|
| 理解仓库结构 | `workspace.py` 采集只读 git 信息；list / search / read 工具 | 仓库画像：语言、入口、测试命令、文档位置（§10.1） |
| 自动拆解任务 | 仅 `delegate`；`task_state` 无计划字段 | 计划阶段 + `task_state.plan`（§10.2） |
| 跨文件改动 | `patch_file` / `write_file` | 默认 `max_steps=6`、`max_new_tokens=512` 不够，按阶段分配预算（§10.4） |
| 运行测试并修复报错 | `run_shell`，超时上限 120s，宿主机执行 | 验证闭环（§10.3）；隔离执行后置，v1.1 仍在宿主机执行（§11） |
| 补齐测试与文档 | 无 | 交付前的同步检查，未通过不发布（§10.3） |
| 输出 PR / 提交 | 无 git 写操作 | `puffin/vcs/`：clone、分支、commit、push、开 PR（§9） |

因此 §3 的「Runner 只加 3 个接缝」不再成立。新增的 Runner 侧改动是两个独立模块（`puffin/vcs/`、计划与验证阶段），
仍不改动 `agent_loop` 的单步控制流。

## 9. 远程仓库与 PR 交付

### 9.1 放在 Runner 还是 Gateway

放在 Runner（Python，标准库实现）。理由：CLI 单独就能走完「clone → 改 → 测 → PR」，可以在没有 Gateway 的情况下演示和测试；
Gateway 只负责调度和展示，调用同一份实现，不重复写 git 逻辑。代价是 Python 侧要自己封装 GitHub REST 接口，
用 `urllib.request` 即可，不引入第三方依赖。

v1.1 只支持 GitHub。开 PR 的调用集中在 `puffin/vcs/github.py`，交付流程只调用 `create_pull_request` 等少数函数；
以后加 GitLab 时新增一个同签名的模块即可，交付流程不变。

### 9.2 工作区布局

```
$PUFFIN_HOME/repos/<host>/<owner>/<repo>.git     # 共享的 bare 缓存，git clone --bare --filter=blob:none
$PUFFIN_HOME/worktrees/<run_id>/                 # 每个 run 一个 worktree，即 --cwd
```

- CLI 入口：`puffin --repo <https-url> [--base <branch>] "<任务>"`。`--repo` 与 `--cwd` 互斥；给了 `--repo` 时，
  Runner 先准备 worktree，再把它当作 `--cwd` 启动 run。只接受 `https://github.com/<owner>/<repo>` 形式的 URL。
- 首次使用某仓库时建 bare 缓存，之后每个 run 前 `git fetch origin <base>`。
- `git worktree add -b puffin/<run_id> $PUFFIN_HOME/worktrees/<run_id> origin/<base>`，base 默认取远程默认分支。
- run 结束后 worktree 保留到 PR 关闭或手动清理，便于复查和续跑；清理用 `git worktree remove`。
- `$PUFFIN_HOME` 默认 `~/.puffin`，与仓库内的 `.puffin/runs/` 工件目录分开。run 工件仍写在 worktree 的 `.puffin/runs/<run_id>/`。

### 9.3 凭据

GitLab 项目使用独立的 `PUFFIN_GITLAB_TOKEN` 和固定用户名 `oauth2`。GitHub 继续使用 `x-access-token`。两个 token 均从普通辅助进程环境中移除。GitLab 使用 `PUFFIN_GITLAB_URL` 限定仓库主机和 API 原点，草稿 MR 的路径整体编码。具体流程见 §13.11。

- 网关校验 GitHub App 会话及仓库授权，并在启动对应 Runner 时注入 `PUFFIN_GITHUB_OAUTH_TOKEN`。该变量仅用于跨进程传递会话凭据。
- git 鉴权走 `GIT_ASKPASS` 指向一个只回显 token 的小脚本，token 不写进 remote URL、不出现在命令行参数里（避免进程列表和 `.git/config` 泄露）。
- token 只在 `puffin/vcs/` 进程内使用。模型可调用的 `run_shell` 只拿到 `security.shell_env()` 按白名单构造的环境，
  token 默认不在其中；`puffin/vcs/` 在加载配置时拒绝把会话凭据 加入 `shell_env_allowlist`，
  并补一条安全用例：模型执行 `env` 时看不到 token。
- 所有 trace / report 照常经过 `redact_artifact`。

### 9.4 交付流程

1. 验证闭环与同步检查结束（§10.3），在 worktree 内 commit。提交信息由计划标题生成，正文列出子任务。
   验证失败（`verification.status` 为 `failed`）或同步检查未通过时到此为止，不进入第 2 步。
2. 审批：push 和开 PR 是对外可见的动作，单列一个审批类别 `publish`。`--approval ask` 时逐次询问；
   `--approval auto` 也不会自动放行，必须同时带 `--publish` 才执行；`never` 时只生成本地 commit。
3. `git push origin puffin/<run_id>`。
4. 开 PR：`POST /repos/{owner}/{repo}/pulls`，固定 `draft: true`。能走到这一步说明验证和同步检查都已通过，仍开草稿，由人决定转正。
5. PR 正文由 `report.json` 生成：任务原文、计划与完成情况、测试命令与结果、同步检查结论、run_id。
   正文同时写入 `.puffin/runs/<run_id>/pr_body.md`；没有自动发布时，report 里的手动发布命令用 `--body-file` 引用它。
6. `report.json` 的 `change_summary` 在 §6 P0 字段之外增加 `remote`、`branch`、`pr_url`、`pr_number`、`pushed_at`。

失败处理：push 被拒（分支保护、权限不足）或 API 报错时，run 状态记为 `delivered_local`，本地 commit 保留，
report 写明原因和可手动执行的命令，不重试、不 force push。

## 10. 任务拆解与验证闭环

一个 run 内部分四个阶段：**画像 → 计划 → 执行 → 验证与交付**。阶段边界写进 `trace.jsonl`（`phase_started` / `phase_finished` 事件），
前端按阶段折叠步骤流。阶段之间用 checkpoint 衔接，任一阶段中断都可以 `--resume` 续跑。

### 10.1 仓库画像

不交给模型，由 Runner 确定性生成，放进 prompt prefix：

- 语言与包管理：按 `pyproject.toml`、`package.json`、`go.mod`、`Cargo.toml`、`pom.xml` 等识别；
- 测试命令：优先读仓库根目录的 `.puffin/project.json` 中的 `test_command`；没有时按画像推断（`pytest`、`npm test`、`go test ./...` 等），
  推断结果标注 `inferred`，交给计划阶段确认；
- 文档位置：`README*`、`docs/`、`CHANGELOG*`；
- 顶层目录树（深度 2，遵循 `IGNORED_PATH_NAMES`）。

画像在 bare 缓存里按 `(repo, base_sha)` 缓存，同一基线的多个 run 不重复计算。

### 10.2 计划

- 模型先输出一份 JSON 计划，写入 `task_state.plan`：

```json
{
  "goal": "…",
  "subtasks": [
    {"id": "s1", "title": "…", "files": ["puffin/vcs/git.py"], "acceptance": "…", "status": "pending"}
  ],
  "test_command": "pytest -q",
  "docs_to_update": ["README.md"]
}
```

- 计划阶段只开放只读工具（list / search / read），不允许写文件或执行命令。
- 计划可作为审批点：`--approval ask` 时先展示计划再继续，Gateway 侧对应一次 `plan` 类审批。
- 执行阶段按子任务顺序推进，每个子任务完成后更新 `status`，并记录它实际改了哪些文件（来自 `diff_workspace_snapshots`）。
- 子任务之间没有依赖、且改动文件不重叠时，可由 §4 的 team 模块并行。Team 并发已移入路线图（§12），v1.1 先串行。

### 10.3 验证与同步检查

验证闭环（阻断交付）：

1. 执行 `test_command`。超时从 `run_shell` 的 120s 上限中独立出来，默认 600s，可在 `.puffin/project.json` 配置。
2. 失败时把输出尾部（默认最后 200 行，经过脱敏）作为新一轮输入交给模型，限定只能修改，不能改测试命令本身。
3. 最多修复 `max_fix_rounds` 轮（默认 3）。仍失败则停止，`report.json` 的 `verification.status` 记为 `failed`，
   只做本地 commit，不 push、不开 PR，run 状态记为 `delivered_local`，report 列出失败的用例和可手动执行的发布命令。
   `test_command` 超时同样记为 `failed`。
4. 不允许通过删除或跳过测试让测试通过：验证阶段对比改动前后的测试数量，测试数减少或新增 `skip` 标记时记为 `suspicious`，写入 PR 正文。

同步检查（阻断交付）：

- 改了非测试源文件，但没有新增或修改任何测试文件 → 回到执行阶段，要求模型补测试，或在 report 中写明不需要的理由；
  测试文件按画像的路径规则识别（`tests/`、`test_*.py`、`*.test.ts` 等）；
- 计划的 `docs_to_update` 非空，但其中的文件都没变 → 同上，针对文档。是否改了公开接口（CLI 参数、模块导出、配置项）
  由计划阶段判断并写进 `docs_to_update`，在计划审批时可见；
- 补齐最多 `max_sync_rounds` 轮（默认 1）。补齐后重跑 `test_command`，这次重跑计入 `max_fix_rounds`；
- 结论写入 `report.json` 的 `sync_check`：`{"tests": "added|unchanged_with_reason|missing", "docs": "updated|unchanged_with_reason|missing"}`；
- 任一项为 `missing`：只做本地 commit，不 push、不开 PR，run 状态记为 `delivered_local`，
  report 列出缺失项和可手动执行的发布命令；
- `unchanged_with_reason` 不阻断，理由写进 PR 正文。

### 10.4 预算

| 阶段 | 步数上限 | 单次 `max_new_tokens` |
|---|---|---|
| 计划 | 8 | 2048 |
| 执行（每个子任务） | 20 | 4096 |
| 验证修复（每轮） | 10 | 4096 |

另设整个 run 的总步数与总 token 上限，超限即停在当前阶段并保留 checkpoint。CLI 现有的 `--max-steps` / `--max-new-tokens`
保留为单阶段模式（不启用计划时）的参数，默认值不变，避免破坏现有测试。

## 11. 执行隔离

> P1-S 为工作树任务提供可选的 Docker 执行器。网关项目配置、命令接口与边界见 §13.6。

v1.1 没有隔离时的约束：

- `run_shell` 与 `test_command` 在宿主机执行，report 中记录 `sandbox: none`；
- 只对自有或可信的仓库使用；
- Gateway 只监听 `127.0.0.1`，且只接受 `PUFFIN_REPO_ALLOWLIST` 中的仓库（逗号分隔，`owner/repo` 或 `owner/*`）；CLI 不受此限；
- §9.3 的环境变量白名单只防误泄露，不防恶意代码：同一用户的进程可以读 `/proc/<pid>/environ`。
  请将 GitHub App 安装范围限定为目标仓库。

以下为后置的隔离设计：

远程仓库的内容不可信（构建脚本、测试代码、`conftest.py` 都可能执行任意代码），当前 `run_shell` 在宿主机上以 `shell=True` 执行，
上云前必须隔离。

- **执行器接缝**：`tools.py` 的 `tool_run_shell` 不再直接调用 `subprocess.run`，改为调用 `context.shell_executor`。
  默认实现 `HostExecutor` 保持现有行为；新增 `DockerExecutor`。这是对 §5 接缝清单的第四处补充。
- **容器**：每个 run 一个容器，worktree 以读写方式挂载到 `/workspace`，其他路径（`$PUFFIN_HOME/repos`、宿主机 home）不挂载。
  镜像由 `.puffin/project.json` 的 `image` 指定，未指定时按画像选官方语言镜像。
- **网络**：默认 `--network none`。依赖安装放在 agent 开始前的 `setup_command` 一步，只有这一步联网，且由 Runner 执行，不由模型触发。
- **资源**：`--cpus 2 --memory 4g --pids-limit 512`，非 root 用户运行；run 结束即删除容器。
- **git 与凭据不进容器**：clone、commit、push、开 PR 都由 `puffin/vcs/` 在宿主机执行，容器内拿不到 token。
- **本地模式**：CLI 加 `--sandbox none` 时沿用宿主机执行，report 中记录 `sandbox: none`；Gateway 从本地项目配置读取隔离模式。配置 `PUFFIN_REQUIRE_SANDBOX=1` 后，所有项目都要开启 Docker 隔离。

## 12. 修订后的分期

与 §6 的差异：顺序改为 P1-W → P0 → P1-G → P1-R → P1-V → 演示。前端排在最前，先用演示数据（mock Gateway）
把整套界面做出来，后端各阶段再逐个把界面接到真实数据上。执行隔离（原计划的 P1-S）和原 P2 Team 并发移入路线图，只写设计。
总预算从约 20 小时增加到约 25.5 小时。§6 的三道强制验收门照旧适用。
任务拆分和进度见 [开发计划](development-plan.md)，本节只定阶段的范围和验收。

§6.1 的前端日程不再按原样执行：W0 零依赖静态原型跳过，直接做 Vite + React + TypeScript 单页（`web/`），
数据来自 `web/src/mock/` 的预置剧本。§6.1 的额外验收门第 1、3 条照旧，第 2 条（静态原型零依赖）随 W0 一起作废。

| 阶段 | 预算 | 产出 | 验收 |
|---|---|---|---|
| P1-W 前端界面 | 4h | React 单页，对话式三栏：会话列表、对话线程（步骤、内联计划 / 发布审批）、审阅面板（变更、计划、验证、PR 描述、报告）；新任务页、仓库页。数据全部来自 mock Gateway，界面按 §9、§10 的最终形态做，包括 `plan` / `publish` 审批和草稿 PR 卡片 | 浏览器内用演示数据走完「提交任务 → 看步骤 → 批准计划 → 看 diff → 批准发布 → 拿到 PR 卡片」，以及同步检查阻断、3 轮修不好两条失败路径；演示数据处处有标注；`tsc -b`、`oxlint`、`vite build` 通过；1440 / 1024 / 375 三种宽度无横向溢出 |
| P0 变更交付 | 3h | 同 §6 P0 | 同 §6 P0。前提：当前源码目录需先纳入 git，否则 worktree 无法创建 |
| P1-G 网关与审批链路 | 4h | 同 §6 P1-G；审批记录带 `category` 字段（先只有默认类别，`plan` / `publish` 由后续阶段接入）；只监听 `127.0.0.1`；`PUFFIN_REPO_ALLOWLIST` 校验。前端：`web/src/store.ts` 的 `gateway` 从 mock 换成真实 HTTP + SSE 客户端，mock 保留为离线演示模式 | 同 §6 P1-G；提交不在白名单内的仓库被拒绝；浏览器内对本地目录走完「提交任务 → 看步骤 → 看 diff → 批准 → 拿到本地 commit」 |
| P1-R 远程仓库与 PR | 3.5h | `puffin/vcs/`：bare 缓存、worktree、`GIT_ASKPASS` 鉴权、push、GitHub 开草稿 PR；`publish` 审批类别；`change_summary` 远程字段。前端增量 0.5h：仓库 URL 输入和 PR 链接卡片接真实数据 | 对一个自有测试仓库执行 `puffin --repo <url> "<任务>" --publish`，远程出现 `puffin/<run_id>` 分支和草稿 PR；HTTP 层用本地假服务器测，不打真实 API；`env` 中看不到 token 的安全用例通过；浏览器内走完「填仓库 URL 和任务 → 批准发布 → 拿到 PR 链接」 |
| P1-V 计划与验证闭环 | 6h | 仓库画像、`task_state.plan`、阶段事件、测试修复轮次、阻断式同步检查、分阶段预算；`plan` 审批类别。前端增量 1h：计划视图、按阶段折叠步骤流、验证与同步检查结果接真实数据 | 在样例仓库预埋一个失败用例，run 能在 3 轮内修好并在 PR 正文写明；预埋一个修不好的失败用例时，3 轮后 run 停在本地 commit，不 push；删除测试的作弊路径被标记为 `suspicious`；只改源码、不补测试也不写理由时，run 停在本地 commit，不 push |
| 演示与文档 | 3h | 同 §6 | 同 §6 |
| 缓冲 | 2h | — | — |

排序理由：

- P1-W 排在最前：界面不依赖任何后端阶段，用 mock Gateway 就能把交互和视觉一次定型，尽早有可演示的东西；
  后端各阶段的接口形状（`change_summary`、审批 `category`、`plan`、`sync_check`）按 §9、§10 先在 `web/src/types.ts` 里定下，后端照此实现；
- P0、P1-G 紧随其后：P1-G 把前端从 mock 切到真实 Gateway，依赖 P0 的 `change_summary`，不依赖远程仓库；
- P1-R 排在 P1-V 前面：先用单阶段模式打通「远程仓库 → PR」整条链路，再往中间加计划和验证，每一步都有完整的端到端演示；
- 隔离可以后置：v1.1 的 Gateway 只监听 `127.0.0.1` 并校验仓库白名单，提交者只有本机用户，没有比 CLI 更大的暴露面；
- P1-R、P1-V 的后端部分都可以只用 CLI 验收，不依赖 Gateway；前端增量只是把已有界面接到真实数据，在后端验收通过后再做。

路线图（不写代码）在 §6 的 P3、P4 之外增加：

- **执行隔离**：§11 的设计（`shell_executor` 接缝、`DockerExecutor`、`setup_command`）。开放 Gateway 给本机以外的用户、或接受不可信仓库之前必须完成；
- **GitLab MR**：新增与 `puffin/vcs/github.py` 同签名的 `puffin/vcs/gitlab.py`，调用 `POST /projects/:id/merge_requests`，
  凭据读 `PUFFIN_GITLAB_TOKEN`，自建实例地址读 `PUFFIN_GITLAB_URL`；
- **Team 并发**：原 §6 P2，用于 §10.2 中无依赖子任务的并行执行；
- **事件触发**：issue 打标签或评论 `/puffin` 触发 run，需要 webhook 和 GitHub App；
- **PR 回合**：读取 PR review 评论，在同一分支上续跑并追加提交。

### 12.1 新增的不做项

在 §7 之外：

- 自动合并 PR，或在任何情况下 force push；
- fork 仓库的 PR 流程（v1.1 只支持对有推送权限的仓库开 PR）；
- Bitbucket、Gitee 等其他托管平台。

## 13. v1.2 排期

| 设计节 | 阶段 | 预算 | 依赖 | 范围 |
|---|---|---|---|---|
| §13.1 | H 收尾加固与网关续跑 | 3.5h | P1-V | 收紧测试与临时目录管理，在网关恢复四阶段 run，并归档已结束的 worktree。 |
| §13.2 | M 真实模型验收与评测 | 4h | H | 在批准的模型与 token 预算内做冒烟和重复评测，记录真实运行的成本与结果。 |
| §13.3 | D 演示与文档 | 4h | M | 把离线演示、架构图和两种评测数据的来源整理成可复核的作品集。 |
| §13.4 | PUB 公开发布准备 | 2h | D | 审计全历史，准备许可证与 CI，是否公开推送由仓库所有者决定。 |
| §13.5 | RV PR 评审回合 | 4h | D | 从已有草稿 PR 读取评审意见，在同一分支续改并检查快进条件。 |
| §13.6 | P1-S 执行隔离 | 5h | H | 给运行工具增加 Docker 执行器，把宿主凭据与容器内命令隔开。 |
| §13.7 | EV 事件触发 | 3h | RV、P1-S | 网关轮询允许的 GitHub 仓库，授权、去重后在隔离环境启动对应任务。 |
| §13.8 | P2 Team 并发 | 6h | H | 按依赖并行执行子任务，分配预算并将子 run 的提交和事件汇总到父 run。 |
| §13.9 | P4 Skills 与观测 | 4h | P2 | 按需加载 skill，并从父子 run 的既有工件汇总用量、耗时和失败原因。 |
| §13.10 | P3 Workflow | 4h | RV | 网关从本机可信定义推进 workflow，保存实例和审批节点以便恢复。 |
| §13.11 | GL GitLab MR | 3h | D | 共用远程仓库抽象，支持多级 namespace 的 GitLab 仓库和草稿 MR。 |
| §13.12 | FIN 终版材料 | 2h | 以上全部 | 以最终版本更新展示材料、可追溯数字和干净 clone 的复现记录。 |

十二个阶段共 44.5h，另留 3h 缓冲。M 的真实模型调用另计 API 费用。

先用 H 清理遗留问题，再由 M 取得真实模型证据，D 和 PUB 才有材料可展示。RV 补齐草稿 PR 的评审回合。P1-S 在 EV 之前提供执行隔离，EV 通过轮询接收事件。P2 单列以处理并发与合并，随后 P4 可将子 run 纳入观测。P3 复用 RV，GL 扩展托管平台，FIN 汇总最终证据。

在 §7 和 §12.1 之外，本轮继续排除以下项目。

webhook 公网入口、多租户、鉴权和计费、自动合并、fork 流程、拖拽式编排器、用 TypeScript 重写核心、自建向量库。

### 13.1 H 收尾加固与网关续跑

测试临时目录建在仓库之外，检查入口在子进程内隔离继承的 Git 配置。根据开工基线标记超过 20 秒的慢用例，里程碑验收覆盖完整测试集。

网关通过 `POST /api/runs/:id/resume` 为现有 run 启动子进程。先校验项目、终态、checkpoint 和预算，再由 runner 从 `launch.json` 恢复启动参数。CLI 在接受续跑后使用原 run_id、worktree 和 trace 路径发出 `run_started`，网关据此接管原条目的后续事件。CLI 删除已结束的 worktree 前先核对归档，分支和提交继续保留。缓存锁记载持有者，超时后输出诊断信息。

### 13.2 M 真实模型验收与评测

DeepSeek 的真实运行使用本地独立样例仓库，按 run 记录 provider 用量、阶段耗时、验证与交付。计划错误按字段定位，修复以真实记录和离线回归为依据。评测按任务和重复编号保存结果，每轮记入累计预算。

### 13.3 D 演示与文档

演示入口在临时目录准备样例仓库。网关启动当前 Python 解释器，脚本化模型与本地草稿 PR 接口驱动完整审批和交付流程。HTTP 与 SSE 共用状态快照，前端展示本次运行的数据来源。

### 13.4 PUB 公开发布准备

CI 按 Python、Python 全量、网关和 Web 分设四个任务。Python 快速测试覆盖 Windows 与 Ubuntu 的 3.10、3.13 组合，Ubuntu 另用真实 rg 跑 3.13 全量。Node 任务使用 24，网关端到端用例通过 `PUFFIN_PYTHON` 启动同一任务里安装的解释器。检出步骤使用只读权限并关闭凭据持久化，测试使用仓库内的离线夹具。

### 13.5 RV PR 评审回合

每个回合使用独立 run 和 worktree，以根 PR 最近一次由 puffin 推送的提交为基线。读取行内意见、review 和 issue 评论时，按作者、创建时间、review 状态和 puffin 回复标记过滤，同源分页最多五页。将意见正文作为有长度上限的引用块交给计划阶段。

发布前比对审批的提交和预期远程 head，检查快进关系。独立的 pre-push hook 校验源引用、目标引用及新旧提交。推送成功后在原 PR 发送一条汇总评论，回合记录保存推送结果和评论地址。

### 13.6 P1-S 执行隔离

命令工具与冻结的测试命令共用 `ToolContext.shell_executor`。默认的 `HostExecutor` 保留平台解码和进程树超时处理。执行器按 run 注入，工具上下文和调查子任务沿用该实例。验证阶段仍为每轮 host 命令分配独立字节码缓存。

Docker 模式为每个 run 创建容器，仅挂载本次 worktree。运行环境受 CPU、内存和进程数限制，模型命令以 uid 1000 在断网后执行，Git 和发布凭据由宿主机持有。

### 13.7 EV 事件触发

网关按项目轮询标签和仓库级评论。HTTP 层限定 GitHub API 或配置的回环服务，按次向请求头添加 token。轮询器使用 ETag 和游标减少重复读取，根据限流响应安排下一次请求。授权判断以显式用户列表、评论作者身份、项目白名单和 Docker 配置为准。

### 13.8 P2 Team 并发

计划可声明前置子任务和调查任务。批次按计划顺序选取，前置任务完成后才参与分批。每批最多 2 至 4 项，文件相交的任务分到不同批。Windows 按大小写折叠后的路径比较。只有父 run 对外发布。

每个子运行从同一批次的起始提交派生独立工作树。父运行分配剩余预算，按计划顺序 cherry-pick，冲突时记录路径并退出 cherry-pick，随后按剩余预算串行重做。批次 journal 在父工作树之外，恢复时先核对父分支和提交来源，再重做中断批次。网关从父 trace 重建子运行，从经过路径核对的工作树或归档读取子步骤。取消父进程时终止整棵进程树。

### 13.9 P4 Skills 与观测

runner 从用户目录和检出仓库发现最多 20 个指令包。同名时采用用户版本。目录摘要和正文标记来源，计划阶段可用 `load_skill` 读取正文。项目配置和 CLI 均可预加载。四阶段文件工具保护仓库的 skill 目录，工具权限和预算继续由 runner 控制。trace 记录发现、覆盖和读取，检查点保留已读取的名字。

观测模块复用模型和工具的耗时事件，以及 report 的预算、验证和子运行记录。网关在内存里缓存终态指标，从已有工件重建缓存。汇总按父 run 的创建时间筛选，按 UTC 日分桶。交付率的分母是已结束的父 run，分子是已交付且通过验证和同步检查、没有失败分类的父 run。分位数用线性插值。续跑的总耗时累加各次执行时间。

### 13.10 P3 Workflow

流程定义位于本机 `PUFFIN_HOME/workflows/`，网关启动时逐一校验。模板可以引用输入及前面节点的结果，展开后的任务或备注沿用 run 接口的长度限制，以普通文本传给 runner。实例顺序执行 agent 和人工审批节点。网关复用 `Runs.create` 和 `Runs.followUp`，每次推进都将实例和启动时的定义快照原子写入 `gateway/workflows.json`。重启后按 runId 恢复观察。若启动中断且未取得 runId，实例记录中断原因，保留现场供用户核对。

### 13.11 GL GitLab MR

`RemoteRepo` 封装 provider、主机、项目路径、规范 URL 与本地缓存位置。GitHub 标识延续已有的元组比较和解包行为。GitLab 项目支持多级 namespace，仓库主机取自本机配置。两个 provider 各自使用固定 askpass 和专用 token。发布共用创建分支的 pre-push 校验，GitLab API 请求使用整体编码的项目路径和 `Draft: ` 标题。草稿 MR 复用 report 中的 `pr_url`、`pr_number` 和 `delivery.kind`。

### 13.12 FIN 终版材料

快速开始以全新检出的 Windows 单用户环境为入口。演示通过回环服务走实际网关与 runner。评测按模型和提交分别列出样本、自动判定与人工复核，离线验收按其夹具注明来源。

## GitHub App 设备授权与仓库目录

GitHub 集成仅通过 GitHub App Device Flow 授权。创建、安装和登录步骤见 [README](../../README.md#连接自己的-github-仓库)。App 仓库权限为 Contents、Pull requests、Issues 读写和 Metadata 只读。Administration 保持关闭。

- `PUFFIN_GITHUB_CLIENT_ID` 启用设备授权。`POST /api/github/auth/start` 返回短码和验证地址，设备密钥只在网关内存中使用。Web 轮询 `GET /api/github/auth/status`，状态包含 `source` 和到期时间。SSE 只广播仓库目录变动。GitHub 返回 `slow_down` 后轮询间隔增加五秒。
- 退出后静态及动态 GitHub 项目均需重新授权才能启动远程任务，事件轮询暂停。网关按需刷新五分钟内到期的令牌，持久化模式下原子替换会话文件。刷新失败会清除会话和同步目录。`POST /api/github/auth/logout` 结束本机会话。需要撤销 GitHub 端授权时，在 GitHub 的应用设置中操作。
- `POST /api/github/repos/sync` 只同步当前 OAuth 用户的目录。网关取 `/user/repos` 和 `/user/installations/{id}/repositories` 的交集。每个分页列表最多取五页，每页一百项，最终最多五百个仓库。登录和重启恢复持久化会话时自动同步。仓库 API 的 URL 不作为 Git 远端，网关根据校验后的 `owner/name` 生成 HTTPS 地址。私有性和推送权限取自 GitHub。静态项目保留 `sandbox`、`phases`、`team`、`skills`、`triggers` 和显式分支配置。
- 显式设置 `PUFFIN_REPO_ALLOWLIST` 时，精确名称和 `owner/*` 的原有规则继续生效。`*` 仅放行当前同步到的 GitHub 仓库，显式空值拒绝全部。未设置时，OAuth 会话仅自动放行同步目录中的确切仓库，同名本地路径不获得该授权。退出会话或同步失败后撤回动态授权。本地和 GitLab 静态项目仍按原有规则处理。
- `PUFFIN_GITHUB_API` 默认 `https://api.github.com`，`PUFFIN_GITHUB_OAUTH_URL` 默认 `https://github.com`。离线覆盖地址须为 `http://127.0.0.1:<port>`，凭据请求禁止重定向。普通运行、RV 及 EV 请求按需取当前凭据。Runner 使用仅对子进程生效的环境和 `GIT_ASKPASS`，只读仓库在 `ask` 模式下也只交付本地提交。
- 宿主机执行沿用当前系统用户的文件访问权限，因此默认会话仅保存在内存。设置 `PUFFIN_REQUIRE_SANDBOX=1` 后，所有项目都使用 Docker，网关启用重启恢复。会话文件采用 POSIX `0600` 或当前 Windows 用户 ACL，并位于容器挂载范围外。切回宿主机模式启动网关会清除该文件。
