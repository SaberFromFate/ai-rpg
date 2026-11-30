import type {
  ChatMessage,
  ChatResponse,
  ToolContext,
  ToolDefinition,
  ToolInvocation,
  TurnOptions,
  TurnResult,
} from './chat'
import { buildMessages, buildSystemPrompt } from './prompt'
import { reconcileState } from './reconcile'
import { executeTool, selectTools, toolMessages, toolSpecs } from './tools'
import { cloneState } from './types'

const DEFAULT_MAX_ROUNDS = 6
const DEFAULT_MAX_TOOL_CALLS = 12

const NUDGE_MESSAGE =
  'Ты закончил описание сцены, но не предложил игроку действия. ' +
  'Вызови choices.offer с 3–4 конкретными вариантами прямо сейчас. Новый текст не пиши.'

/**
 * Models sometimes echo their tool calls into the prose, including multi-line
 * JSON. Those blocks are protocol noise, not story — drop them whole.
 */
function sanitizeNarration(text: string): string {
  const output: string[] = []
  let skipDepth = 0
  let skipping = false

  for (const line of text.split('\n')) {
    if (!skipping && /^\s*[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\s*\(/.test(line)) {
      skipping = true
      skipDepth = 0
    }

    if (skipping) {
      for (const char of line) {
        if (char === '(') skipDepth += 1
        else if (char === ')') skipDepth -= 1
      }
      if (skipDepth <= 0) skipping = false
      continue
    }

    output.push(line)
  }

  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Runs one turn: model → tool calls → tool results → model, until the model
 * offers choices, stops calling tools, or hits the safety limits.
 *
 * If the model ends the turn without `choices.offer`, one nudge is sent —
 * real models regularly "forget" to call it, and a turn without options is
 * a dead end for the player.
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

  const applyResponse = (round: number, response: ChatResponse): 'choices' | 'tool-limit' | null => {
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

    let hitLimit = false
    for (const call of response.toolCalls) {
      if (invocations.length >= maxToolCalls) {
        hitLimit = true
        break
      }
      invocations.push(executeTool(tools, call, context, round))
    }

    const roundMessages = toolMessages(invocations, response.toolCalls, round)
    messages.push(...roundMessages)
    newMessages.push(...roundMessages)

    if (hitLimit) return 'tool-limit'
    return context.choices.length > 0 ? 'choices' : null
  }

  for (let round = 1; round <= maxRounds; round += 1) {
    rounds = round

    const response = await options.client.chat({
      messages,
      tools: toolSpecs(tools),
      temperature: options.temperature,
      maxTokens: options.maxTokens,
    })

    const outcome = applyResponse(round, response)
    if (outcome) {
      endedBy = outcome
      break
    }

    if (response.toolCalls.length === 0) {
      endedBy = 'no-tools'
      break
    }
  }

  // Dead-end guard: a turn must offer something to do next.
  if (context.choices.length === 0 && endedBy !== 'tool-limit' && options.nudge !== false) {
    const offerTools = tools.filter((tool) => tool.name === 'choices.offer')
    if (offerTools.length > 0) {
      const nudge: ChatMessage = { role: 'user', content: NUDGE_MESSAGE }
      messages.push(nudge)
      newMessages.push(nudge)

      rounds += 1
      const request = {
        messages,
        tools: toolSpecs(offerTools),
        temperature: 0.2,
        maxTokens: 320,
      }

      let response: ChatResponse
      try {
        // Naming the tool is stricter than `required` and works with llama.cpp.
        response = await options.client.chat({ ...request, toolChoice: { name: 'choices.offer' } })
      } catch {
        response = await options.client.chat(request)
      }

      if (applyResponse(rounds, response) === 'choices') endedBy = 'choices'
    }
  }

  state.turn += 1

  const narrationText = sanitizeNarration(narration)
  const warningsSeed: string[] = []

  if (options.reconcile !== false && narrationText) {
    try {
      const applied = new Set(invocations.map((invocation) => `${invocation.name}|${invocation.arguments}`))
      const usedTools = new Set(invocations.filter((invocation) => invocation.ok).map((invocation) => invocation.name))
      const repairs = await reconcileState({
        client: options.client,
        state,
        narration: narrationText,
        skip: applied,
        // Damage already applied this turn must not be applied twice.
        skipTools: usedTools.has('character.update') ? new Set(['character.update']) : new Set(),
      })
      if (repairs.length > 0) invocations.push(...repairs)
    } catch (error) {
      warningsSeed.push(`Сверка состояния не удалась: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const warnings: string[] = [...warningsSeed]
  if (/\b\d{1,3}\s*\/\s*\d{1,3}\b/.test(narrationText)) {
    warnings.push('В прозе указано здоровье — проверь, применён ли character.update.')
  }
  const used = new Set(invocations.filter((invocation) => invocation.ok).map((invocation) => invocation.name))
  if (/\b(потерян|потерял|выронил|разбит|разбился|сломан)\b/i.test(narrationText)) {
    if (!used.has('inventory.remove')) {
      warnings.push('Проза сообщает о потере или поломке предмета, но inventory.remove не вызывался.')
    }
  }

  return {
    narration: narrationText,
    choices: context.choices,
    invocations,
    previousState,
    state,
    messages: newMessages,
    rounds,
    endedBy,
    warnings,
  }
}
