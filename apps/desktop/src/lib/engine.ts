import {
  normalizeModules,
  normalizeState,
  reconcileState,
  runDirectorTurn,
  runNarration,
  selectDirectorTools,
  splitNarration,
  type ChatClient,
  type ChatMessage,
  type Choice,
  type GameState,
  type ToolInvocation,
  type ToolModules,
  type TurnStatus,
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
          request.temperature,
          request.maxTokens,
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
  /** A new text piece starts: the streamed draft continues in a new paragraph. */
  onSegment?: () => void
  /** Live phase of the generation, shown above the streamed prose. */
  onStatus?: (status: TurnStatus) => void
  /**
   * Called when the engine discards a streamed draft: without an argument the
   * pending text is cleared completely (fallback to plain narration), with
   * `keep` it is rolled back to the already accepted pieces of the turn.
   */
  onStreamReset?: (keep?: string) => void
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

/**
 * Weak models ignore `choices.offer` and simply write "1. … 2. … 3. …" into
 * the prose. Keep the turn playable by lifting that last numbered list, instead
 * of replacing the model's ideas with the generic fallback.
 */
function choicesFromProse(text: string): Choice[] {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const tail = lines.slice(-12).join(' ')
  if (!tail) return []

  const marks: Array<{ number: number; start: number; end: number; markerStart: number }> = []
  const marker = /(?:^|\s)([1-9])[.)]\s+/g
  let match: RegExpExecArray | null
  while ((match = marker.exec(tail))) {
    marks.push({
      number: Number(match[1]),
      start: match.index + match[0].length,
      end: marker.lastIndex,
      markerStart: match.index,
    })
  }

  for (let index = 0; index < marks.length; index += 1) {
    if (marks[index].number !== 1) continue
    const picked: string[] = []
    let cursor = index
    for (let expected = 1; expected <= 5 && cursor < marks.length; expected += 1) {
      if (marks[cursor].number !== expected) break
      const stop = cursor + 1 < marks.length ? marks[cursor + 1].markerStart : tail.length
      const option = tail
        .slice(marks[cursor].start, stop)
        .replace(/\s+(?:Что ты делаешь|Что делать|Выбор действия|Варианты действий)\s*:?.*$/i, '')
        .trim()
        .replace(/[.;]+$/, '')
      if (option.length >= 3 && option.length <= 200) picked.push(option)
      cursor += 1
    }
    if (picked.length >= 2) return picked.map((option) => ({ text: option }))
  }
  return []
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
      // Director engine: the model decides the sequence of steps (rolls, prose,
      // dialogue, state changes) and focused writer calls carry them out.
      const result = await runDirectorTurn({
        client,
        state,
        history: turns,
        playerAction: request.action,
        context: request.context,
        language: request.locale,
        tools: selectDirectorTools(normalizeModules(request.modules)),
        temperature: request.provider.temperature,
        maxTokens: request.provider.maxTokens,
        onTool: request.onTool,
        onSegment: request.onSegment,
        onStreamReset: request.onStreamReset,
        onStatus: request.onStatus,
      })

      if (result.narration.trim()) {
        let narration = result.narration
        let choices = result.choices
        let protocol: SceneProtocol = result.choices.length > 0 ? 'tools' : 'fallback'
        if (choices.length === 0) {
          // A model that wrote a plain “### ВАРИАНТЫ” block instead of calling
          // choices.offer must not show that block inside the prose.
          const split = splitNarration(narration)
          if (split.choices.length >= 2) {
            narration = split.narration
            choices = split.choices
          } else {
            const proseChoices = choicesFromProse(narration)
            if (proseChoices.length > 0) choices = proseChoices
          }
        }
        return {
          narration,
          choices:
            choices.length > 0 ? choices : narrationFallbackChoices(request.locale),
          raw: result.narration,
          protocol,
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

  request.onStatus?.('writing')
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
  const proseChoices = choicesFromProse(narration.narration)
  // The narration-only protocol has no tool calls. Run the same state audit so
  // an item returned in the prose still reaches the inventory, a companion is
  // marked as party and a finished quest is closed.
  const nextState = normalizeState({ ...state, turn: state.turn + 1 })
  const invocations: ToolInvocation[] = []
  const warnings: string[] = []
  if (request.tools !== false) {
    try {
      invocations.push(
        ...(await reconcileState({
          client,
          state: nextState,
          narration: narration.narration,
        })),
      )
    } catch (error) {
      warnings.push(`Сверка состояния не удалась: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    narration: narration.narration,
    choices:
      narration.choices.length > 0
        ? narration.choices
        : proseChoices.length > 0
          ? proseChoices
          : narrationFallbackChoices(request.locale),
    raw: narration.raw,
    protocol: 'narration',
    state: nextState,
    invocations,
    warnings,
  }
}
