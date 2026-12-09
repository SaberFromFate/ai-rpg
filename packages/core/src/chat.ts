import type { Choice, GameState, ScenePlan, ToolCall } from './types'

/** Minimal transport the engine needs. Implementations live outside core. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  name?: string
  toolCalls?: ToolCall[]
}

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string }

export interface ChatRequest {
  messages: ChatMessage[]
  tools: unknown[]
  temperature?: number
  maxTokens?: number
  /** `required` forces at least one call; `{name}` forces one specific tool. */
  toolChoice?: ToolChoice
  /** Set to false for internal calls (audit, nudge) that must not stream. */
  stream?: boolean
}

export interface ChatResponse {
  text: string
  toolCalls: ToolCall[]
  finishReason: string | null
}

export interface ChatClient {
  chat(request: ChatRequest): Promise<ChatResponse>
}

/** What the engine is doing right now, for the live status line. */
export type TurnStatus = 'thinking' | 'writing' | 'tools' | 'choices' | 'audit'

export interface ToolContext {
  state: GameState
  rng: () => number
  choices: Choice[]
  /** Set by `scene.plan` in director mode. */
  plan?: ScenePlan
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  run(args: Record<string, unknown>, context: ToolContext): unknown
}

export interface TurnOptions {
  client: ChatClient
  state: GameState
  /** Prior conversation (system prompt excluded; assembled by the caller). */
  history: ChatMessage[]
  playerAction: string
  /** Canon text (book excerpt, premise) appended as an extra system message. */
  context?: string
  /** Prose language; rules stay in the prompt's own language. */
  language?: 'ru' | 'en'
  /** Notified as soon as a tool has been executed, for live UI feedback. */
  onTool?: (invocation: ToolInvocation) => void
  /** Called before each model round; the UI drops the previous draft's stream. */
  onRound?: (round: number) => void
  /** Live phase label for the generating turn. */
  onStatus?: (status: TurnStatus) => void
  tools?: ToolDefinition[]
  maxRounds?: number
  maxToolCalls?: number
  temperature?: number
  maxTokens?: number
  rng?: () => number
  /** Send one reminder when the model ends a turn without offering choices. */
  nudge?: boolean
  /**
   * Run the post-turn state audit. On by default: RP-tuned models regularly
   * describe consequences without calling the matching tools.
   */
  reconcile?: boolean
}

export interface TurnResult {
  narration: string
  choices: Choice[]
  invocations: ToolInvocation[]
  previousState: GameState
  state: GameState
  /** Everything to append to the campaign history. */
  messages: ChatMessage[]
  rounds: number
  endedBy: 'choices' | 'no-tools' | 'max-rounds' | 'tool-limit'
  /** Soft consistency problems worth showing in the audit panel. */
  warnings: string[]
}

export interface ToolInvocation {
  round: number
  /** Provider call id, needed to pair the result with the assistant message. */
  callId?: string
  name: string
  arguments: string
  ok: boolean
  result?: unknown
  error?: string
}

export function defaultRng(): () => number {
  return () => Math.random()
}
