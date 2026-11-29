# 模型配置

`--provider` 选择后端，`--model` 可以覆盖相应模型环境变量。真实调用用当前终端或进程注入密钥。下表示例保留配置名称，方便核查一次运行实际使用的模型。

| Provider | 接口 | 配置 |
|---|---|---|
| `ollama` | 本机 Ollama | `--host`、`--model` |
| `openai` | Responses | `PUFFIN_OPENAI_API_BASE`、`PUFFIN_OPENAI_MODEL`、`PUFFIN_OPENAI_API_KEY` |
| `anthropic` | Messages | `PUFFIN_ANTHROPIC_API_BASE`、`PUFFIN_ANTHROPIC_MODEL`、`PUFFIN_ANTHROPIC_API_KEY` |
| `deepseek` | Messages，或显式选择 Responses | `PUFFIN_DEEPSEEK_API_BASE`、`PUFFIN_DEEPSEEK_MODEL`、`PUFFIN_DEEPSEEK_PROTOCOL`、`PUFFIN_DEEPSEEK_API_KEY` |
| `scripted` | 本地剧本 | `--script` 指定 JSON |

本项目 Flash 评测采用下列 PowerShell 设置。`PUFFIN_DEEPSEEK_API_KEY` 需对应同一服务商与账户，运行时通过环境传递。

```powershell
$env:PUFFIN_DEEPSEEK_API_BASE='https://api.example.com/v1'
$env:PUFFIN_DEEPSEEK_MODEL='deepseek-v4.1-flash'
$env:PUFFIN_DEEPSEEK_PROTOCOL='responses'
python demo/run.py --provider deepseek
```

使用官方 Messages 后端时选 `messages` 或清除协议覆盖，使用对应端点与凭据。更多示例见仓库根目录的 `.env.example`。
