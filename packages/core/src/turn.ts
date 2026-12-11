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
import { awardExperience, autoSpendNpcPoints, XP_AWARD } from './progression'
import { reconcileState } from './reconcile'
import { sanitizeNarration } from './sanitize'
import { executeTool, selectTools, toolMessages, toolSpecs } from './tools'
import { cloneState, DEFAULT_MODULES } from './types'

const DEFAULT_MAX_ROUNDS = 6
const DEFAULT_MAX_TOOL_CALLS = 12

function normalizeParagraph(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= 4),
  )
}

/** Word-set Jaccard similarity: rewrites of one scene score high, continuations low. */
function similarity(a: string, b: string): number {
  const left = words(a)
  const right = words(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared += 1
  return shared / (left.size + right.size - shared)
}

/**
 * Tool rounds often end with the model re-writing the scene it just wrote —
 * Qwen4 can produce three near-identical drafts while calling
 * dice.roll → character.update → choices.offer. A near-duplicate replaces the
 * previous text; genuinely new paragraphs are appended; paraphrases of an
 * existing paragraph are dropped instead of repeated.
 */
function mergeNarration(previous: string, incoming: string): string {
  const before = previous.trim()
  const after = incoming.trim()
  if (!before) return after
  if (!after) return before
  if (after.startsWith(before)) return after
  if (before.startsWith(after)) return before
  if (similarity(before, after) >= 0.35) return after

  const beforeParagraphs = before.split(/\n{2,}/).filter((paragraph) => paragraph.trim())
  const afterParagraphs = after.split(/\n{2,}/).filter((paragraph) => paragraph.trim())

  const seen = new Set(beforeParagraphs.map(normalizeParagraph))
  const additions = afterParagraphs.filter((paragraph) => {
    if (seen.has(normalizeParagraph(paragraph))) return false
    return !beforeParagraphs.some((entry) => similarity(entry, paragraph) >= 0.5)
  })
  return additions.length > 0 ? `${before}\n\n${additions.join('\n\n')}` : before
}

const NUDGE_MESSAGE =
  'Ты закончил описание сцены, но не предложил игроку действия. ' +
  'Вызови choices.offer с 3–4 конкретными вариантами прямо сейчас. Новый текст не пиши.'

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
  const tools: ToolDefinition[] = options.tools ?? selectTools(DEFAULT_MODULES)
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS
  const rng = options.rng ?? (() => Math.random())

  const previousState = cloneState(options.state)
  const state = cloneState(options.state)
  const context: ToolContext = { state, rng, choices: [] }

  const messages: ChatMessage[] = buildMessages(
    buildSystemPrompt(state, tools, {
      language: options.language === 'en' ? 'английском' : 'русском',
    }),
    options.history,
    options.playerAction,
  )
  const canon = options.context?.trim()
  if (canon) {
    // The book excerpt / premise is canon, but it is not part of the transcript.
    messages.splice(1, 0, { role: 'system', content: `ИСТОЧНИК / КОНТЕКСТ СЦЕНЫ:\n\n${canon}` })
  }
  const newMessages: ChatMessage[] = [{ role: 'user', content: options.playerAction }]
  const invocations: ToolInvocation[] = []

  let narration = ''
  let rounds = 0
  let endedBy: TurnResult['endedBy'] = 'max-rounds'

  const applyResponse = (round: number, response: ChatResponse): 'choices' | 'tool-limit' | null => {
    if (response.text.trim()) {
      options.onStatus?.('writing')
    }
    if (response.text) {
      const clean = sanitizeNarration(response.text)
      if (clean) narration = mergeNarration(narration, clean)
    }

    const assistant: ChatMessage = {
      role: 'assistant',
      content: response.text,
      ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
    }
    messages.push(assistant)
    newMessages.push(assistant)

    if (response.toolCalls.length > 0) options.onStatus?.('tools')

    let hitLimit = false
    for (const call of response.toolCalls) {
      if (invocations.length >= maxToolCalls) {
        hitLimit = true
        break
      }
      const invocation = executeTool(tools, call, context, round)
      invocations.push(invocation)
      options.onTool?.(invocation)
    }

    const roundMessages = toolMessages(invocations, response.toolCalls, round)
    messages.push(...roundMessages)
    newMessages.push(...roundMessages)

    if (hitLimit) return 'tool-limit'
    return context.choices.length > 0 ? 'choices' : null
  }

  for (let round = 1; round <= maxRounds; round += 1) {
    rounds = round
    options.onRound?.(round)
    options.onStatus?.('thinking')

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
      options.onStatus?.('choices')
      const nudge: ChatMessage = { role: 'user', content: NUDGE_MESSAGE }
      messages.push(nudge)
      newMessages.push(nudge)

      rounds += 1
      const request = {
        messages,
        tools: toolSpecs(offerTools),
        temperature: 0.2,
        maxTokens: 320,
        stream: false,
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
  // Living through a scene is worth experience; checks, quests and kills add
  // their own awards inside the tools.
  awardExperience(state, XP_AWARD.turn)

  const narrationText = sanitizeNarration(narration)
  const warningsSeed: string[] = []

  if (options.reconcile !== false && narrationText) {
    options.onStatus?.('audit')
    try {
      const applied = new Set(invocations.map((invocation) => `${invocation.name}|${invocation.arguments}`))
      const usedTools = new Set(invocations.filter((invocation) => invocation.ok).map((invocation) => invocation.name))
      const skipTools = new Set<string>()
      // Damage/healing and rest must not be applied twice if the narrator
      // already called the same tool with slightly different numbers.
      if (usedTools.has('character.update')) skipTools.add('character.update')
      if (usedTools.has('rest.take')) skipTools.add('rest.take')
      const repairs = await reconcileState({
        client: options.client,
        state,
        narration: narrationText,
        skip: applied,
        skipTools,
      })
      if (repairs.length > 0) invocations.push(...repairs)
    } catch (error) {
      warningsSeed.push(`Сверка состояния не удалась: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const warnings: string[] = [...warningsSeed]
  // The model spends companion points itself when it remembers; this keeps a
  // leveled companion from carrying unspent points forever when it forgets.
  autoSpendNpcPoints(state)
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
