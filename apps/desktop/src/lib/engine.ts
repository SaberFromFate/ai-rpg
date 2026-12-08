import {
  normalizeModules,
  normalizeState,
  runNarration,
  runTurn,
  selectTools,
  type ChatClient,
  type ChatMessage,
  type Choice,
  type GameState,
  type ToolInvocation,
  type ToolModules,
} from '@airpg/core'
import { chat, cancelChat, loadSecret, onChatDelta } from './tauri'
import { loadProviders, type ProviderSettings } from './providers'

const activeRequests = new Set<string>()

/** A generation stopped by the player, not a provider failure. */
export class CancelledError extends Error {
  constructor() {
    super('cancelled')
    this.name = 'CancelledError'
  }
}

function isCancelled(error: unknown): boolean {
  if (error instanceof CancelledError) return true
  const message = error instanceof Error ? error.message : String(error)
  return /отменён|cancelled|canceled|aborted/i.test(message)
}

/** Stops every in-flight completion started by the game screen. */
export async function cancelScene(): Promise<void> {
  const ids = [...activeRequests]
  activeRequests.clear()
  await Promise.all(ids.map((id) => cancelChat(id)))
}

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
      activeRequests.add(id)
      let stop: (() => void) | undefined
      // Internal calls (state audit, choices nudge) must not leak into the prose feed.
      if (onDelta && request.stream !== false) {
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
      } catch (error) {
        throw isCancelled(error) ? new CancelledError() : error
      } finally {
        activeRequests.delete(id)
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
  /** Tool modules enabled for this campaign. */
  modules?: ToolModules
  /** `false` forces the narration-only protocol (no tools). */
  tools?: boolean
  onDelta?: (text: string) => void
  onTool?: (invocation: ToolInvocation) => void
  /** A new tool round started: the streamed draft is no longer the current scene. */
  onRound?: (round: number) => void
  /** Called when a failed tool attempt has to be retried as plain narration. */
  onStreamReset?: () => void
}

export type SceneProtocol = 'tools' | 'narration' | 'fallback'

export interface SceneResult {
  narration: string
  choices: Choice[]
  raw: string
  protocol: SceneProtocol
  state: GameState
  invocations: ToolInvocation[]
  warnings: string[]
  endedBy?: string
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

function narrationFallbackChoices(locale: 'ru' | 'en'): Choice[] {
  return FALLBACK[locale].map((text) => ({ text }))
}

export async function runScene(request: SceneRequest): Promise<SceneResult> {
  const apiKey = await loadSecret(request.provider.id)
  const client = createClient(request.provider, apiKey, request.onDelta)
  const state = normalizeState(request.state)
  const turns = history(request.turns)

  if (request.tools !== false) {
    try {
      const result = await runTurn({
        client,
        state,
        history: turns,
        playerAction: request.action,
        context: request.context,
        language: request.locale,
        tools: selectTools(normalizeModules(request.modules)),
        temperature: request.provider.temperature,
        maxTokens: request.provider.maxTokens,
        onTool: request.onTool,
        onRound: request.onRound,
      })

      if (result.narration.trim()) {
        return {
          narration: result.narration,
          choices: result.choices.length > 0 ? result.choices : narrationFallbackChoices(request.locale),
          raw: result.narration,
          protocol: result.choices.length > 0 ? 'tools' : 'fallback',
          state: result.state,
          invocations: result.invocations,
          warnings: result.warnings,
          endedBy: result.endedBy,
        }
      }
    } catch (error) {
      if (isCancelled(error)) throw new CancelledError()
      // Tool calling is an extension: a provider that rejects tools (400) or a
      // model that cannot call them must still be playable.
      console.warn('Tool turn failed, falling back to narration:', error)
    }
    request.onStreamReset?.()
  }

  const narration = await runNarration({
    client,
    state,
    history: turns,
    playerAction: request.action,
    context: request.context,
    language: request.locale,
    fallbackChoices: FALLBACK[request.locale],
    temperature: request.provider.temperature,
    maxTokens: request.provider.maxTokens,
  })
  return {
    narration: narration.narration,
    choices: narration.choices.length > 0 ? narration.choices : narrationFallbackChoices(request.locale),
    raw: narration.raw,
    protocol: 'narration',
    state: { ...state, turn: state.turn + 1 },
    invocations: [],
    warnings: [],
  }
}
