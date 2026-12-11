import type { ChatMessage, ToolContext, ToolDefinition, ToolInvocation } from './chat'
import {
  capitalizeLabel,
  mergeNpc,
  normalizeWorld,
  npcKey,
  sameNpcName,
  type CharacterBio,
  type Choice,
  type FactKind,
  type FlagValue,
  type NpcState,
  type QuestStatus,
  type ScenePlan,
  type ToolCall,
  type ToolModules,
  type WorldInfo,
} from './types'
import {
  XP_AWARD,
  awardExperience,
  ensureNpcStats,
  spendStatPoints,
  syncNpcLevel,
  xpToNext,
  STAT_POINTS_PER_LEVEL,
  HP_PER_LEVEL,
  MAX_LEVEL,
} from './progression'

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

/** Item names from models differ in extra spaces, quotes and case. */
function itemKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[«»"'`]/g, '')
    .replace(/\s+/g, ' ')
}

/** Finds a person by current name or by any name they were known under. */
function findNpc(npcs: NpcState[], name: string): NpcState | undefined {
  return npcs.find((npc) => sameNpcName(npc, name))
}

/**
 * Last line of defence against duplicate cards: when the story reveals a name,
 * models sometimes add a second sheet instead of renaming the first. A new
 * character that matches an existing party member's race and role is treated as
 * that same person.
 */
function findNpcTwin(npcs: NpcState[], candidate: { name: string; role?: string; profile?: CharacterBio; party: boolean; notes?: string }): NpcState | undefined {
  const race = candidate.profile?.race?.trim().toLowerCase()
  const role = (candidate.role ?? candidate.profile?.className ?? '').trim().toLowerCase()
  return npcs.find((npc) => {
    if (npc.alive === false) return false
    // Never fold two acquaintances together: two guards or two bandits can
    // share a race and a role and still be different people.
    if (!npc.party && !candidate.party) return false
    if (npc.party && candidate.party) {
      // “Она раскрыла имя — Шани” is direct evidence even without a race sheet.
      if (npcKey(npc.notes ?? '').includes(npcKey(candidate.name))) return true
      if (npcKey(candidate.notes ?? '').includes(npcKey(npc.name))) return true
    }
    if (!race) return false
    const otherRace = npc.profile?.race?.trim().toLowerCase()
    if (!otherRace || otherRace !== race) return false
    const otherRole = (npc.role ?? npc.profile?.className ?? '').trim().toLowerCase()
    if (role && otherRole && (otherRole.includes(role) || role.includes(otherRole))) return true
    // Two party members of the same race are far more likely to be one person
    // whose name was learned later than two different companions.
    return candidate.party && npc.party
  })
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
    const success = total >= dc
    const experience = awardExperience(
      context.state,
      success ? XP_AWARD.checkPassed : XP_AWARD.checkFailed,
    )
    return { stat, attribute, d20, modifier, total, dc, success, xp: experience.gained }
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
    const tags = Array.isArray(args.tags)
      ? args.tags.filter((tag): tag is string => typeof tag === 'string')
      : typeof args.tags === 'string'
        ? args.tags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean)
        : undefined
    const existing = context.state.inventory.find((item) => itemKey(item.name) === itemKey(name))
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
    const index = context.state.inventory.findIndex((item) => itemKey(item.name) === itemKey(name))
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
  description:
    'Change hit points or raise an attribute. Use negative hpDelta for damage and positive for healing. ' +
    'Attribute growth spends the character’s unspent points (2 per level); without points nothing is raised.',
  parameters: {
    type: 'object',
    properties: {
      hpDelta: { type: 'integer' },
      stat: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          value: { type: 'integer', description: 'New value' },
          points: { type: 'integer', description: 'Points to spend, defaults to value − current' },
        },
      },
    },
  },
  run(args, context) {
    const character = context.state.character
    if (args.hpDelta !== undefined) {
      const delta = Math.round(asNumber(args.hpDelta, 'hpDelta'))
      character.hp = Math.max(0, Math.min(character.maxHp, character.hp + delta))
    }
    let spent: { applied: number; value: number; statPoints: number } | undefined
    if (args.stat && typeof args.stat === 'object') {
      const record = args.stat as Record<string, unknown>
      const name = asString(record.name, 'stat.name')
      const value = Math.round(asNumber(record.value, 'stat.value'))
      const current = character.stats[name]
      if (current === undefined) throw new Error(`Неизвестная характеристика «${name}»`)
      const wanted = typeof record.points === 'number' ? Math.round(record.points) : Math.max(1, value - current)
      spent = spendStatPoints(character, name, wanted)
    }
    return {
      character: { ...character, stats: { ...character.stats } },
      ...(spent ? { stat: spent, statPoints: character.statPoints } : {}),
    }
  },
}

/** Story milestones are worth extra experience on top of the automatic awards. */
export const characterAwardXp: ToolDefinition = {
  name: 'character.award_xp',
  description:
    'Award experience for a real achievement: a solved mystery, a hard negotiation, a survived ambush, ' +
    'a promise kept. The party receives the same amount. Do not award XP for nothing.',
  parameters: {
    type: 'object',
    properties: {
      amount: { type: 'integer', description: '10–100 for a scene-sized achievement' },
      reason: { type: 'string' },
    },
    required: ['amount'],
  },
  run(args, context) {
    const amount = Math.max(0, Math.min(500, Math.round(asNumber(args.amount, 'amount'))))
    const result = awardExperience(context.state, amount)
    return {
      gained: result.gained,
      level: context.state.character.level,
      xp: context.state.character.xp,
      xpToNext: xpToNext(context.state.character.level),
      levels: result.levels,
      statPoints: context.state.character.statPoints,
      party: result.party,
    }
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
    'Each level grants max HP and 2 attribute points; spend them with statIncreases. Never raise more than one level at a time.',
  parameters: {
    type: 'object',
    properties: {
      levels: { type: 'integer', description: 'Usually 1' },
      statIncreases: {
        type: 'object',
        description: 'How to spend the new points, e.g. {"Сила": 1, "Воля": 1}',
      },
      hpBonus: { type: 'integer', description: 'Extra max HP beyond the automatic growth' },
      reason: { type: 'string' },
    },
  },
  run(args, context) {
    const character = context.state.character
    const levels = Math.max(1, Math.min(3, Math.round(asNumber(args.levels, 'levels', 1))))
    character.level = Math.min(MAX_LEVEL, character.level + levels)
    const bonus = typeof args.hpBonus === 'number' ? Math.round(args.hpBonus) : 0
    character.maxHp = Math.max(1, character.maxHp + HP_PER_LEVEL * levels + Math.max(0, bonus))
    character.hp = character.maxHp
    character.statPoints = (character.statPoints ?? 0) + STAT_POINTS_PER_LEVEL * levels
    const increases = asRecord(args.statIncreases)
    for (const [name, raw] of Object.entries(increases)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
      if (!(name in character.stats)) continue
      spendStatPoints(character, name, Math.round(raw))
    }
    return {
      level: character.level,
      maxHp: character.maxHp,
      statPoints: character.statPoints,
      character: { ...character, stats: { ...character.stats } },
    }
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
    'party membership and life state. Use the same name to update an existing NPC; if the story revealed a new name, ' +
    'pass previousName (or call npc.rename) instead of creating a second card.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Current name of the character' },
      previousName: {
        type: 'string',
        description: 'Name the character was stored under before this scene, if it changed',
      },
      aliases: {
        type: 'array',
        description: 'Other names, titles and nicknames the player knows',
        items: { type: 'string' },
      },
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
        description: 'Attribute values 3–18, e.g. {"Сила": 12, "Ловкость": 10}. Growth spends the NPC’s points.',
      },
      party: { type: 'boolean', description: 'Whether the NPC travels with the player' },
      alive: { type: 'boolean' },
    },
    required: ['name'],
  },
  run(args, context) {
    const name = asString(args.name, 'name')
    const previousName = asOptionalString(args.previousName)
    const attitude =
      args.attitude === undefined ? undefined : Math.max(-2, Math.min(2, Math.round(asNumber(args.attitude, 'attitude'))))
    const role = typeof args.role === 'string' ? args.role.trim() : ''
    const notes = typeof args.notes === 'string' ? args.notes.trim() : ''
    const relationship = capitalizeLabel(asOptionalString(args.relationship))
    const statsPatch = parseStats(args.stats)
    const bio = mergeBio(undefined, args.profile)
    const aliases = Array.isArray(args.aliases)
      ? args.aliases
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => entry.trim())
          .slice(0, 8)
      : []

    const state = context.state
    let existing = previousName ? findNpc(state.npcs, previousName) : undefined
    if (!existing) existing = findNpc(state.npcs, name)
    if (!existing) {
      existing = findNpcTwin(state.npcs, {
        name,
        role,
        profile: bio,
        party: args.party === true,
        notes,
      })
    }

    if (existing) {
      if (npcKey(existing.name) !== npcKey(name)) {
        const kept = [...(existing.aliases ?? []), existing.name]
        existing.name = name
        existing.aliases = kept
          .filter((alias) => npcKey(alias) !== npcKey(name))
          .filter((alias, index, all) => all.findIndex((entry) => npcKey(entry) === npcKey(alias)) === index)
          .slice(0, 8)
        if (existing.aliases.length === 0) delete existing.aliases
        // The new name may already exist as a separate card: fold it in.
        const duplicate = state.npcs.find((entry) => entry !== existing && npcKey(entry.name) === npcKey(name))
        if (duplicate) {
          mergeNpc(existing, duplicate)
          existing.name = name
          const index = state.npcs.indexOf(duplicate)
          if (index >= 0) state.npcs.splice(index, 1)
        }
      }
      if (aliases.length > 0) {
        const merged = [...(existing.aliases ?? []), ...aliases]
        existing.aliases = merged
          .filter((alias) => npcKey(alias) !== npcKey(name))
          .filter((alias, index, all) => all.findIndex((entry) => npcKey(entry) === npcKey(alias)) === index)
          .slice(0, 8)
      }
      if (role) existing.role = role
      if (attitude !== undefined) existing.attitude = attitude
      if (notes) existing.notes = notes
      if (relationship) existing.relationship = relationship
      if (args.profile !== undefined) existing.profile = mergeBio(existing.profile, args.profile)
      if (typeof args.maxHp === 'number') existing.maxHp = Math.max(1, Math.round(args.maxHp))
      if (typeof args.level === 'number') {
        const nextLevel = Math.max(1, Math.min(MAX_LEVEL, Math.round(args.level)))
        if (nextLevel > (existing.level ?? 1)) {
          const gained = nextLevel - (existing.level ?? 1)
          existing.level = nextLevel
          existing.maxHp = (existing.maxHp ?? 0) + HP_PER_LEVEL * gained
          existing.statPoints = (existing.statPoints ?? 0) + STAT_POINTS_PER_LEVEL * gained
          existing.hp = existing.maxHp
        } else {
          existing.level = nextLevel
        }
      }
      if (statsPatch) {
        if (!existing.stats) {
          existing.stats = statsPatch
        } else {
          const pool = { stats: existing.stats, statPoints: existing.statPoints }
          for (const [stat, value] of Object.entries(statsPatch)) {
            const current = pool.stats[stat]
            if (current === undefined) {
              pool.stats[stat] = value
              continue
            }
            if (value > current) spendStatPoints(pool, stat, value - current)
          }
          existing.statPoints = pool.statPoints
        }
      }
      if (typeof args.hpDelta === 'number') {
        const maxHp = existing.maxHp ?? existing.hp ?? 10
        const current = existing.hp ?? maxHp
        existing.hp = Math.max(0, Math.min(maxHp, current + Math.round(args.hpDelta)))
        if (existing.hp === 0) existing.alive = false
      }
      if (typeof args.party === 'boolean') {
        const wasParty = existing.party === true
        existing.party = args.party && existing.alive !== false
        if (existing.party && !wasParty && args.level === undefined) {
          syncNpcLevel(existing, state.character.level, state.character.xp)
        }
      }
      if (existing.party) ensureNpcStats(existing)
      if (typeof args.alive === 'boolean') {
        if (!args.alive && existing.alive !== false) {
          awardExperience(state, XP_AWARD.kill)
        }
        existing.alive = args.alive
        if (!args.alive) {
          existing.party = false
          existing.hp = 0
        }
      }
      existing.updatedTurn = state.turn + 1
      return { npc: { ...existing }, renamedFrom: previousName ?? null }
    }

    const npc: NpcState = {
      name,
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(role ? { role } : {}),
      attitude: attitude ?? 0,
      ...(relationship ? { relationship } : {}),
      ...(bio ? { profile: bio } : {}),
      ...(statsPatch ? { stats: statsPatch } : {}),
      ...(typeof args.level === 'number' ? { level: Math.max(1, Math.round(args.level)) } : {}),
      ...(typeof args.maxHp === 'number' ? { maxHp: Math.max(1, Math.round(args.maxHp)) } : {}),
      party: args.party === true,
      alive: args.alive !== false,
      ...(notes ? { notes } : {}),
      updatedTurn: state.turn + 1,
    }
    if (npc.party) ensureNpcStats(npc)
    if (npc.party && typeof args.level !== 'number') {
      syncNpcLevel(npc, state.character.level, state.character.xp)
    }
    state.npcs.push(npc)
    return { npc: { ...npc } }
  },
}

/** Renames a known NPC, keeping the old name as an alias instead of a second card. */
export const npcRename: ToolDefinition = {
  name: 'npc.rename',
  description:
    'Rename an existing NPC when the story reveals their real name or title. Never create a second card for the same person: ' +
    'call npc.rename with the name stored in the state and the newly learned name.',
  parameters: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Name stored in the state' },
      to: { type: 'string', description: 'New name learned in the scene' },
    },
    required: ['from', 'to'],
  },
  run(args, context) {
    const from = asString(args.from, 'from')
    const to = asString(args.to, 'to')
    const state = context.state
    const npc = findNpc(state.npcs, from)
    if (!npc) throw new Error(`Знакомый «${from}» ещё не встречался`)
    if (npcKey(npc.name) === npcKey(to)) return { npc: { ...npc }, unchanged: true }

    // The new name may already exist as a separate card: fold it in.
    const duplicate = state.npcs.find((entry) => entry !== npc && npcKey(entry.name) === npcKey(to))
    const oldName = npc.name
    npc.name = to
    npc.aliases = [...(npc.aliases ?? []), oldName]
      .filter((alias) => npcKey(alias) !== npcKey(to))
      .filter((alias, index, all) => all.findIndex((entry) => npcKey(entry) === npcKey(alias)) === index)
      .slice(0, 8)
    if (duplicate) {
      mergeNpc(npc, duplicate)
      npc.name = to
      const index = state.npcs.indexOf(duplicate)
      if (index >= 0) state.npcs.splice(index, 1)
    }
    npc.updatedTurn = state.turn + 1
    return { npc: { ...npc }, renamedFrom: oldName, merged: Boolean(duplicate) }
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
    const relationship = capitalizeLabel(asString(args.relationship, 'relationship')) ?? ''
    const npc = findNpc(context.state.npcs, name)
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
    const npc = findNpc(context.state.npcs, name)
    if (!npc) throw new Error(`Знакомый «${name}» ещё не встречался`)
    if (inParty && !npc.alive) throw new Error(`«${name}» погиб и не может вступить в команду`)
    const wasParty = npc.party === true
    npc.party = inParty
    if (inParty) {
      ensureNpcStats(npc)
      if (!wasParty) syncNpcLevel(npc, context.state.character.level, context.state.character.xp)
    }
    npc.updatedTurn = context.state.turn + 1
    return {
      npc: { ...npc },
      party: context.state.npcs.filter((entry) => entry.party && entry.alive).map((entry) => entry.name),
    }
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
    const npc = findNpc(context.state.npcs, name)
    if (!npc) throw new Error(`Знакомый «${name}» ещё не встречался`)
    ensureNpcStats(npc)
    const attribute = npc.stats?.[stat] ?? 10
    const modifier = statModifier(attribute)
    const d20 = 1 + Math.floor(context.rng() * 20)
    const total = d20 + modifier
    return { name: npc.name, stat, attribute, d20, modifier, total, dc, success: total >= dc, alive: npc.alive }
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
      const closed = existing.status === 'active' && status !== 'active'
      existing.status = status
      if (notes) existing.notes = notes
      existing.updatedTurn = context.state.turn + 1
      if (closed) {
        awardExperience(context.state, status === 'done' ? XP_AWARD.questDone : XP_AWARD.questFailed)
      }
      return { quest: { ...existing }, xp: closed ? (status === 'done' ? XP_AWARD.questDone : XP_AWARD.questFailed) : 0 }
    }

    const quest = { title, status, ...(notes ? { notes } : {}), updatedTurn: context.state.turn + 1 }
    context.state.quests.push(quest)
    return { quest: { ...quest } }
  },
}

/** Rewrites the structured world description when the story changes it for good. */
export const worldDescribe: ToolDefinition = {
  name: 'world.update',
  description:
    'Update the campaign’s structured world description when the story changes it globally: a city burns down, a ruler falls, ' +
    'magic stops working, a new faction appears. Pass only the fields that changed.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'World, region or city name' },
      era: { type: 'string', description: 'Era, technology, everyday life' },
      places: { type: 'string', description: 'Key places and geography' },
      factions: { type: 'string', description: 'Powers, factions, rulers, guilds' },
      rules: { type: 'string', description: 'What is possible and impossible: magic, gods, laws, taboos' },
      tone: { type: 'string', description: 'Genre, mood and style' },
      notes: { type: 'string', description: 'Anything else the narrator must keep in mind' },
    },
  },
  run(args, context) {
    const patch: WorldInfo = {}
    for (const key of ['name', 'era', 'places', 'factions', 'rules', 'tone', 'notes'] as const) {
      const value = asOptionalString(args[key])
      if (value) patch[key] = value
    }
    if (Object.keys(patch).length === 0) throw new Error('Нужно хотя бы одно поле мира')
    const next = { ...(context.state.world ?? {}), ...patch }
    context.state.world = normalizeWorld(next)
    return { world: context.state.world ?? null }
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
const STAT_TOOLS: ToolDefinition[] = [characterUpdate, characterProfile, characterLevelUp, characterAwardXp]
const INVENTORY_TOOLS: ToolDefinition[] = [inventoryAdd, inventoryRemove, inventoryList]
const WORLD_TOOLS: ToolDefinition[] = [
  npcUpdate,
  npcRename,
  npcRelationship,
  partySet,
  restTake,
  questLog,
  worldFlag,
  worldDescribe,
  advanceTime,
]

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
      // Pair by call id when the provider gave one: two calls to the same tool
      // in one round must receive their own results, not the first one.
      const call =
        calls.find((item) => invocation.callId && item.id === invocation.callId) ??
        calls.find((item) => item.name === invocation.name)
      const payload = invocation.ok ? invocation.result : { error: invocation.error }
      return {
        role: 'tool' as const,
        toolCallId: invocation.callId ?? call?.id ?? '',
        name: invocation.name,
        content: JSON.stringify(payload),
      }
    })
}
