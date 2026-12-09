/**
 * Provider configuration lives in local storage (non-secret fields only).
 * API keys are kept in the OS keychain through Rust commands.
 */

export interface ProviderSettings {
  id: string
  label: string
  baseUrl: string
  model: string
  temperature: number
  maxTokens: number
  /** Context window of the model, in tokens; used by the game window meter. */
  contextWindow: number
  /** `null` means "not probed yet". */
  supportsTools: boolean | null
  /** Send `chat_template_kwargs.enable_thinking = false` (Qwen3-style models). */
  disableThinking: boolean
}

const STORAGE_KEY = 'airpg.providers.v1'

export const DEFAULT_PROVIDER: Omit<ProviderSettings, 'id'> = {
  label: '',
  baseUrl: '',
  model: '',
  temperature: 0.9,
  maxTokens: 2048,
  contextWindow: 32768,
  supportsTools: null,
  disableThinking: false,
}

export function newProviderId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `provider-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

function sanitize(value: unknown): ProviderSettings | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id : ''
  const label = typeof record.label === 'string' ? record.label : ''
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl : ''
  const model = typeof record.model === 'string' ? record.model : ''
  if (!id) return null

  return {
    id,
    label,
    baseUrl,
    model,
    temperature: typeof record.temperature === 'number' ? record.temperature : 0.9,
    maxTokens: typeof record.maxTokens === 'number' ? record.maxTokens : 2048,
    contextWindow:
      typeof record.contextWindow === 'number' && record.contextWindow > 0
        ? Math.round(record.contextWindow)
        : 32768,
    supportsTools: typeof record.supportsTools === 'boolean' ? record.supportsTools : null,
    disableThinking: record.disableThinking === true,
  }
}

export function loadProviders(): ProviderSettings[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(sanitize).filter((item): item is ProviderSettings => item !== null)
  } catch {
    return []
  }
}

export function saveProviders(providers: ProviderSettings[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(providers))
  } catch {
    /* storage unavailable */
  }
}

export function upsertProvider(providers: ProviderSettings[], next: ProviderSettings): ProviderSettings[] {
  const index = providers.findIndex((provider) => provider.id === next.id)
  if (index >= 0) {
    const copy = providers.slice()
    copy[index] = next
    return copy
  }
  return [...providers, next]
}
