import type { ModelEffortPreset, ModelProfile, ModelProtocol, ModelProvider, ModelReasoningEffort } from './types'

export const EFFORT_PRESET_LEVELS: Record<ModelEffortPreset, readonly ModelReasoningEffort[]> = {
  none: [],
  'off-low-high': ['off', 'low', 'medium', 'high'],
  'low-high': ['low', 'medium', 'high'],
  'off-high': ['off', 'minimal', 'low', 'medium', 'high'],
  'low-xhigh': ['low', 'medium', 'high', 'xhigh'],
  'off-xhigh': ['off', 'low', 'medium', 'high', 'xhigh'],
}

export const EFFORT_LABELS: Record<ModelReasoningEffort, string> = {
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: 'Max',
}

export const EFFORT_PRESET_LABELS: Record<ModelEffortPreset, string> = {
  none: '无思考档位',
  'off-low-high': '关 / 低 / 中 / 高',
  'low-high': '低 / 中 / 高',
  'off-high': '关 / 极低 / 低 / 中 / 高',
  'low-xhigh': '低 / 中 / 高 / Max',
  'off-xhigh': '关 / 低 / 中 / 高 / Max',
}

export const EFFORT_PRESET_SHORT: Record<ModelEffortPreset, string> = {
  none: '无思考',
  'off-low-high': '关~高',
  'low-high': '低~高',
  'off-high': '关~高',
  'low-xhigh': '低~Max',
  'off-xhigh': '关~Max',
}

const EFFORT_RANK: Record<ModelReasoningEffort, number> = {
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
}

export function inferModelCapabilities(modelId: string, provider?: ModelProvider): {
  effortPreset: ModelEffortPreset
  defaultEffort: ModelReasoningEffort
} {
  const id = modelId.trim().toLowerCase()
  if (!id) return { effortPreset: 'off-low-high', defaultEffort: 'medium' }

  if (/gpt-5\.4|gpt-5\.3|gpt-5\.2|gpt-5-pro|codex/.test(id)) {
    return { effortPreset: 'low-xhigh', defaultEffort: 'high' }
  }
  if (/gpt-5|^o[134](?:-|$)/.test(id)) {
    return { effortPreset: 'low-high', defaultEffort: 'medium' }
  }
  if (/claude-(?:opus|sonnet)-4|claude-3-7/.test(id)) {
    return { effortPreset: 'off-xhigh', defaultEffort: 'medium' }
  }
  if (/claude-haiku/.test(id)) {
    return { effortPreset: 'off-low-high', defaultEffort: 'low' }
  }
  if (/deepseek-r1|deepseek-reasoner|deepseek-v4|deepseek-v3\.2/.test(id)) {
    return { effortPreset: 'off-low-high', defaultEffort: 'medium' }
  }
  if (/gemini-3|gemini-2\.5/.test(id)) {
    return { effortPreset: 'off-high', defaultEffort: 'medium' }
  }
  if (/qwen3|qwq|r1/.test(id)) {
    return { effortPreset: 'off-low-high', defaultEffort: 'medium' }
  }
  if (/gpt-4o|gpt-4\.1|gpt-3\.5|deepseek-chat|llama-?3/.test(id)) {
    return { effortPreset: 'none', defaultEffort: 'off' }
  }
  if (provider === 'ollama') {
    return { effortPreset: 'off-low-high', defaultEffort: 'off' }
  }
  return { effortPreset: 'off-low-high', defaultEffort: 'medium' }
}

export function resolveModelEffortPreset(model?: Pick<ModelProfile, 'model' | 'provider' | 'effortPreset'>): ModelEffortPreset {
  if (!model) return 'off-low-high'
  if (model.effortPreset && model.effortPreset in EFFORT_PRESET_LEVELS) return model.effortPreset
  return inferModelCapabilities(model.model, model.provider).effortPreset
}

export function clampEffortToPreset(
  requested: ModelReasoningEffort | undefined,
  preset: ModelEffortPreset,
  fallback?: ModelReasoningEffort,
): ModelReasoningEffort {
  const levels = EFFORT_PRESET_LEVELS[preset]
  if (levels.length === 0) return 'off'
  const candidate = requested ?? fallback ?? 'medium'
  if (levels.includes(candidate)) return candidate
  const targetRank = EFFORT_RANK[candidate] ?? 3
  let best = levels[0]
  let bestDist = Math.abs(EFFORT_RANK[best] - targetRank)
  for (const level of levels) {
    const dist = Math.abs(EFFORT_RANK[level] - targetRank)
    if (dist < bestDist) {
      best = level
      bestDist = dist
    }
  }
  return best
}

export interface ApiProtocolChoice {
  id: string
  label: string
  provider: ModelProvider
  protocol?: ModelProtocol
  defaultBaseUrl: string
}

export const API_PROTOCOL_CHOICES: ApiProtocolChoice[] = [
  { id: 'openai-chat', label: 'OpenAI Chat Completions', provider: 'openai', protocol: 'chat', defaultBaseUrl: 'https://api.openai.com/v1' },
  { id: 'openai-responses', label: 'OpenAI Responses', provider: 'openai', protocol: 'responses', defaultBaseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic-messages', label: 'Anthropic Messages', provider: 'anthropic', protocol: 'messages', defaultBaseUrl: 'https://api.anthropic.com/v1' },
  { id: 'deepseek-messages', label: 'DeepSeek Messages（官方）', provider: 'deepseek', protocol: 'messages', defaultBaseUrl: 'https://api.deepseek.com/anthropic' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat Completions', provider: 'deepseek', protocol: 'chat', defaultBaseUrl: 'https://api.deepseek.com/v1' },
  { id: 'deepseek-responses', label: 'DeepSeek Responses（中转）', provider: 'deepseek', protocol: 'responses', defaultBaseUrl: 'https://api.deepseek.com/v1' },
  { id: 'ollama', label: 'Ollama 本地服务', provider: 'ollama', defaultBaseUrl: 'http://127.0.0.1:11434' },
]

export function protocolChoiceIdFor(provider: ModelProvider, protocol?: ModelProtocol): string {
  if (provider === 'ollama') return 'ollama'
  if (provider === 'anthropic') return 'anthropic-messages'
  if (provider === 'deepseek') {
    if (protocol === 'chat') return 'deepseek-chat'
    if (protocol === 'responses') return 'deepseek-responses'
    return 'deepseek-messages'
  }
  return protocol === 'chat' ? 'openai-chat' : 'openai-responses'
}

export function protocolShortLabel(provider: ModelProvider, protocol?: ModelProtocol): string {
  if (provider === 'ollama') return 'Ollama'
  if (provider === 'anthropic') return 'Anthropic Messages'
  if (provider === 'deepseek') {
    if (protocol === 'chat') return 'DeepSeek Chat'
    if (protocol === 'responses') return 'DeepSeek Responses'
    return 'DeepSeek Messages'
  }
  return protocol === 'chat' ? 'OpenAI Chat' : 'OpenAI Responses'
}

export interface ThirdPartyProviderPreset {
  providerId: string
  name: string
  protocolChoiceId: string
  baseUrl: string
  models: string[]
  hint: string
}

export const THIRD_PARTY_PRESETS: ThirdPartyProviderPreset[] = [
  {
    providerId: 'openai',
    name: 'OpenAI',
    protocolChoiceId: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-5.4', 'o4-mini'],
    hint: '官方 GPT-5 / o 系列',
  },
  {
    providerId: 'anthropic',
    name: 'Anthropic',
    protocolChoiceId: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6'],
    hint: 'Claude 4.6 官方接口',
  },
  {
    providerId: 'deepseek',
    name: 'DeepSeek',
    protocolChoiceId: 'deepseek-messages',
    baseUrl: 'https://api.deepseek.com/anthropic',
    models: ['deepseek-v4-pro', 'deepseek-v4.1-flash'],
    hint: 'DeepSeek 官方端点',
  },
  {
    providerId: 'openrouter',
    name: 'OpenRouter',
    protocolChoiceId: 'openai-chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['anthropic/claude-sonnet-4.6', 'openai/gpt-5.4'],
    hint: '聚合多厂商模型',
  },
  {
    providerId: 'siliconflow',
    name: '硅基流动',
    protocolChoiceId: 'openai-chat',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3.2', 'Qwen/Qwen3-Coder-480B-A35B-Instruct'],
    hint: '国内高速 OpenAI 兼容',
  },
  {
    providerId: 'ollama-local',
    name: '本地 Ollama',
    protocolChoiceId: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    models: ['qwen3.5:4b'],
    hint: '离线本机推理，免密钥',
  },
]
