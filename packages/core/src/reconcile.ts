import type { ChatClient, ChatMessage, ToolContext, ToolInvocation } from './chat'
import { executeTool, selectTools, toolSpecs } from './tools'
import { stateSummary } from './prompt'
import { DEFAULT_MODULES, type GameState } from './types'

const RECONCILE_PROMPT = [
  'Ты — аудитор состояния игры. На входе текст только что отыгранной сцены и состояние после неё.',
  'Выпиши ТОЛЬКО изменения, которые прямо следуют из текста, но ещё не отражены в состоянии:',
  '- персонаж получил или потерял предмет → inventory.add / inventory.remove;',
  '- получил ранение, лечение или потратил силы → character.update;',
  '- стало известно важное имя, обещание или тайна → facts.remember.',
  'Если текст не требует изменений — не вызывай ничего. Не пиши прозу, не вызывай dice.roll, world.move и choices.offer.',
].join('\n')

const REPAIR_TOOLS = new Set(['inventory.add', 'inventory.remove', 'character.update', 'facts.remember'])

export interface ReconcileOptions {
  client: ChatClient
  state: GameState
  narration: string
  maxCalls?: number
  /** `name|arguments` keys already applied this turn — never repeat them. */
  skip?: Set<string>
  /** Tools that already ran this turn; their repairs would double-apply. */
  skipTools?: Set<string>
}

function callKey(name: string, args: string): string {
  return `${name}|${args}`
}

/**
 * Safety net for models that describe consequences in prose but forget to call
 * the matching tools. It never invents anything: the audit only sees the scene
 * text and the current state, and every change still goes through the registry.
 */
export async function reconcileState(options: ReconcileOptions): Promise<ToolInvocation[]> {
  const narration = options.narration.trim()
  if (!narration) return []

  const tools = selectTools(DEFAULT_MODULES).filter((tool) => REPAIR_TOOLS.has(tool.name))
  const messages: ChatMessage[] = [
    { role: 'system', content: RECONCILE_PROMPT },
    {
      role: 'user',
      content: `СОСТОЯНИЕ:\n${stateSummary(options.state)}\n\nТЕКСТ СЦЕНЫ:\n${narration}`,
    },
  ]

  const response = await options.client.chat({
    messages,
    tools: toolSpecs(tools),
    temperature: 0,
    maxTokens: 320,
    stream: false,
  })

  if (response.toolCalls.length === 0) return []

  const context: ToolContext = { state: options.state, rng: () => 0.5, choices: [] }
  const limit = options.maxCalls ?? 4
  const invocations: ToolInvocation[] = []

  for (const call of response.toolCalls) {
    if (invocations.length >= limit) break
    if (!REPAIR_TOOLS.has(call.name)) continue
    if (options.skipTools?.has(call.name)) continue
    if (options.skip?.has(callKey(call.name, call.arguments))) continue
    invocations.push(executeTool(tools, call, context, 0))
  }

  return invocations
}
