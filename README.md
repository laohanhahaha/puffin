<div align="center">
  <img src="desktop/assets/puffin.png" width="84" height="84" alt="Puffin Logo" />
  <h1>Puffin</h1>
  <p><strong>本地多模型自由混排 · 零信任反作弊审计的 AI 工程代理工作台</strong></p>
  <p>
    Python 3.10+ 零第三方依赖执行引擎 · NestJS 本地网关 · React 19 审阅控制台 · Electron 桌面端
  </p>
  <p>
    <a href="#界面预览">界面预览</a> ·
    <a href="#为什么不是另一个-codex--claude-code">差异化定位</a> ·
    <a href="#核心能力">核心能力</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#连接-github-与模型配置">连接 GitHub 与模型</a> ·
    <a href="#命令行与安全沙箱">CLI 与安全沙箱</a> ·
    <a href="#测试与评测记录">测试与评测</a>
  </p>
</div>

---

**Puffin（海鹦）** 是一套运行在你自己机器上的 **多模型调度与零信任工程审计台**：它把研发任务从需求或 Issue 出发，经由 **确定性仓库画像 → 结构化计划与人工审批 → 独立 Git Worktree / 多代理并行执行 → 冻结基线测试锁与「红→绿」反作弊证明 → PR 风险门禁与草稿发布** 全链路透明地推进到草稿 PR / MR。

## 界面预览

<p align="center">
  <img src="assets/screenshots/preview-home.png" alt="Puffin 工作台首页与多模型思考强度选择器" width="100%" />
  <br />
  <sub><b>极简全宽工作台 & 思考强度选择器</b>：本地多仓会话管理、支持多厂商协议与中转测速、双层级弹性思考强度调节</sub>
</p>

<p align="center">
  <img src="assets/screenshots/preview-review.png" alt="Puffin 四阶段执行线程、影响面拓扑图与高密度 Diff 审阅面板" width="100%" />
  <br />
  <sub><b>可控执行线程 & 高密度审阅面板</b>：四阶段留痕与防误推门禁、改动影响面拓扑图（Blast Radius）及语法高亮 Diff 审阅</sub>
</p>

## 为什么不是另一个 Codex / Claude Code？

大厂官方编码工具受限于云端托管架构与自家模型商业绑定，而 Puffin 专门解决它们**不愿做或进不去**的工程盲区：

| 维度 | 云端托管 Agent（如 Codex） | 单会话终端 CLI（如 Claude Code） | **Puffin（本地多模型审计工作台）** |
| --- | --- | --- | --- |
| **代码与环境主权** | 源码必须授权上云，无法直连本机内网 / VPN / 私有环境 | 运行在本机，但开多仓多分支易陷入“终端标签页地狱” | **100% 本机回环（`127.0.0.1`）** + 可视化多仓 Worktree 控制中心，直连自建 GitLab 与本地环境 |
| **模型与成本中立** | 强绑定单一厂商订阅与 API | 围绕单一官方旗舰模型设计 | **完全中立自由混排**：原生兼容 DeepSeek、OpenAI、Anthropic、第三方中转站与离线 Ollama |
| **反作弊与可信度** | 侧重自动跑绿，难以防范模型偷改断言“刷绿灯” | 依赖开发者逐行人工盯终端 | **默认“不信任 AI”**：内置**冻结基线测试锁**与**源码回退「红→绿」双跑证明**，严抓删改断言与永真假测试 |

---

## 核心能力

### 1. 四阶段可控执行与多代理 Team 并行
- **阶段化推进**：确定性采集仓库画像（语言、包管理、测试命令、文档结构）与项目/用户 Skills，先输出结构化计划并等待审批，再进入独立 Git worktree 执行与有限轮测试自愈。
- **多代理分批并行（Team Mode）**：支持 `--team 2|3|4`，按依赖拓扑拆分为独立子运行与独立子 worktree 并行推进，最终由父运行统一汇集与校验。
- **预算与断点续跑**：内置步数上限（默认 120 步）与 Token 预算控制（默认 400,000），中断后可通过 `--resume RUN_ID` 从检查点安全恢复。

### 2. 实验性硬核能力（Experimental Labs · 默认内置、默认关闭）
为了保持默认主流程轻量且零额外 Token/时间开销，Puffin 将三项高阶差异化能力作为**内置实验特性**提供——**随软件默认安装、出厂默认关闭**，可在 **「设置 → 实验性功能」** 或通过 CLI 参数按需独立开启：
- **防偷改测试（冻结基线测试锁与「红→绿」反作弊证明，`--test-lock audit|strict`）**：临时挂载 `base_sha` 原始测试回放以抓获模型偷改存量断言；并对非测试源码做回退变异双跑，要求新增测试在旧代码上必红（失败）、新代码上必绿（通过），严防永真假测试刷绿灯。
- **独立模型审代码（阶段异构混排与「红军盲审官」，`--blind-review audit|strict` / `--plan-with-referee`）**：支持将廉价高吞吐编码模型（如 DeepSeek / Ollama）与强推理裁判模型（如 Claude / GPT）混排——剥离编码模型的思考辩解上下文，只将「原始需求 + Git Diff + 测试客观统计」交给独立红军模型挑刺。
- **双模型对比（Worktree 赛马竞技场）**：开启后解锁侧栏 **「双模型对比」** 视图，针对同一需求并行切出两路独立 Git Worktree（不同模型或不同实施策略），双栏实时对比 Diff 行数、验证结论、耗时与 Token 消耗，一键采纳优胜方案并自动取消对侧运行。

### 3. 多项目舰队中心（Fleet Hub）与工程工作台
- **舰队健康矩阵**：一屏巡检所有纳管仓库的 CI 状态、活跃 Issue/PR 与近期交付健康度，支持星标置顶、自定义分组与侧栏实时同步筛选。
- **跨仓批量编排（Batch Campaign）**：面向多个仓库一键下发批量改造任务，集中跟踪每个仓库的推进与审批状态。
- **Worktree 磁盘管家**：扫描本机所有运行残留的 Git worktree 与磁盘占用，一键安全归档回收。
- **发版说明与工程周报**：基于近期已交付运行自动汇总变更清单，生成结构化 Release Notes 与团队周报。

### 4. GitHub / GitLab 原生协同闭环
- **Issue / PR 实时雷达（Repo Radar）**：直接拉取仓库未闭 Issue 与 PR，支持一键认领并预填任务上下文。
- **CI 失败自愈（CI Doctor）**：拉取 GitHub Actions 失败日志定位根因，一键触发针对性修复回合。
- **PR 评审跟进与事件触发**：支持仓库评论触发 `/puffin ...`，评审跟进回合复用原 PR 分支并校验快进关系；推送前提供 **对抗式 PR 风险门禁（Pre-PR Risk Gate）** 扫描高风险变更。
- **仓库记忆与 Skills 工作台**：在仓库详情页直接查看与维护项目记忆和 `~/.puffin/skills` 技能定义。

### 5. 高密度工程审阅器与全站导航体验
- **代码审阅面板**：支持 Split / Unified Diff 视图、语法高亮、行内批注返工、左右拖拽调节面板宽度，以及可视化 **变更影响面拓扑图（Blast Radius Graph）**。
- **本地 IDE / 终端接力**：随时在 VS Code 或本机终端直接打开当前运行对应的 worktree 接管微调。
- **命令面板与多级导航**：全局 `Ctrl+K` 命令面板快速跳转与执行操作；顶部提供 `< 返回` / `>` 前进、层级面包屑与设置一键退出，支持 `Alt+←` / `Alt+→` 及 Electron 鼠标侧键导航。
- **工程观测与流程编排**：观测大盘按运行统计交付率、Token 消耗与失败分类；流程页支持本机声明式串行 Workflow 与持久化人工审批节点。

### 6. 原生桌面端与多模型中立配置
- **Electron 桌面端**：采用一体化无边框标题栏、内置托管本机 Gateway、自动开启本机登录态持久化并记住窗口位置与尺寸，支持无黑框一键启动。
- **多模型、中转测速与思考强度调节**：支持 DeepSeek、OpenAI（Chat Completions / Responses）、Anthropic（Messages）与本机 Ollama；可在 **设置 → 模型配置** 中通过「第三方模型提供商 / 自定义模型 API」一键配置、执行 `⚡ 管理与测速`（延迟展示 + 失败自动弹出脱敏报错日志）与拉取可用模型目录，并在任务输入框中按模型档位自由调节思考强度（Reasoning Effort）。

---

## 系统架构与运行流程

```mermaid
flowchart LR
    UI["Electron 桌面端 / Web 控制台"] <-->|"HTTP / SSE"| GW["NestJS 本地网关 (127.0.0.1)"]
    GW -->|"JSON 子进程"| Runner["Python Runner (纯标准库)"]
    GW <--> Studio["舰队矩阵 · Issue/PR 雷达 · CI Doctor · Skills"]
    Trigger["GitHub 事件轮询"] -->|"授权校验与去重"| GW
    WF["本机声明式 Workflow 与审批"] <--> GW
    Runner --> Team["Team 独立子运行与子 worktree"]
    Runner --> Exec["宿主机或无网 Docker 沙箱"]
    Runner --> Git["Git Worktree 与 Bare 缓存"]
    Runner --> Model["DeepSeek / OpenAI / Anthropic / Ollama"]
    Runner -->|"草稿 PR / MR"| Host["GitHub / GitLab"]
    Runner --> Artifacts["Trace · Report · Checkpoint"]
    Artifacts --> Metrics["观测统计与失败归因"] --> UI
```

```mermaid
sequenceDiagram
    actor U as 本机用户
    participant G as 本地网关
    participant R as Python Runner
    participant H as GitHub / GitLab
    U->>G: 选择仓库 / 认领 Issue 并提交任务
    G->>R: 创建 Run 与独立 Worktree
    R->>R: 仓库画像、加载记忆与 Skills、生成计划
    R-->>U: 请求审批计划
    U->>R: 批准实施范围
    R->>R: 执行改动（支持 Team 分批并行与子 worktree 汇集）
    R->>R: 运行测试验证、有限轮自愈、检查同步依据
    alt 验证通过且已开启发布
        R-->>U: PR 风险门禁与发布审批
        U->>R: 批准发布
        R->>H: 推送工作分支并创建草稿 PR / MR
        Note over R,H: 评审回合复用原 PR 分支并校验快进关系
    else 验证失败、缺少依据或选择仅本地交付
        R-->>U: 保留在本地 Worktree 并展示审阅报告
    end
```

---

## 快速开始

### 环境要求
- **Python 3.10+**（核心 `puffin` 运行器仅依赖 Python 标准库）
- **Git**
- **Node.js**（`20.19+`、`22.12+` 或 `24+`，附带 `npm`）
- Windows 下推荐使用 **PowerShell 7 (`pwsh`)**

### 方式一：零密钥离线演示（1 分钟体验全流程）

无需任何模型 API Key 或 GitHub 账号，即可完整体验审批、执行、验证、审阅与本地草稿 PR 流程：

```powershell
# 1. 四组样例自动化冒烟自检（运行完毕自动退出）
python -m demo.run --smoke

# 2. 启动离线演示网关并打开浏览器控制台
python -m demo.run
```

打开页面后可选示例仓库 `demo-owner/fixed` 提交任务（如「修正 `calc.value()`」），依次体验计划审批、步骤追踪、验证修复与发布审批。
- 仅预览前端静态演示剧本：`python -m demo.run --mock`
- 使用真实模型运行临时本地样例：`python -m demo.run --provider deepseek`

### 方式二：Electron 桌面端（日常主力推荐）

桌面端会自动托管本机 Gateway、持久化窗口状态并读取 `~/.puffin/desktop/config.json` 配置，无需手动维护多个终端窗口：

```powershell
# 首次安装桌面端依赖并构建启动
npm --prefix desktop install
pwsh -File .\scripts\puffin-desktop.ps1 -Rebuild

# 后续可直接双击无黑框启动
# desktop\launch.vbs
```

### 方式三：分离启动 Gateway + Web（开发调试）

在仓库根目录分别打开两个终端窗口：

```powershell
# 窗口 1：启动本地网关（默认监听 127.0.0.1:8787）
$env:PUFFIN_GITHUB_CLIENT_ID = '<你的 GitHub App Client ID>'
npm --prefix gateway run build
npm --prefix gateway start
```

```powershell
# 窗口 2：启动连接真实网关的 Web 控制台
$env:VITE_GATEWAY = 'real'
npm --prefix web run dev
```

---

## 连接 GitHub 与模型配置

### 连接 GitHub App（最小权限 Device Flow）

1. 前往 GitHub **Settings → Developer settings → GitHub Apps → New GitHub App**：
   - 填写应用名称与主页，勾选 **Enable Device Flow**，关闭 **Webhook → Active**。
2. 在 **Repository permissions** 中仅授予最小必需权限：
   - **Contents**、**Pull requests**、**Issues**：`Read and write`
   - **Metadata**：`Read-only`
   - 其余权限（包括 **Administration**）保持 `No access`（Puffin 仅推送任务分支、创建草稿 PR 与响应评审，绝不建仓、删仓、强推或自动合并）。
3. 在 **Install App** 中选择允许访问的账户/仓库，复制 **Client ID**。
4. 将 Client ID 写入 `~/.puffin/desktop/config.json`（桌面端）或传入环境变量 `PUFFIN_GITHUB_CLIENT_ID`（网关模式），启动后在侧栏左下角点击 **连接 GitHub App** 完成浏览器设备授权即可自动同步仓库列表。只读仓库也可本地运行，改动仅保留在本地 worktree。

> GitLab 项目可通过独立环境变量 `PUFFIN_GITLAB_TOKEN` 接入，本地 Git 仓库无需托管账号即可通过 CLI 直接运行。更多权限边界与静态白名单配置见 [平台架构设计](docs/architecture/cloud-platform-v1.md#github-app-设备授权与仓库目录)。

### 配置工作模型

Puffin 支持两种配置方式（Web 配置中心优先，环境变量可作为默认回退）：

1. **可视化配置（推荐）**：打开左下角 **设置 → 模型配置**，直接新增并管理多个模型配置（内置 DeepSeek 官方、DeepSeek Responses 中转、OpenAI / 兼容中转、Claude / Anthropic 中转、本地 Ollama 快捷预设），一键切换默认模型。
2. **环境变量配置**：复制 [.env.example](.env.example) 为 `.env` 或在当前终端注入对应密钥与端点：
   - `PUFFIN_PROVIDER`：`deepseek` | `openai` | `anthropic` | `ollama`
   - DeepSeek：`PUFFIN_DEEPSEEK_API_BASE`、`PUFFIN_DEEPSEEK_MODEL`、`PUFFIN_DEEPSEEK_API_KEY`（使用 Responses 协议中转时额外设置 `PUFFIN_DEEPSEEK_PROTOCOL=responses`）
   - OpenAI / Anthropic 兼容：`PUFFIN_OPENAI_*`、`PUFFIN_ANTHROPIC_*`（共享中转密钥可配置 `PUFFIN_RIGHT_CODES_API_KEY`）
   - 完整模型协议对照见 [模型配置说明](docs/architecture/providers.md)。

---

## 命令行与安全沙箱

### 常用 CLI 命令

```sh
# 在独立 Git worktree 中运行四阶段任务并开启审批门禁
python -m puffin --worktree --cwd . --phases --approval ask -- "修复失败的测试并补充边界用例"

# 开启实验性严格零信任测试锁（检测到偷改存量断言或永真假测试时直接阻断远程 PR 发布）
python -m puffin --repo https://github.com/owner/repo --phases --test-lock strict --approval auto --publish -- "修复边界条件并补充回归单测"

# 开启实验性异构混排 + 红军盲审（DeepSeek 负责编码，Claude 负责 Plan 规划与独立 Diff 盲审）
python -m puffin --worktree --cwd . --phases --provider deepseek --blind-review strict --referee-provider anthropic --referee-model claude-sonnet-4-6 --plan-with-referee -- "重构鉴权中间件并补全异常测试"

# 开启多代理 Team 并行（最多 3 路子任务）
python -m puffin --worktree --cwd . --phases --team 3 -- "重构分页接口并同步更新 API 文档"

# 从指定 Run ID 断点续跑并覆盖步数/Token 预算
python -m puffin --resume RUN_ID --max-run-steps 120 --max-run-tokens 100000

# 针对已有草稿 PR 执行评审跟进回合
python -m puffin --follow-up ROOT_RUN_ID -- "按评审意见补充空值校验"

# 机器可读事件流（JSONL）与安全归档清理 worktree
python -m puffin --worktree --cwd . --json -- "检查配置校验逻辑"
python -m puffin --remove-worktree RUN_ID

# 查看全部参数
python -m puffin --help
```

### 安全边界与 Docker 无网隔离

- **回环绑定与白名单**：网关默认仅监听 `127.0.0.1`，并通过 `PUFFIN_PROJECTS` 与 `PUFFIN_REPO_ALLOWLIST` 约束可访问仓库范围。
- **凭据隔离与脱敏**：Git 认证通过 `GIT_ASKPASS` 注入，runner 会在 `run_shell` 子进程中过滤敏感环境变量，并在 trace/report 中自动脱敏（支持通过 `PUFFIN_SECRET_ENV_NAMES` 追加自定义脱敏变量名）。
- **Docker 无网沙箱**：默认 `sandbox: none` 在宿主机执行（适用于受信任仓库）。需要容器隔离时，在 Docker Desktop（Linux 容器模式）下加 `--sandbox docker`：

```powershell
.\.venv\Scripts\python.exe -m demo.run --smoke --sandbox docker
```

每个运行容器仅挂载自己的 worktree，以 `uid 1000` 运行，限制为 **2 CPU / 4 GiB 内存 / 512 进程**。默认按仓库画像选用 `python:3.13-slim` 或 `node:24-slim`（也可在 `.puffin/project.json` 中自定义 `image` 与可选 `setup_command`；依赖准备完成后立即断网并校验隔离状态，再进入代理执行）。设置 `PUFFIN_REQUIRE_SANDBOX=1` 可在网关层强制所有已配置项目开启沙箱。

---

## 目录结构

```text
.
├── puffin/                 # Python 零依赖核心引擎（四阶段编排、Team 并行、worktree/VCS、沙箱、安全、Skills）
├── gateway/                # NestJS + Express 本地网关（REST/SSE、GitHub App、舰队、雷达、CI Doctor、Workflow、模型配置）
├── web/                    # React 19 + Vite 前端控制台（会话流、审阅 Diff/影响面图、舰队中心、观测、设置中心）
├── desktop/                # Electron 35 桌面端壳（托管 Gateway、本地静态代理、无黑框启动脚本与图标资源）
├── demo/                   # 离线演示剧本、本地模拟 GitHub/GitLab 服务器与一键体验入口
├── benchmarks/             # 固定合同测试集、真实模型本地评测夹具与历史归档结果
├── docs/                   # 平台架构设计、模型协议说明、开发计划与审阅证据包
├── examples/mini-puffin/   # 精简教学版实现
├── scripts/                # 统一质检脚本（check.ps1）、桌面端构建脚本（puffin-desktop.ps1）与评测脚本
└── tests/                  # Python 单元测试、安全不变量测试、沙箱与多阶段集成测试
```

---

## 测试与评测记录

### 本地全量检查

```powershell
# 一键运行 Python、Gateway 与 Web 全部检查（PowerShell 7）
./scripts/check.ps1 -Gateway -Web

# 或分模块运行
ruff check .
pytest -q
npm --prefix gateway run lint
npm --prefix gateway test
npm --prefix web run lint
npm --prefix web run build
node --test desktop/server.test.cjs
```

### 最新回归基线（全栈更名为 Puffin 后）
- **Python**：`ruff check .` 0 警告/0 错误；`pytest -q` **475 passed**（5 skipped，0 failed）
- **Gateway**：`oxlint` 0 警告/0 错误；`npm --prefix gateway test` **82 passed**（0 failed）
- **Web & Desktop**：`oxlint` 0 警告/0 错误；`mock` 与 `real` 双模式构建通过；`desktop/server.test.cjs` 通过

### 历史基准评测归档

**脚本化 Harness 合同验证（2026-11-22）** — [逐项工件与复现方法](benchmarks/results/v1.1-2026-11-22/DATA_PROVENANCE.md)

| 评测维度 | 观测结果 |
| --- | --- |
| 固定任务 | `12 / 12` 通过 verifier 且全部在预算内完成 |
| 上下文压缩 | 12 组配置平均压缩率 `16.09%` |
| 工作记忆 | 关闭 / 启用工作记忆时重复读取分别为 `60` 次 / `0` 次 |
| 检查点恢复 | 恢复成功率 `90%`，错误接受率 `0%` |

**真实模型本地样例评测（2026-11-22）** — [Pro 原始结果与人工复核](benchmarks/results/real-2026-11-22/README.md) · [Flash 补测记录](benchmarks/results/real-2026-11-22-flash/README.md)

| 模型 | 评测规模 | 自动判定与人工复核结论 |
| --- | --- | --- |
| `deepseek-v4-pro` | 6 个任务，共 10 次运行，158,403 token（提交 `99ce9f5`） | 7 次达到交付条件；人工复核发现 `py-conflict` 有 1 次改写原断言导致漏报 |
| `deepseek-v4.1-flash` | 6 个任务，共 8 次运行，247,948 token（提交 `051480c`） | 7 次达到自动交付条件；人工复核发现 2 次 `py-conflict` 保留了原返回值、1 次 `py-docs-api` 仅修改文档 |

---

## 延伸文档

- [平台架构设计（cloud-platform-v1.md）](docs/architecture/cloud-platform-v1.md)
- [模型协议与配置说明（providers.md）](docs/architecture/providers.md)
- [开发计划与阶段验收记录（development-plan.md）](docs/architecture/development-plan.md)
- [界面与能力审阅包（review-pack）](docs/review-pack/README.md)
- [Web 控制台开发说明（web/README.md）](web/README.md)

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
