import {
  runNarration,
  type ChatClient,
  type ChatMessage,
  type Choice,
  type GameState,
} from '@airpg/core'
import { chat, loadSecret, onChatDelta } from './tauri'
import { loadProviders, type ProviderSettings } from './providers'

function requestId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

/** ChatClient over the Rust transport, with optional text streaming. */
function createClient(
  provider: ProviderSettings,
  apiKey: string | null,
  onDelta?: (text: string) => void,
): ChatClient {
  const config = {
    baseUrl: provider.baseUrl,
    apiKey,
    model: provider.model,
    temperature: provider.temperature,
    maxTokens: provider.maxTokens,
    disableThinking: provider.disableThinking,
  }

  return {
    async chat(request) {
      const id = requestId()
      let stop: (() => void) | undefined
      if (onDelta) {
        stop = await onChatDelta((incoming, text) => {
          if (incoming === id) onDelta(text)
        })
      }
      try {
        const outcome = await chat(
          id,
          config,
          request.messages as ChatMessage[],
          request.tools as unknown[],
          request.toolChoice,
        )
        return {
          text: outcome.text,
          toolCalls: outcome.toolCalls,
          finishReason: outcome.finishReason,
        }
      } finally {
        stop?.()
      }
    },
  }
}

export function activeProvider(providerId?: string | null): ProviderSettings | null {
  const providers = loadProviders().filter((item) => item.baseUrl.trim() && item.model.trim())
  if (providers.length === 0) return null
  if (providerId) {
    const found = providers.find((item) => item.id === providerId)
    if (found) return found
  }
  return providers[0]
}

export interface SceneRequest {
  provider: ProviderSettings
  state: GameState
  turns: Array<{ action: string; narration: string }>
  action: string
  context?: string
  locale: 'ru' | 'en'
  onDelta?: (text: string) => void
}

export interface SceneResult {
  narration: string
  choices: Choice[]
  raw: string
  protocol: 'block' | 'fallback'
}

const FALLBACK: Record<'ru' | 'en', string[]> = {
  ru: ['Осмотреться внимательнее', 'Идти дальше', 'Подождать и прислушаться'],
  en: ['Look around more carefully', 'Keep going', 'Wait and listen'],
}

/** Turns the persisted history into chat messages, capped to bound the context. */
function history(turns: Array<{ action: string; narration: string }>): ChatMessage[] {
  const recent = turns.slice(-6)
  const messages: ChatMessage[] = []
  for (const turn of recent) {
    messages.push({ role: 'user', content: turn.action })
    if (turn.narration.trim()) messages.push({ role: 'assistant', content: turn.narration })
  }
  return messages
}

export async function runScene(request: SceneRequest): Promise<SceneResult> {
  const apiKey = await loadSecret(request.provider.id)
  const client = createClient(request.provider, apiKey, request.onDelta)
  const result = await runNarration({
    client,
    state: request.state,
    history: history(request.turns),
    playerAction: request.action,
    context: request.context,
    language: request.locale,
    fallbackChoices: FALLBACK[request.locale],
    temperature: request.provider.temperature,
    maxTokens: request.provider.maxTokens,
  })
  return result
}
