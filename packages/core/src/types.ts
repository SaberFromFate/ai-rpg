/**
 * Core domain types for the turn engine.
 *
 * The engine owns the truth: every change goes through a tool call, the
 * language model only produces prose and tool invocations.
 */

export type FactKind = 'world' | 'npc' | 'item' | 'event'

export interface CharacterBio {
  /** Пол / gender identity. */
  gender?: string
  race?: string
  /** Class or trade: "воин", "вор", "жрица". */
  className?: string
  age?: string
  appearance?: string
  personality?: string
  background?: string
  goal?: string
  traits?: string[]
  notes?: string
}

/** Standard attributes every character sheet starts with, in display order. */
export const DEFAULT_STATS: ReadonlyArray<string> = [
  'Сила',
  'Ловкость',
  'Воля',
  'Интеллект',
  'Мудрость',
  'Харизма',
]

/** Hard ceiling for the player and the party. */
export const MAX_LEVEL = 40

/** Every attribute starts at this value; the starting pool is attributes × 15. */
export const STAT_BASE_PER_ATTRIBUTE = 15
/** Free attribute points granted by one level. */
export const STAT_POINTS_PER_LEVEL = 2
/** Max HP added by one level. */
export const HP_PER_LEVEL = 4
/** Max HP of a level-1 character. */
export const BASE_MAX_HP = 15

/** Total attribute budget at a level: attributes × 15, plus 2 per level. */
export function statPoolForLevel(level: number): number {
  const safe = Math.max(1, Math.min(MAX_LEVEL, Math.round(level)))
  return DEFAULT_STATS.length * STAT_BASE_PER_ATTRIBUTE + (safe - 1) * STAT_POINTS_PER_LEVEL
}

export interface CharacterState {
  name: string
  /** Free-form summary kept for old saves and short labels. */
  bio?: string
  /** Structured biography: gender, race, class, personality, goals. */
  profile?: CharacterBio
  level: number
  /** Experience earned inside the current level. */
  xp: number
  /** Unspent attribute points: +2 per level. */
  statPoints: number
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
  /** Names the NPC was known by earlier; the model renames instead of duplicating. */
  aliases?: string[]
  /** Who they are to the player: "трактирщик", "капитан стражи". */
  role?: string
  /** −2 hostile … 0 neutral … +2 allied. */
  attitude: number
  /** Relationship label: друг, жена, любовница, бывший, наставник… */
  relationship?: string
  /** Structured biography, shown in the people panel. */
  profile?: CharacterBio
  /** Stats matter for saving throws and are shown only while in the party. */
  level?: number
  /** Experience inside the current level, mirroring the player's XP. */
  xp?: number
  /** Unspent attribute points, distributed by the model. */
  statPoints?: number
  hp?: number
  maxHp?: number
  stats?: Record<string, number>
  /** True while the NPC travels with the player. */
  party: boolean
  /** Dead acquaintances move to a separate list. */
  alive: boolean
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

/**
 * Structured world description. It is canon for the narrator and can be
 * rewritten by the model when the story changes the world for good.
 */
export interface WorldInfo {
  /** World, region or city name. */
  name?: string
  /** Era, technology level, everyday life. */
  era?: string
  /** Key places and geography. */
  places?: string
  /** Powers, factions, rulers, guilds. */
  factions?: string
  /** What is possible and impossible here: magic, gods, laws, taboos. */
  rules?: string
  /** Genre, mood and style of the world. */
  tone?: string
  /** Anything else the narrator must keep in mind. */
  notes?: string
}

export interface GameState {
  turn: number
  character: CharacterState
  inventory: InventoryItem[]
  facts: Fact[]
  journal: string[]
  location: string
  /** Optional structured world description; empty for old saves. */
  world?: WorldInfo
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
  const stats: Record<string, number> = {}
  for (const name of DEFAULT_STATS) stats[name] = STAT_BASE_PER_ATTRIBUTE
  return {
    turn: 0,
    character: {
      name: 'Странник',
      level: 1,
      xp: 0,
      statPoints: 0,
      hp: BASE_MAX_HP,
      maxHp: BASE_MAX_HP,
      stats,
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
    character: {
      ...state.character,
      stats: { ...state.character.stats },
      ...(state.character.profile
        ? {
            profile: {
              ...state.character.profile,
              traits: state.character.profile.traits ? [...state.character.profile.traits] : undefined,
            },
          }
        : {}),
    },
    ...(state.world ? { world: { ...state.world } } : {}),
    inventory: state.inventory.map((item) => ({ ...item, tags: item.tags ? [...item.tags] : undefined })),
    facts: state.facts.map((fact) => ({ ...fact })),
    journal: [...state.journal],
    npcs: state.npcs.map((npc) => ({
      ...npc,
      ...(npc.aliases ? { aliases: [...npc.aliases] } : {}),
      ...(npc.stats ? { stats: { ...npc.stats } } : {}),
      ...(npc.profile
        ? { profile: { ...npc.profile, traits: npc.profile.traits ? [...npc.profile.traits] : undefined } }
        : {}),
    })),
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

function trimmed(value: unknown): string | undefined {
  const valueText = text(value).trim()
  return valueText ? valueText : undefined
}

function normalizeStats(value: unknown): Record<string, number> | undefined {
  const result: Record<string, number> = {}
  for (const [name, raw] of Object.entries(asRecord(value))) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      result[name] = Math.max(1, Math.min(30, Math.round(raw)))
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** Relationship labels are shown as badges: always start with a capital letter. */
export function capitalizeLabel(value: string | undefined): string | undefined {
  const text = value?.trim()
  if (!text) return undefined
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const WORLD_FIELDS = ['name', 'era', 'places', 'factions', 'rules', 'tone', 'notes'] as const

export function normalizeWorld(value: unknown): WorldInfo | undefined {
  const record = asRecord(value)
  const world: WorldInfo = {}
  for (const key of WORLD_FIELDS) {
    const entry = trimmed(record[key])
    if (entry) world[key] = entry
  }
  return Object.keys(world).length > 0 ? world : undefined
}

/**
 * A companion without a sheet still needs visible stats: the party panel shows
 * HP and attributes, and saving throws read them. Values are deterministic, so
 * the same NPC keeps the same sheet across turns.
 */
export function ensureNpcStats(npc: NpcState): void {
  npc.level = Math.max(1, Math.min(MAX_LEVEL, Math.round(npc.level ?? 1)))
  npc.xp = Math.max(0, Math.round(npc.xp ?? 0))
  if (!npc.stats || Object.keys(npc.stats).length === 0) {
    // Every companion starts on the same attribute budget as the player.
    const stats: Record<string, number> = {}
    DEFAULT_STATS.forEach((name) => {
      stats[name] = STAT_BASE_PER_ATTRIBUTE
    })
    npc.stats = stats
  } else {
    // Old saves may predate Intelligence/Wisdom or a full six-stat sheet.
    for (const name of DEFAULT_STATS) {
      if (npc.stats[name] === undefined) npc.stats[name] = STAT_BASE_PER_ATTRIBUTE
    }
  }
  if (npc.maxHp === undefined || npc.maxHp <= 0) {
    npc.maxHp = BASE_MAX_HP + (npc.level - 1) * HP_PER_LEVEL
  }
  if (npc.hp === undefined) npc.hp = npc.maxHp
  npc.hp = Math.max(0, Math.min(npc.maxHp, Math.round(npc.hp)))
}

/** Fills a structured biography, dropping empty fields so old saves stay small. */
export function normalizeBio(value: unknown): CharacterBio | undefined {
  const record = asRecord(value)
  const traits = asArray(record.traits)
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, 12)
  const bio: CharacterBio = {
    gender: trimmed(record.gender),
    race: trimmed(record.race),
    className: trimmed(record.className) ?? trimmed(record.class),
    age: trimmed(record.age),
    appearance: trimmed(record.appearance),
    personality: trimmed(record.personality),
    background: trimmed(record.background),
    goal: trimmed(record.goal),
    notes: trimmed(record.notes),
    ...(traits.length > 0 ? { traits } : {}),
  }
  const hasValue = Object.values(bio).some((entry) => entry !== undefined)
  return hasValue ? bio : undefined
}

/** Case- and punctuation-insensitive key for matching a person across turns. */
export function npcKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[«»"'`]/g, '')
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
}

export function sameNpcName(npc: NpcState, name: string): boolean {
  const key = npcKey(name)
  if (!key) return false
  if (npcKey(npc.name) === key) return true
  return (npc.aliases ?? []).some((alias) => npcKey(alias) === key)
}

/** Folds a duplicate card into the original one, keeping the richer values. */
export function mergeNpc(target: NpcState, source: NpcState): NpcState {
  const aliases = [...(target.aliases ?? []), ...(source.aliases ?? [])]
  if (npcKey(source.name) !== npcKey(target.name)) aliases.push(source.name)
  const uniqueAliases = aliases
    .filter((alias) => npcKey(alias) !== npcKey(target.name))
    .filter((alias, index, all) => all.findIndex((entry) => npcKey(entry) === npcKey(alias)) === index)
    .slice(0, 8)

  target.aliases = uniqueAliases.length > 0 ? uniqueAliases : undefined
  target.role = target.role || source.role
  target.relationship = target.relationship || source.relationship
  target.notes = [target.notes, source.notes]
    .filter((note): note is string => Boolean(note?.trim()))
    .filter((note, index, all) => all.findIndex((entry) => entry === note) === index)
    .join('\n') || undefined

  if (source.profile) {
    const merged: CharacterBio = { ...(source.profile), ...(target.profile ?? {}) }
    for (const [key, value] of Object.entries(source.profile) as Array<[keyof CharacterBio, unknown]>) {
      if (merged[key] === undefined && value !== undefined) (merged as Record<string, unknown>)[key] = value
    }
    target.profile = merged
  }
  if (source.stats) target.stats = { ...source.stats, ...(target.stats ?? {}) }
  target.level = Math.max(target.level ?? 1, source.level ?? 1)
  target.xp = Math.max(target.xp ?? 0, source.xp ?? 0)
  if ((source.statPoints ?? 0) > 0) target.statPoints = (target.statPoints ?? 0) + (source.statPoints ?? 0)
  if (source.maxHp !== undefined) target.maxHp = Math.max(target.maxHp ?? 0, source.maxHp)
  if (source.hp !== undefined) target.hp = Math.max(target.hp ?? 0, source.hp)
  target.party = target.party || source.party
  target.alive = target.alive || source.alive
  target.updatedTurn = Math.max(target.updatedTurn, source.updatedTurn)
  if (!target.alive) target.party = false
  return target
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
  const level =
    typeof character.level === 'number' && character.level >= 1
      ? Math.min(MAX_LEVEL, Math.floor(character.level))
      : 1
  let statPoints =
    typeof character.statPoints === 'number' && character.statPoints > 0
      ? Math.floor(character.statPoints)
      : 0
  // The attribute pool is part of the character sheet: attributes × 15 from
  // level 1, plus 2 points per level. Old saves that started below the budget
  // receive the missing points to spend instead of silently staying weaker.
  const spent = Object.values(stats).reduce((sum, value) => sum + value, 0)
  const budget = statPoolForLevel(level)
  if (spent + statPoints < budget) statPoints += budget - spent - statPoints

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

  const npcs: NpcState[] = []
  for (const item of asArray(record.npcs)) {
    const entry = asRecord(item)
    const name = text(entry.name).trim()
    if (!name) continue
    const attitude = typeof entry.attitude === 'number' && Number.isFinite(entry.attitude) ? entry.attitude : 0
    const stats = normalizeStats(entry.stats)
    const maxHp =
      typeof entry.maxHp === 'number' && entry.maxHp > 0 ? Math.floor(entry.maxHp) : undefined
    const hp =
      typeof entry.hp === 'number'
        ? Math.max(0, Math.min(maxHp ?? Math.max(1, Math.floor(entry.hp)), Math.floor(entry.hp)))
        : undefined
    const aliases = asArray(entry.aliases)
      .filter((alias): alias is string => typeof alias === 'string' && alias.trim().length > 0)
      .map((alias) => alias.trim())
      .filter((alias) => alias.toLowerCase() !== name.toLowerCase())
      .slice(0, 8)
    const npc: NpcState = {
      name,
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(text(entry.role).trim() ? { role: text(entry.role).trim() } : {}),
      attitude: Math.max(-2, Math.min(2, Math.round(attitude))),
      ...(capitalizeLabel(trimmed(entry.relationship))
        ? { relationship: capitalizeLabel(trimmed(entry.relationship)) }
        : {}),
      ...(normalizeBio(entry.profile) ? { profile: normalizeBio(entry.profile) } : {}),
      ...(typeof entry.level === 'number' && entry.level >= 1 ? { level: Math.floor(entry.level) } : {}),
      ...(typeof entry.xp === 'number' && entry.xp >= 0 ? { xp: Math.floor(entry.xp) } : {}),
      ...(typeof entry.statPoints === 'number' && entry.statPoints > 0
        ? { statPoints: Math.floor(entry.statPoints) }
        : {}),
      ...(hp !== undefined ? { hp } : {}),
      ...(maxHp !== undefined ? { maxHp } : {}),
      ...(stats ? { stats } : {}),
      party: entry.party === true,
      alive: entry.alive !== false,
      ...(text(entry.notes).trim() ? { notes: text(entry.notes).trim() } : {}),
      updatedTurn: typeof entry.updatedTurn === 'number' ? entry.updatedTurn : 0,
    }
    // Old saves could contain the same person twice (a name learned later was
    // stored as a new card). Fold such duplicates into the first card.
    const twin = npcs.find((existing) => sameNpcName(existing, npc.name))
    if (twin) {
      mergeNpc(twin, npc)
      continue
    }
    npcs.push(npc)
  }

  // A party member whose name was learned later often exists as two cards.
  // Fold same-race, same-role companions, but never two acquaintances: guards
  // and bandits can look alike and still be different people.
  const folded: NpcState[] = []
  for (const npc of npcs) {
    if (npc.party && npc.alive !== false) {
      const race = npc.profile?.race?.trim().toLowerCase()
      const role = (npc.role ?? npc.profile?.className ?? '').trim().toLowerCase()
      const twin =
        (race && role
          ? folded.find((entry) => {
              if (!entry.party || entry.alive === false) return false
              const otherRace = entry.profile?.race?.trim().toLowerCase()
              const otherRole = (entry.role ?? entry.profile?.className ?? '').trim().toLowerCase()
              return (
                otherRace === race &&
                Boolean(otherRole) &&
                (otherRole.includes(role) || role.includes(otherRole))
              )
            })
          : undefined) ??
        // A note like “она раскрыла имя — Шани” is direct evidence that the
        // two party cards are one person even when one sheet has no race yet.
        folded.find((entry) => {
          if (!entry.party || entry.alive === false) return false
          const notes = npcKey(entry.notes ?? '')
          const otherNotes = npcKey(npc.notes ?? '')
          return notes.includes(npcKey(npc.name)) || otherNotes.includes(npcKey(entry.name))
        })
      if (twin) {
        // If the older card says “her name is Шани”, the newer name wins and
        // the old name becomes an alias.
        const learned = npcKey(twin.notes ?? '').includes(npcKey(npc.name))
        if (learned) {
          mergeNpc(npc, twin)
          folded[folded.indexOf(twin)] = npc
        } else {
          mergeNpc(twin, npc)
        }
        continue
      }
    }
    folded.push(npc)
  }
  npcs.splice(0, npcs.length, ...folded)

  // Companions must always have a visible sheet: HP, attributes and level.
  for (const npc of npcs) {
    if (npc.party && npc.alive !== false) ensureNpcStats(npc)
  }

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

  const previousMaxHp =
    typeof character.maxHp === 'number' && character.maxHp > 0
      ? Math.floor(character.maxHp)
      : BASE_MAX_HP
  const baselineMaxHp = BASE_MAX_HP + (level - 1) * HP_PER_LEVEL
  const maxHp = Math.max(previousMaxHp, baselineMaxHp)
  const previousHp =
    typeof character.hp === 'number' ? Math.max(0, Math.min(previousMaxHp, Math.floor(character.hp))) : previousMaxHp
  // A character who was at full health stays at full health when the level
  // raises the maximum.
  const hp = previousHp >= previousMaxHp ? maxHp : Math.max(0, Math.min(maxHp, previousHp))
  const bio = text(character.bio).trim()
  const profile = normalizeBio(character.profile)

  return {
    turn: typeof record.turn === 'number' && record.turn >= 0 ? Math.floor(record.turn) : 0,
    character: {
      name: text(character.name, initial.character.name) || initial.character.name,
      ...(bio ? { bio } : {}),
      ...(profile ? { profile } : {}),
      level,
      xp: typeof character.xp === 'number' && character.xp >= 0 ? Math.floor(character.xp) : 0,
      statPoints,
      hp,
      maxHp,
      stats,
    },
    inventory,
    facts,
    journal: asArray(record.journal).filter((entry): entry is string => typeof entry === 'string'),
    location: text(record.location, initial.location) || initial.location,
    ...(normalizeWorld(record.world) ? { world: normalizeWorld(record.world) } : {}),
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
