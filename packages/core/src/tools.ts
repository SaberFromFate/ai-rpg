import type { ChatMessage, ToolContext, ToolDefinition, ToolInvocation } from './chat'
import type {
  Choice,
  FactKind,
  FlagValue,
  QuestStatus,
  ScenePlan,
  ToolCall,
  ToolModules,
} from './types'

const FACT_KINDS: readonly FactKind[] = ['world', 'npc', 'item', 'event']

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Поле «${field}» должно быть непустой строкой`)
  return value.trim()
}

function asNumber(value: unknown, field: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  const parsed = typeof value === 'string' ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    throw new Error(`Поле «${field}» должно быть числом`)
  }
  return parsed
}

/** D&D-style modifier: 10–11 → 0, 12–13 → +1, 8–9 → −1. */
export function statModifier(value: number): number {
  return Math.floor((value - 10) / 2)
}

function parseChoices(value: unknown): Choice[] {
  if (!Array.isArray(value)) throw new Error('Поле «options» должно быть массивом')
  const choices: Choice[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      choices.push({ text: item.trim() })
      continue
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const text = typeof record.text === 'string' ? record.text.trim() : ''
      if (!text) continue
      const hint = typeof record.hint === 'string' ? record.hint.trim() : undefined
      choices.push(hint ? { text, hint } : { text })
    }
  }
  if (choices.length === 0) throw new Error('Нужен хотя бы один вариант действия')
  return choices.slice(0, 5)
}

export const diceRoll: ToolDefinition = {
  name: 'dice.roll',
  description:
    'Roll a skill check with a d20 plus the attribute modifier. Always call this before narrating the outcome of a risky action; never invent dice results.',
  parameters: {
    type: 'object',
    properties: {
      stat: { type: 'string', description: 'Attribute name, e.g. Ловкость' },
      dc: { type: 'integer', description: 'Difficulty class' },
      reason: { type: 'string', description: 'Why the check happens' },
    },
    required: ['stat', 'dc'],
  },
  run(args, context) {
    const stat = asString(args.stat, 'stat')
    const dc = Math.round(asNumber(args.dc, 'dc'))
    const attribute = context.state.character.stats[stat]
    if (attribute === undefined) {
      throw new Error(`Неизвестная характеристика «${stat}». Доступны: ${Object.keys(context.state.character.stats).join(', ')}`)
    }
    const modifier = statModifier(attribute)
    const d20 = 1 + Math.floor(context.rng() * 20)
    const total = d20 + modifier
    return { stat, attribute, d20, modifier, total, dc, success: total >= dc }
  },
}

export const choicesOffer: ToolDefinition = {
  name: 'choices.offer',
  description:
    'Offer the player 3–4 concrete actions. Calling this tool ends the turn, so it must be the final tool call of a turn.',
  parameters: {
    type: 'object',
    properties: {
      options: {
        type: 'array',
        description: 'Action options shown to the player',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            hint: { type: 'string' },
          },
          required: ['text'],
        },
      },
    },
    required: ['options'],
  },
  run(args, context) {
    const options = parseChoices(args.options)
    context.choices.splice(0, context.choices.length, ...options)
    return { accepted: true, count: options.length }
  },
}

export const inventoryAdd: ToolDefinition = {
  name: 'inventory.add',
  description: 'Put an item into the character inventory. Use only for items that were actually acquired in the scene.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      quantity: { type: 'integer', description: 'Defaults to 1' },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['name'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const quantity = Math.max(1, Math.round(asNumber(args.quantity, 'quantity', 1)))
    const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === 'string') : undefined
    const existing = context.state.inventory.find((item) => item.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      existing.quantity += quantity
      if (tags?.length) existing.tags = tags
    } else {
      context.state.inventory.push(tags?.length ? { name, quantity, tags } : { name, quantity })
    }
    return { inventory: context.state.inventory.map((item) => ({ ...item })) }
  },
}

export const inventoryRemove: ToolDefinition = {
  name: 'inventory.remove',
  description: 'Remove an item from the inventory. Fails if the character does not have enough of it.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      quantity: { type: 'integer' },
    },
    required: ['name'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const quantity = Math.max(1, Math.round(asNumber(args.quantity, 'quantity', 1)))
    const index = context.state.inventory.findIndex((item) => item.name.toLowerCase() === name.toLowerCase())
    if (index < 0) throw new Error(`Предмета «${name}» нет в инвентаре`)
    const item = context.state.inventory[index]
    if (item.quantity < quantity) throw new Error(`В инвентаре только ${item.quantity} × «${name}»`)
    item.quantity -= quantity
    if (item.quantity === 0) context.state.inventory.splice(index, 1)
    return { inventory: context.state.inventory.map((entry) => ({ ...entry })) }
  },
}

export const inventoryList: ToolDefinition = {
  name: 'inventory.list',
  description: 'Read the current inventory.',
  parameters: { type: 'object', properties: {} },
  run(_args, context) {
    return { inventory: context.state.inventory.map((item) => ({ ...item })) }
  },
}

export const characterUpdate: ToolDefinition = {
  name: 'character.update',
  description: 'Change hit points or an attribute. Use negative hpDelta for damage and positive for healing.',
  parameters: {
    type: 'object',
    properties: {
      hpDelta: { type: 'integer' },
      stat: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'integer' } } },
    },
  },
  run(args, context) {
    const character = context.state.character
    if (args.hpDelta !== undefined) {
      const delta = Math.round(asNumber(args.hpDelta, 'hpDelta'))
      character.hp = Math.max(0, Math.min(character.maxHp, character.hp + delta))
    }
    if (args.stat && typeof args.stat === 'object') {
      const record = args.stat as Record<string, unknown>
      const name = asString(record.name, 'stat.name')
      const value = Math.round(asNumber(record.value, 'stat.value'))
      if (!(name in character.stats)) throw new Error(`Неизвестная характеристика «${name}»`)
      character.stats[name] = Math.max(1, Math.min(30, value))
    }
    return { character: { ...character, stats: { ...character.stats } } }
  },
}

export const factsRemember: ToolDefinition = {
  name: 'facts.remember',
  description: 'Store a fact about the world that must survive future turns (an NPC name, a promise, a discovered secret).',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string' },
      kind: { type: 'string', enum: ['world', 'npc', 'item', 'event'] },
    },
    required: ['text'],
  },
  run(args, context) {
    const text = asString(args.text, 'text')
    const kind = FACT_KINDS.includes(args.kind as FactKind) ? (args.kind as FactKind) : 'event'
    context.state.facts.push({ text, kind, turn: context.state.turn })
    return { facts: context.state.facts.length }
  },
}

export const journalAdd: ToolDefinition = {
  name: 'journal.add',
  description: 'Append a short line to the player journal.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  run(args, context) {
    const text = asString(args.text, 'text')
    context.state.journal.push(text)
    return { entries: context.state.journal.length }
  },
}

export const worldMove: ToolDefinition = {
  name: 'world.move',
  description: 'Move the character to another location.',
  parameters: {
    type: 'object',
    properties: { location: { type: 'string' } },
    required: ['location'],
  },
  run(args, context) {
    context.state.location = asString(args.location, 'location')
    return { location: context.state.location }
  },
}

export const npcUpdate: ToolDefinition = {
  name: 'npc.update',
  description:
    'Create or update a non-player character the player has met: role, attitude and a note that must survive future turns. ' +
    'Use the same name to update an existing NPC.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      role: { type: 'string', description: 'Who they are, e.g. "трактирщик"' },
      attitude: {
        type: 'integer',
        description: 'How they feel about the player: −2 hostile, 0 neutral, +2 allied',
      },
      notes: { type: 'string', description: 'What the player learned or promised' },
    },
    required: ['name'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const attitude = args.attitude === undefined ? undefined : Math.max(-2, Math.min(2, Math.round(asNumber(args.attitude, 'attitude'))))
    const role = typeof args.role === 'string' ? args.role.trim() : ''
    const notes = typeof args.notes === 'string' ? args.notes.trim() : ''

    const existing = context.state.npcs.find((npc) => npc.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      if (role) existing.role = role
      if (attitude !== undefined) existing.attitude = attitude
      if (notes) existing.notes = notes
      existing.updatedTurn = context.state.turn + 1
      return { npc: { ...existing } }
    }

    const npc = {
      name,
      ...(role ? { role } : {}),
      attitude: attitude ?? 0,
      ...(notes ? { notes } : {}),
      updatedTurn: context.state.turn + 1,
    }
    context.state.npcs.push(npc)
    return { npc: { ...npc } }
  },
}

const QUEST_STATUSES: readonly QuestStatus[] = ['active', 'done', 'failed']

export const questLog: ToolDefinition = {
  name: 'quest.log',
  description:
    'Add or update a quest (goal, promise or mystery). Use the same title to change its status or notes. ' +
    'Close quests with status "done" or "failed" — do not leave finished goals active.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      status: { type: 'string', enum: ['active', 'done', 'failed'] },
      notes: { type: 'string' },
    },
    required: ['title'],
  },
  run(args, context) {
    const title = asString(args.title, 'title')
    const status: QuestStatus = QUEST_STATUSES.includes(args.status as QuestStatus)
      ? (args.status as QuestStatus)
      : 'active'
    const notes = typeof args.notes === 'string' ? args.notes.trim() : ''

    const existing = context.state.quests.find((quest) => quest.title.toLowerCase() === title.toLowerCase())
    if (existing) {
      existing.status = status
      if (notes) existing.notes = notes
      existing.updatedTurn = context.state.turn + 1
      return { quest: { ...existing } }
    }

    const quest = { title, status, ...(notes ? { notes } : {}), updatedTurn: context.state.turn + 1 }
    context.state.quests.push(quest)
    return { quest: { ...quest } }
  },
}

export const worldFlag: ToolDefinition = {
  name: 'world.flag',
  description:
    'Set a persistent world flag (door opened, guard alerted, ritual started) so later turns remember it. ' +
    'Pass value null to clear the flag.',
  parameters: {
    type: 'object',
    properties: {
      key: { type: 'string', description: 'Short stable identifier, e.g. "door_opened"' },
      value: {
        type: ['string', 'number', 'boolean', 'null'],
        description: 'Flag value; null removes the flag',
      },
    },
    required: ['key'],
  },
  run(args, context) {
    const key = asString(args.key, 'key')
    const value = args.value
    if (value === null || value === undefined) {
      delete context.state.flags[key]
      return { key, cleared: true }
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new Error(`Флаг <${key}> должен быть строкой, числом, true/false или null`)
    }
    context.state.flags[key] = value as FlagValue
    return { key, value }
  },
}

function formatClock(day: number, minute: number): string {
  const hours = Math.floor(minute / 60)
  const minutes = minute % 60
  return `день ${day}, ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

export const advanceTime: ToolDefinition = {
  name: 'world.advance_time',
  description:
    'Advance the in-game clock after a rest, a journey or a long conversation. ' +
    'Use 0 for a quick glance, 60 for an hour, 480 for a night of sleep.',
  parameters: {
    type: 'object',
    properties: {
      minutes: { type: 'integer', description: 'Minutes to advance, 0–10080' },
      reason: { type: 'string', description: 'What took the time' },
    },
    required: ['minutes'],
  },
  run(args, context) {
    const minutes = Math.max(0, Math.min(10080, Math.round(asNumber(args.minutes, 'minutes'))))
    const total = context.state.clock.minute + minutes
    context.state.clock.day += Math.floor(total / (24 * 60))
    context.state.clock.minute = total % (24 * 60)
    return { clock: formatClock(context.state.clock.day, context.state.clock.minute), advanced: minutes }
  },
}

export const scenePlan: ToolDefinition = {
  name: 'scene.plan',
  description:
    'Describe what happens in this scene: the outcome, mandatory beats, tone and the player choices. ' +
    'Calling this ends the turn. Do not write prose.',
  parameters: {
    type: 'object',
    properties: {
      outcome: { type: 'string', description: 'What happened, facts only, 1–3 sentences' },
      beats: {
        type: 'array',
        description: '3–5 mandatory story beats the narrator must cover, in order',
        items: { type: 'string' },
      },
      tone: { type: 'string', description: 'Mood and pacing hint' },
      forbid: {
        type: 'array',
        description: 'What the narrator must not do in this scene',
        items: { type: 'string' },
      },
      choices: {
        type: 'array',
        description: '3–4 actions offered to the player',
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, hint: { type: 'string' } },
          required: ['text'],
        },
      },
    },
    required: ['outcome', 'beats', 'choices'],
  },
  run(args, context) {
    const outcome = asString(args.outcome, 'outcome')
    const beats = Array.isArray(args.beats)
      ? args.beats
          .filter((beat): beat is string => typeof beat === 'string' && beat.trim().length > 0)
          .map((beat) => beat.trim())
      : []
    if (beats.length === 0) throw new Error('Нужен хотя бы один beat сцены')

    const choices = parseChoices(args.choices)
    const plan: ScenePlan = { outcome, beats, choices }
    if (typeof args.tone === 'string' && args.tone.trim()) plan.tone = args.tone.trim()
    if (Array.isArray(args.forbid)) {
      const forbid = args.forbid.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      if (forbid.length > 0) plan.forbid = forbid
    }

    context.plan = plan
    context.choices.splice(0, context.choices.length, ...choices)
    return { accepted: true, beats: beats.length, choices: choices.length }
  },
}

const BASE_TOOLS: ToolDefinition[] = [
  choicesOffer,
  factsRemember,
  journalAdd,
  worldMove,
]

const DICE_TOOLS: ToolDefinition[] = [diceRoll]
const STAT_TOOLS: ToolDefinition[] = [characterUpdate]
const INVENTORY_TOOLS: ToolDefinition[] = [inventoryAdd, inventoryRemove, inventoryList]
const WORLD_TOOLS: ToolDefinition[] = [npcUpdate, questLog, worldFlag, advanceTime]

/** Modules are just tool subsets: disabled modules are invisible to the model. */
export function selectTools(modules: ToolModules): ToolDefinition[] {
  return [
    ...BASE_TOOLS,
    ...(modules.dice ? DICE_TOOLS : []),
    ...(modules.stats ? STAT_TOOLS : []),
    ...(modules.inventory ? INVENTORY_TOOLS : []),
    ...(modules.world ? WORLD_TOOLS : []),
  ]
}

/**
 * Director mode: the model plans the scene through `scene.plan` instead of
 * writing prose. `choices.offer` is replaced by the choices inside the plan.
 */
export function selectDirectorTools(modules: ToolModules): ToolDefinition[] {
  return [...selectTools(modules).filter((tool) => tool.name !== 'choices.offer'), scenePlan]
}

/** OpenAI-compatible tool schema array. */
export function toolSpecs(tools: ToolDefinition[]): unknown[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
}

export function executeTool(
  tools: ToolDefinition[],
  call: ToolCall,
  context: ToolContext,
  round: number,
): ToolInvocation {
  const definition = tools.find((tool) => tool.name === call.name)
  if (!definition) {
    return {
      round,
      callId: call.id,
      name: call.name,
      arguments: call.arguments,
      ok: false,
      error: `Неизвестный инструмент «${call.name}»`,
    }
  }

  let args: Record<string, unknown>
  try {
    const parsed = call.arguments?.trim() ? JSON.parse(call.arguments) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Аргументы должны быть JSON-объектом')
    }
    args = parsed as Record<string, unknown>
  } catch (error) {
    return {
      round,
      callId: call.id,
      name: call.name,
      arguments: call.arguments,
      ok: false,
      error: `Не удалось разобрать аргументы: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  try {
    const result = definition.run(args, context)
    return { round, callId: call.id, name: call.name, arguments: call.arguments, ok: true, result }
  } catch (error) {
    return {
      round,
      callId: call.id,
      name: call.name,
      arguments: call.arguments,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Turns tool invocations into `tool` messages the model can read back. */
export function toolMessages(invocations: ToolInvocation[], calls: ToolCall[], round: number): ChatMessage[] {
  return invocations
    .filter((invocation) => invocation.round === round)
    .map((invocation) => {
      const call = calls.find((item) => item.name === invocation.name)
      const payload = invocation.ok ? invocation.result : { error: invocation.error }
      return {
        role: 'tool' as const,
        toolCallId: invocation.callId ?? call?.id ?? '',
        name: invocation.name,
        content: JSON.stringify(payload),
      }
    })
}
