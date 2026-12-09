/**
 * Core domain types for the turn engine.
 *
 * The engine owns the truth: every change goes through a tool call, the
 * language model only produces prose and tool invocations.
 */

export type FactKind = 'world' | 'npc' | 'item' | 'event'

export interface CharacterState {
  name: string
  /** Who the character is in the story: role, background, appearance. */
  bio?: string
  level: number
  hp: number
  maxHp: number
  /** Attribute values, D&D-style 3–18. The check modifier is derived from them. */
  stats: Record<string, number>
}

export interface InventoryItem {
  name: string
  quantity: number
  tags?: string[]
}

export interface Fact {
  text: string
  kind: FactKind
  turn: number
}

export interface NpcState {
  name: string
  /** Who they are to the player: "трактирщик", "капитан стражи". */
  role?: string
  /** −2 hostile … 0 neutral … +2 allied. */
  attitude: number
  /** Free-form note that must survive future turns. */
  notes?: string
  updatedTurn: number
}

export type QuestStatus = 'active' | 'done' | 'failed'

export interface QuestState {
  title: string
  status: QuestStatus
  notes?: string
  updatedTurn: number
}

/** In-game clock: day 1 starts at 08:00 unless the campaign says otherwise. */
export interface WorldClock {
  day: number
  minute: number
}

export type FlagValue = string | number | boolean

export interface GameState {
  turn: number
  character: CharacterState
  inventory: InventoryItem[]
  facts: Fact[]
  journal: string[]
  location: string
  npcs: NpcState[]
  quests: QuestState[]
  flags: Record<string, FlagValue>
  clock: WorldClock
}

export interface Choice {
  text: string
  hint?: string
}

/** What the narrator must turn into prose. Produced by the director model. */
export interface ScenePlan {
  /** What actually happens: facts, not style. */
  outcome: string
  /** 3–5 mandatory story beats, in order. */
  beats: string[]
  /** Mood and pacing hint for the narrator. */
  tone?: string
  /** Explicit "do not" list (e.g. no new characters, no items). */
  forbid?: string[]
  choices: Choice[]
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export const DEFAULT_CLOCK: WorldClock = { day: 1, minute: 8 * 60 }

export function createInitialState(overrides: Partial<GameState> = {}): GameState {
  return {
    turn: 0,
    character: {
      name: 'Странник',
      level: 1,
      hp: 12,
      maxHp: 12,
      stats: { Сила: 10, Ловкость: 12, Воля: 12, Харизма: 10 },
    },
    inventory: [],
    facts: [],
    journal: [],
    location: 'Неизвестно',
    npcs: [],
    quests: [],
    flags: {},
    clock: { ...DEFAULT_CLOCK },
    ...overrides,
  }
}

export function cloneState(state: GameState): GameState {
  return {
    ...state,
    character: { ...state.character, stats: { ...state.character.stats } },
    inventory: state.inventory.map((item) => ({ ...item, tags: item.tags ? [...item.tags] : undefined })),
    facts: state.facts.map((fact) => ({ ...fact })),
    journal: [...state.journal],
    npcs: state.npcs.map((npc) => ({ ...npc })),
    quests: state.quests.map((quest) => ({ ...quest })),
    flags: { ...state.flags },
    clock: { ...state.clock },
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/**
 * Fills gaps in a state loaded from disk. Campaigns created before NPCs,
 * quests and the clock existed must keep working, and a hand-edited or
 * truncated `state_json` must never crash the game screen.
 */
export function normalizeState(value: unknown): GameState {
  const record = asRecord(value)
  const initial = createInitialState()
  const character = asRecord(record.character)

  const stats: Record<string, number> = { ...initial.character.stats }
  for (const [name, raw] of Object.entries(asRecord(character.stats))) {
    if (typeof raw === 'number' && Number.isFinite(raw)) stats[name] = raw
  }

  const inventory = asArray(record.inventory).flatMap((item) => {
    const entry = asRecord(item)
    const name = text(entry.name).trim()
    if (!name) return []
    const quantity = typeof entry.quantity === 'number' && entry.quantity > 0 ? Math.floor(entry.quantity) : 1
    const tags = asArray(entry.tags).filter((tag): tag is string => typeof tag === 'string')
    return [tags.length > 0 ? { name, quantity, tags } : { name, quantity }]
  })

  const facts = asArray(record.facts).flatMap((item) => {
    const entry = asRecord(item)
    const content = text(entry.text).trim()
    if (!content) return []
    const kind = entry.kind
    const validKind: FactKind = kind === 'world' || kind === 'npc' || kind === 'item' || kind === 'event' ? kind : 'event'
    return [{ text: content, kind: validKind, turn: typeof entry.turn === 'number' ? entry.turn : 0 }]
  })

  const npcs = asArray(record.npcs).flatMap((item) => {
    const entry = asRecord(item)
    const name = text(entry.name).trim()
    if (!name) return []
    const attitude = typeof entry.attitude === 'number' && Number.isFinite(entry.attitude) ? entry.attitude : 0
    return [
      {
        name,
        ...(text(entry.role).trim() ? { role: text(entry.role).trim() } : {}),
        attitude: Math.max(-2, Math.min(2, Math.round(attitude))),
        ...(text(entry.notes).trim() ? { notes: text(entry.notes).trim() } : {}),
        updatedTurn: typeof entry.updatedTurn === 'number' ? entry.updatedTurn : 0,
      },
    ]
  })

  const quests = asArray(record.quests).flatMap((item) => {
    const entry = asRecord(item)
    const title = text(entry.title).trim()
    if (!title) return []
    const status: QuestStatus =
      entry.status === 'done' || entry.status === 'failed' ? entry.status : 'active'
    return [
      {
        title,
        status,
        ...(text(entry.notes).trim() ? { notes: text(entry.notes).trim() } : {}),
        updatedTurn: typeof entry.updatedTurn === 'number' ? entry.updatedTurn : 0,
      },
    ]
  })

  const flags: Record<string, FlagValue> = {}
  for (const [key, raw] of Object.entries(asRecord(record.flags))) {
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') flags[key] = raw
  }

  const clockRecord = asRecord(record.clock)
  const day = typeof clockRecord.day === 'number' && clockRecord.day >= 1 ? Math.floor(clockRecord.day) : 1
  const minute =
    typeof clockRecord.minute === 'number' && clockRecord.minute >= 0 && clockRecord.minute < 24 * 60
      ? Math.floor(clockRecord.minute)
      : DEFAULT_CLOCK.minute

  const maxHp =
    typeof character.maxHp === 'number' && character.maxHp > 0
      ? Math.floor(character.maxHp)
      : initial.character.maxHp
  const hp =
    typeof character.hp === 'number' ? Math.max(0, Math.min(maxHp, Math.floor(character.hp))) : initial.character.hp
  const bio = text(character.bio).trim()

  return {
    turn: typeof record.turn === 'number' && record.turn >= 0 ? Math.floor(record.turn) : 0,
    character: {
      name: text(character.name, initial.character.name) || initial.character.name,
      ...(bio ? { bio } : {}),
      level: typeof character.level === 'number' && character.level >= 1 ? Math.floor(character.level) : 1,
      hp,
      maxHp,
      stats,
    },
    inventory,
    facts,
    journal: asArray(record.journal).filter((entry): entry is string => typeof entry === 'string'),
    location: text(record.location, initial.location) || initial.location,
    npcs,
    quests,
    flags,
    clock: { day, minute },
  }
}

/* ----------------------------- modules ----------------------------- */

export interface ToolModules {
  dice: boolean
  stats: boolean
  inventory: boolean
  world: boolean
}

export const DEFAULT_MODULES: ToolModules = {
  dice: true,
  stats: true,
  inventory: true,
  world: true,
}

export function normalizeModules(value: unknown): ToolModules {
  const record = asRecord(value)
  return {
    dice: typeof record.dice === 'boolean' ? record.dice : DEFAULT_MODULES.dice,
    stats: typeof record.stats === 'boolean' ? record.stats : DEFAULT_MODULES.stats,
    inventory: typeof record.inventory === 'boolean' ? record.inventory : DEFAULT_MODULES.inventory,
    world: typeof record.world === 'boolean' ? record.world : DEFAULT_MODULES.world,
  }
}
