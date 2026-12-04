/**
 * Core domain types for the turn engine.
 *
 * The engine owns the truth: every change goes through a tool call, the
 * language model only produces prose and tool invocations.
 */

export type FactKind = 'world' | 'npc' | 'item' | 'event'

export interface CharacterState {
  name: string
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

export interface GameState {
  turn: number
  character: CharacterState
  inventory: InventoryItem[]
  facts: Fact[]
  journal: string[]
  location: string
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
  }
}
