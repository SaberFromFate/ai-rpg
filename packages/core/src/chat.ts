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
}

export interface ChatResponse {
  text: string
  toolCalls: ToolCall[]
  finishReason: string | null
}

export interface ChatClient {
  chat(request: ChatRequest): Promise<ChatResponse>
}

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
  name: string
  arguments: string
  ok: boolean
  result?: unknown
  error?: string
}

export function defaultRng(): () => number {
  return () => Math.random()
}
