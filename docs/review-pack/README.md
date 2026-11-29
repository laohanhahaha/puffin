# Puffin 审阅指南

## 项目介绍 · Project pitch

Puffin 把模型、测试命令和 Git 交付放进同一条可审阅的运行记录。运行 `python demo/run.py`，选择 `demo-owner/fixed`，从确认计划走到草稿 PR。可以在步骤与验证视图核对修复前后的测试输出，再查看最终 PR 正文。

## 架构与证据 · Architecture map

| 想核对什么 | 从哪里看 |
|---|---|
| 一次运行怎样经过 Web、网关、runner、Git | [组件图和时序](../../README.md#组件与运行流程)、[设计取舍](../architecture/cloud-platform-v1.md) |
| 工作树、远程发布、审批、验证和恢复的历史验收 | [开发计划与阶段报告](../architecture/development-plan.md) |
| 本地回归结果、组装环境和逐项时间 | 开发计划 §7–18 及其中列出的原始日志 |
| 离线演示的数据来源和预期结果 | [演示脚本](../../demo/run.py)、[剧本](../../demo/scenarios)、[界面截图](../../assets/screenshots) |
| 被拒绝的计划、缺失同步依据和可疑测试变更 | [演示证据](../../assets/screenshots/demo-missing-verification.png)、[可疑变更](../../assets/screenshots/demo-suspicious-verification.png) |

## 可以引用的实测数字 · Benchmark evidence

**脚本化回归，2026-11-22，Puffin `051480c`。** 剧本驱动的样例衡量相同输入下 harness 的行为。[复现与历史对照](../../benchmarks/results/v1.1-2026-11-22/DATA_PROVENANCE.md)

| 指标 | 结果 |
|---|---|
| 固定回归任务 | verifier 通过 12/12 |
| 上下文 | 12 组配置平均压缩 16.09% |
| 记忆 | 每种设置 60 次，重复读取从 60 次降到 0 次 |
| 恢复 | 10 题各 3 次，恢复成功率 90% |

**真实模型与本地样例，2026-11-22。** 每个模型可在其 JSONL 中按任务与重复序号核对。自动交付要求验证和同步检查通过。

| 模型 | 样例与结论 | 依据 |
|---|---|---|
| `deepseek-v4-pro` | 6 项作者编写的任务，共 10 次，7 次达到自动交付条件，累计 158403 token。一次 `py-conflict` 改写了原断言，人工复核发现漏报 | [Pro 汇总与人工核对](../../benchmarks/results/real-2026-11-22/README.md) |
| `deepseek-v4.1-flash` | 6 项任务共 8 次，7 次达到自动交付条件，累计 247948 token。两轮 `py-conflict` 的工作树仍返回 `OPEN`，第三轮 `py-docs-api` 只更新了文档 | [Flash 逐次记录](../../benchmarks/results/real-2026-11-22-flash/results.jsonl) · [人工复核](../../benchmarks/results/real-2026-11-22-flash/review.md) |

模型用量来自各次运行报告。归档缺少可核对的账单金额，因此费用未列数值。

2026-11-23，Windows 功能提交 `8a5c134` 上 Python 470 项通过、2 项真实 Docker 用例按配置跳过，网关 66 项通过，前端构建和 lint 通过。[开发计划 §17 的七份日志索引](../architecture/development-plan.md#17-gl-gitlab-mr3h)

## 单次运行工件 · Sample run artifact list

同一运行目录中的 `trace.jsonl` 保存事件顺序，`task_state.json` 保存任务状态，`report.json` 给出终态、测试与交付结果。网关在浏览器断线时可从这些工件恢复视图。

## 设计取舍

- **为什么 run 是执行单元？** 同一个 ID 贯穿 CLI 事件、worktree、审批、checkpoint、trace 和 report，重连后仍能定位同一次运行。
- **为什么 runner 用标准库？** 网关可直接启动指定的 Python 解释器，演示样例和 HTTP 客户端也能随 checkout 一起执行。
- **为什么单独审批发布？** 本地验证完成后，仍要确定远程分支、目标仓库和草稿 PR 内容，再执行远程写入。
- **哪些命令受隔离？** 默认使用宿主机，启用 Docker 后测试和 shell 在容器里运行，Git 认证与推送在宿主机处理。[设计 §13.6](../architecture/cloud-platform-v1.md#136-p1-s-执行隔离)
- **为什么用独立子 run？** 每项并行任务需要自己的工作树、预算和 trace。父 run 按计划顺序收集提交，发生冲突时能保留记录并串行重做。[设计 §13.8](../architecture/cloud-platform-v1.md#138-p2-team-并发)
- **为什么轮询 GitHub？** 个人电脑只需发起出站请求。网关用 ETag 和游标控制请求量，按项目授权并持久化去重。[设计 §13.7](../architecture/cloud-platform-v1.md#137-ev-事件触发)
- **为什么评审回合只允许快进？** 审批记录绑定当时的远程 head。远程分支有新提交时，快进检查保护协作者的修改。[设计 §13.5](../architecture/cloud-platform-v1.md#135-rv-pr-评审回合)
- **为什么流程串行？** 当前样例的后续评审依赖前一条 PR 和人工决定。串行节点的输入和已启动的 run 都可持久化，重启能从等待点继续。[设计 §13.10](../architecture/cloud-platform-v1.md#1310-p3-workflow)

### 按功能查看离线证据

以下截图来自脚本化模型、本地仓库和回环托管服务。每项的运行条件和原始工件索引见[开发计划 §11–17](../architecture/development-plan.md)。

| 核对动作 | 界面证据 |
|---|---|
| 查看同一 PR 的更新及运行的执行环境 | [评审回合](../../assets/screenshots/review-round.png) · [Docker 标识](../../assets/screenshots/docker-run.png) |
| 从 issue 评论追溯任务，打开独立子 run | [事件来源](../../assets/screenshots/event-trigger.png) · [Team 泳道](../../assets/screenshots/team-lanes.png) |
| 核对交付分母，查看审批后续节点 | [观测页](../../assets/screenshots/metrics.png) · [流程实例](../../assets/screenshots/workflow.png) |
| 检查 GitLab 项目内的草稿编号 | [草稿 MR](../../assets/screenshots/draft-mr.png) |
