import type { Choice, GameState, ToolCall } from './types'

/** Minimal transport the engine needs. Implementations live outside core. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  name?: string
  toolCalls?: ToolCall[]
}

export interface ChatRequest {
  messages: ChatMessage[]
  tools: unknown[]
  temperature?: number
  maxTokens?: number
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
