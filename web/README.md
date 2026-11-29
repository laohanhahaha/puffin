# Web 控制台

在仓库根目录运行 `python demo/run.py`，Vite 会把 `/api` 转发给回环地址上的网关。右侧查看本次运行的计划、验证轮次、变更、PR 正文和报告。侧栏底部显示连接状态和网关给出的数据来源。

| 入口 | 数据从哪里来 | 适用场景 |
|---|---|---|
| `python demo/run.py --mock` | 前端内置的三个仓库和预置事件 | 查看界面、切换演示速度 |
| `python demo/run.py` | 本机 Gateway、Python runner、脚本化模型与假 GitHub | 验证计划审批、同步检查和发布 |
| `python demo/run.py --provider deepseek` | 本机 Gateway、真实模型与临时本地仓库 | 只有本地提交的模型冒烟 |

独立调试时先启动 Gateway，在 `web` 中执行 `npm ci`、`npm run dev`。默认使用 mock。将 `VITE_GATEWAY` 设为 `real` 并设置 `PUFFIN_GATEWAY_PORT` 后重启 Vite 即可连接自己的网关。

`src/types.ts` 定义项目、运行、审批和交付的界面类型。`src/real/gateway.ts` 接收 SSE 初始 `state` 和后续 `run` 更新，`src/mock` 实现同一个客户端接口。`NewTask` 提交任务，`SessionList` 显示运行和口径，`Thread` 与 `ReviewPanel` 分别呈现过程和审阅材料。

在连接网关的控制台，Team 泳道可以打开子 run，评审历史可以回到上一回合。GitLab 草稿卡显示 MR 和项目内编号。观测页可核对父 run 的交付分母、失败类别和用量，流程页显示串行节点及待处理审批。Docker 隔离和事件来源取自运行记录。功能验收使用各阶段的本地夹具，默认演示提供上表中的入口。

[一键演示和架构图](../README.md) · [脚本化与真实模型的验收记录](../docs/review-pack/README.md)
