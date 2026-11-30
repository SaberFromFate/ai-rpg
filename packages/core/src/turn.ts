import type {
  ChatMessage,
  ToolContext,
  ToolDefinition,
  ToolInvocation,
  TurnOptions,
  TurnResult,
} from './chat'
import { buildMessages, buildSystemPrompt } from './prompt'
import { executeTool, selectTools, toolMessages, toolSpecs } from './tools'
import { cloneState } from './types'

const DEFAULT_MAX_ROUNDS = 6
const DEFAULT_MAX_TOOL_CALLS = 12

/**
 * Runs one turn: model → tool calls → tool results → model, until the model
 * offers choices, stops calling tools, or hits the safety limits.
 *
 * The state passed in is never mutated; the result carries a new one.
 */
export async function runTurn(options: TurnOptions): Promise<TurnResult> {
  const tools: ToolDefinition[] = options.tools ?? selectTools({ stats: true, inventory: true })
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS
  const rng = options.rng ?? (() => Math.random())

  const previousState = cloneState(options.state)
  const state = cloneState(options.state)
  const context: ToolContext = { state, rng, choices: [] }

  const messages: ChatMessage[] = buildMessages(
    buildSystemPrompt(state, tools),
    options.history,
    options.playerAction,
  )
  const newMessages: ChatMessage[] = [{ role: 'user', content: options.playerAction }]
  const invocations: ToolInvocation[] = []

  let narration = ''
  let rounds = 0
  let endedBy: TurnResult['endedBy'] = 'max-rounds'

  for (let round = 1; round <= maxRounds; round += 1) {
    rounds = round

    const response = await options.client.chat({
      messages,
      tools: toolSpecs(tools),
      temperature: options.temperature,
      maxTokens: options.maxTokens,
    })

    if (response.text) {
      narration = narration ? `${narration}\n\n${response.text}` : response.text
    }

    const assistant: ChatMessage = {
      role: 'assistant',
      content: response.text,
      ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
    }
    messages.push(assistant)
    newMessages.push(assistant)

    if (response.toolCalls.length === 0) {
      endedBy = 'no-tools'
      break
    }

    for (const call of response.toolCalls) {
      if (invocations.length >= maxToolCalls) {
        endedBy = 'tool-limit'
        break
      }
      invocations.push(executeTool(tools, call, context, round))
    }

    const roundMessages = toolMessages(invocations, response.toolCalls, round)
    messages.push(...roundMessages)
    newMessages.push(...roundMessages)

    if (endedBy === 'tool-limit') break

    if (context.choices.length > 0) {
      endedBy = 'choices'
      break
    }
  }

  state.turn += 1

  return {
    narration: narration.trim(),
    choices: context.choices,
    invocations,
    previousState,
    state,
    messages: newMessages,
    rounds,
    endedBy,
  }
}
