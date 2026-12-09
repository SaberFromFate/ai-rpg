import type { ChatMessage, ToolContext, ToolDefinition, ToolInvocation } from './chat'
import type {
  CharacterBio,
  Choice,
  FactKind,
  FlagValue,
  QuestStatus,
  ScenePlan,
  ToolCall,
  ToolModules,
} from './types'

const FACT_KINDS: readonly FactKind[] = ['world', 'npc', 'item', 'event']

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function parseStats(value: unknown): Record<string, number> | undefined {
  const result: Record<string, number> = {}
  for (const [name, raw] of Object.entries(asRecord(value))) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      result[name.trim()] = Math.max(1, Math.min(30, Math.round(raw)))
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function mergeBio(existing: CharacterBio | undefined, value: unknown): CharacterBio | undefined {
  const patch = asRecord(value)
  if (Object.keys(patch).length === 0) return existing
  const merged: CharacterBio = { ...(existing ?? {}) }
  for (const key of ['gender', 'race', 'className', 'age', 'appearance', 'personality', 'background', 'goal', 'notes'] as const) {
    const next = asOptionalString(patch[key]) ?? asOptionalString(patch[key === 'className' ? 'class' : key])
    if (next !== undefined) merged[key] = next
  }
  if (Array.isArray(patch.traits)) {
    const traits = patch.traits
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .map((entry) => entry.trim())
      .slice(0, 12)
    if (traits.length > 0) merged.traits = traits
  }
  return Object.values(merged).some((entry) => entry !== undefined) ? merged : undefined
}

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

/** Adds or corrects the player's structured biography during play. */
export const characterProfile: ToolDefinition = {
  name: 'character.profile',
  description:
    'Set or refine the player character’s structured biography (gender, race, class, age, appearance, personality, ' +
    'background, goal, traits). Use it when the story reveals or changes who the hero is.',
  parameters: {
    type: 'object',
    properties: {
      profile: {
        type: 'object',
        properties: {
          gender: { type: 'string' },
          race: { type: 'string' },
          className: { type: 'string', description: 'Class or trade' },
          age: { type: 'string' },
          appearance: { type: 'string' },
          personality: { type: 'string' },
          background: { type: 'string' },
          goal: { type: 'string' },
          traits: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    required: ['profile'],
  },
  run(args, context) {
    const character = context.state.character
    character.profile = mergeBio(character.profile, args.profile)
    return { character: { ...character, stats: { ...character.stats } } }
  },
}

/**
 * Level-up is earned in the story, not granted by the player. The narrator calls
 * this after a milestone; stats grow from the biography, and HP grows with level.
 */
export const characterLevelUp: ToolDefinition = {
  name: 'character.level_up',
  description:
    'Raise the player character’s level after a real milestone (a completed arc, a hard victory, a meaningful vow). ' +
    'Increase attributes that fit the updated biography. Never raise more than one level at a time.',
  parameters: {
    type: 'object',
    properties: {
      levels: { type: 'integer', description: 'Usually 1' },
      statIncreases: {
        type: 'object',
        description: 'Attribute increments, e.g. {"Сила": 1, "Воля": 1}',
      },
      hpBonus: { type: 'integer', description: 'Extra max HP beyond the automatic growth' },
      reason: { type: 'string' },
    },
  },
  run(args, context) {
    const character = context.state.character
    const levels = Math.max(1, Math.min(3, Math.round(asNumber(args.levels, 'levels', 1))))
    character.level = Math.min(40, character.level + levels)
    const bonus = typeof args.hpBonus === 'number' ? Math.round(args.hpBonus) : 0
    character.maxHp = Math.max(1, character.maxHp + 3 * levels + Math.max(0, bonus))
    character.hp = character.maxHp
    const increases = asRecord(args.statIncreases)
    for (const [name, raw] of Object.entries(increases)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
      const current = character.stats[name] ?? 10
      character.stats[name] = Math.max(1, Math.min(30, current + Math.round(raw)))
    }
    return { level: character.level, maxHp: character.maxHp, character: { ...character, stats: { ...character.stats } } }
  },
}

/**
 * A rest restores the party and repairs carried equipment. Time passes, so a
 * long rest costs the world something; the narrator decides what wakes them.
 */
export const restTake: ToolDefinition = {
  name: 'rest.take',
  description:
    'Take a short or long rest: restores the player and party HP, repairs broken gear and advances the clock. ' +
    'Call it when the player sleeps, camps or spends a quiet hour tending wounds.',
  parameters: {
    type: 'object',
    properties: {
      hours: { type: 'integer', description: '1 for a short rest, 8 for a night' },
      reason: { type: 'string' },
    },
    required: ['hours'],
  },
  run(args, context) {
    const hours = Math.max(0.5, Math.min(24, Number(args.hours) || 1))
    const minutes = Math.round(hours * 60)
    const state = context.state
    const total = state.clock.minute + minutes
    state.clock.day += Math.floor(total / (24 * 60))
    state.clock.minute = total % (24 * 60)

    state.character.hp = state.character.maxHp
    const repaired: string[] = []
    for (const item of state.inventory) {
      if (!item.tags) continue
      const before = item.tags.length
      item.tags = item.tags.filter((tag) => !/сломан|поврежд|broken|damaged/i.test(tag))
      if (item.tags.length !== before) repaired.push(item.name)
      if (item.tags.length === 0) delete item.tags
    }
    const healedParty: string[] = []
    for (const npc of state.npcs) {
      if (!npc.party || !npc.alive) continue
      const maxHp = npc.maxHp ?? npc.hp
      if (maxHp !== undefined) npc.hp = maxHp
      healedParty.push(npc.name)
    }
    return {
      hours,
      clock: formatClock(state.clock.day, state.clock.minute),
      hp: state.character.hp,
      maxHp: state.character.maxHp,
      repaired,
      healedParty,
    }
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
    'Create or update a non-player character the player has met: role, attitude, relationship, structured bio, stats, ' +
    'party membership and life state. Use the same name to update an existing NPC. Dead NPCs must be marked alive=false.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      role: { type: 'string', description: 'Who they are, e.g. "трактирщик"' },
      attitude: {
        type: 'integer',
        description: 'How they feel about the player: −2 hostile, 0 neutral, +2 allied',
      },
      relationship: {
        type: 'string',
        description:
          'Relationship with the player: друг, возлюбленная, жена, муж, любовница, любовник, бывшая, бывший, наставник, соперник, враг, должник…',
      },
      notes: { type: 'string', description: 'What the player learned, promised or owes' },
      profile: {
        type: 'object',
        description: 'Structured bio: gender, race, className, age, appearance, personality, background, goal, traits[]',
        properties: {
          gender: { type: 'string' },
          race: { type: 'string' },
          className: { type: 'string', description: 'Class or trade' },
          age: { type: 'string' },
          appearance: { type: 'string' },
          personality: { type: 'string' },
          background: { type: 'string' },
          goal: { type: 'string' },
          traits: { type: 'array', items: { type: 'string' } },
        },
      },
      level: { type: 'integer' },
      hpDelta: { type: 'integer', description: 'Damage (negative) or healing (positive)' },
      maxHp: { type: 'integer' },
      stats: {
        type: 'object',
        description: 'Attribute values 3–18, e.g. {"Сила": 12, "Ловкость": 10}',
      },
      party: { type: 'boolean', description: 'Whether the NPC travels with the player' },
      alive: { type: 'boolean' },
    },
    required: ['name'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const attitude = args.attitude === undefined ? undefined : Math.max(-2, Math.min(2, Math.round(asNumber(args.attitude, 'attitude'))))
    const role = typeof args.role === 'string' ? args.role.trim() : ''
    const notes = typeof args.notes === 'string' ? args.notes.trim() : ''
    const relationship = asOptionalString(args.relationship)
    const stats = parseStats(args.stats)
    const bio = mergeBio(undefined, args.profile)

    const existing = context.state.npcs.find((npc) => npc.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      if (role) existing.role = role
      if (attitude !== undefined) existing.attitude = attitude
      if (notes) existing.notes = notes
      if (relationship) existing.relationship = relationship
      if (stats) existing.stats = { ...(existing.stats ?? {}), ...stats }
      if (args.profile !== undefined) existing.profile = mergeBio(existing.profile, args.profile)
      if (typeof args.level === 'number') existing.level = Math.max(1, Math.round(args.level))
      if (typeof args.maxHp === 'number') existing.maxHp = Math.max(1, Math.round(args.maxHp))
      if (typeof args.hpDelta === 'number') {
        const maxHp = existing.maxHp ?? existing.hp ?? 10
        const current = existing.hp ?? maxHp
        existing.hp = Math.max(0, Math.min(maxHp, current + Math.round(args.hpDelta)))
        if (existing.hp === 0) existing.alive = false
      }
      if (typeof args.party === 'boolean') existing.party = args.party && existing.alive !== false
      if (typeof args.alive === 'boolean') {
        existing.alive = args.alive
        if (!args.alive) {
          existing.party = false
          existing.hp = 0
        }
      }
      existing.updatedTurn = context.state.turn + 1
      return { npc: { ...existing } }
    }

    const npc = {
      name,
      ...(role ? { role } : {}),
      attitude: attitude ?? 0,
      ...(relationship ? { relationship } : {}),
      ...(bio ? { profile: bio } : {}),
      ...(stats ? { stats } : {}),
      ...(typeof args.level === 'number' ? { level: Math.max(1, Math.round(args.level)) } : {}),
      ...(typeof args.maxHp === 'number' ? { maxHp: Math.max(1, Math.round(args.maxHp)) } : {}),
      party: args.party === true,
      alive: args.alive !== false,
      ...(notes ? { notes } : {}),
      updatedTurn: context.state.turn + 1,
    }
    context.state.npcs.push(npc)
    return { npc: { ...npc } }
  },
}

/** Sets how an existing NPC is related to the player. */
export const npcRelationship: ToolDefinition = {
  name: 'npc.relationship',
  description:
    'Set or change the player’s relationship with a known NPC. Use exact words such as друг, жена, муж, любовница, ' +
    'любовник, бывшая, бывший, наставник, соперник, враг. This is shown next to the NPC and used in scenes.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      relationship: { type: 'string' },
      notes: { type: 'string' },
    },
    required: ['name', 'relationship'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const relationship = asString(args.relationship, 'relationship')
    const npc = context.state.npcs.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    if (!npc) throw new Error(`Знакомый «${name}» ещё не встречался`)
    npc.relationship = relationship
    const notes = asOptionalString(args.notes)
    if (notes) npc.notes = notes
    npc.updatedTurn = context.state.turn + 1
    return { npc: { ...npc } }
  },
}

/** Adds an NPC to the party or removes them from it. */
export const partySet: ToolDefinition = {
  name: 'party.set',
  description:
    'Add a known NPC to the player’s party or remove them. Party members travel with the player, show their stats and make saving throws.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      inParty: { type: 'boolean' },
    },
    required: ['name', 'inParty'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const inParty = args.inParty === true
    const npc = context.state.npcs.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    if (!npc) throw new Error(`Знакомый «${name}» ещё не встречался`)
    if (inParty && !npc.alive) throw new Error(`«${name}» погиб и не может вступить в команду`)
    npc.party = inParty
    npc.updatedTurn = context.state.turn + 1
    return { npc: { ...npc }, party: context.state.npcs.filter((entry) => entry.party && entry.alive).map((entry) => entry.name) }
  },
}

/** A saving throw for an NPC, using their own stats when known. */
export const npcCheck: ToolDefinition = {
  name: 'npc.check',
  description:
    'Roll a d20 saving throw for an NPC. Always call it before narrating whether a companion or acquaintance ' +
    'resists danger, keeps their nerve, lies convincingly or notices something. Uses the NPC’s stats; unknown stats count as 10.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      stat: { type: 'string', description: 'Attribute name, e.g. Воля or Ловкость' },
      dc: { type: 'integer' },
      reason: { type: 'string' },
    },
    required: ['name', 'stat', 'dc'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const stat = asString(args.stat, 'stat')
    const dc = Math.round(asNumber(args.dc, 'dc'))
    const npc = context.state.npcs.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    if (!npc) throw new Error(`Знакомый «${name}» ещё не встречался`)
    const attribute = npc.stats?.[stat] ?? 10
    const modifier = statModifier(attribute)
    const d20 = 1 + Math.floor(context.rng() * 20)
    const total = d20 + modifier
    return { name, stat, attribute, d20, modifier, total, dc, success: total >= dc, alive: npc.alive }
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

const DICE_TOOLS: ToolDefinition[] = [diceRoll, npcCheck]
const STAT_TOOLS: ToolDefinition[] = [characterUpdate, characterProfile, characterLevelUp]
const INVENTORY_TOOLS: ToolDefinition[] = [inventoryAdd, inventoryRemove, inventoryList]
const WORLD_TOOLS: ToolDefinition[] = [npcUpdate, npcRelationship, partySet, restTake, questLog, worldFlag, advanceTime]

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
