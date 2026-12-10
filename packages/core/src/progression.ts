import {
  MAX_LEVEL,
  ensureNpcStats,
  HP_PER_LEVEL,
  STAT_POINTS_PER_LEVEL,
  type GameState,
  type NpcState,
} from './types'

/**
 * Level progression shared by the player and the party.
 *
 * Experience is a clear, visible ladder: every turn, a passed saving throw, a
 * finished quest and a kill move the bar. Companions get exactly the same
 * amount, so the party grows together; their attribute points are spent by the
 * model, which knows how the story shaped them.
 */

export { MAX_LEVEL, ensureNpcStats, STAT_POINTS_PER_LEVEL, HP_PER_LEVEL }

/** XP needed to go from `level` to the next one. */
export function xpToNext(level: number): number {
  const safe = Math.max(1, Math.min(MAX_LEVEL, Math.round(level)))
  return 100 + (safe - 1) * 50
}

export const XP_AWARD = {
  /** Simply living through a scene. */
  turn: 3,
  /** A passed d20 check: the character learned something the hard way. */
  checkPassed: 10,
  checkFailed: 2,
  questDone: 50,
  questFailed: 15,
  kill: 30,
} as const

export interface LevelUp {
  name: string
  level: number
}

export interface ExperienceResult {
  gained: number
  levels: number
  party: LevelUp[]
}

/** Raises one attribute by spending available points; returns what was spent. */
export function spendStatPoints(
  target: { stats: Record<string, number>; statPoints?: number },
  stat: string,
  points: number,
): { applied: number; value: number; statPoints: number } {
  const available = Math.max(0, Math.round(target.statPoints ?? 0))
  const current = target.stats[stat]
  if (current === undefined) throw new Error(`Неизвестная характеристика «${stat}»`)
  const wanted = Math.max(0, Math.round(points))
  const applied = Math.min(wanted, available, Math.max(0, 30 - current))
  if (applied > 0) {
    target.stats[stat] = current + applied
    target.statPoints = available - applied
  }
  return { applied, value: target.stats[stat], statPoints: target.statPoints ?? 0 }
}

function levelUpNpc(npc: NpcState): number {
  let levels = 0
  npc.level = Math.max(1, Math.min(MAX_LEVEL, Math.round(npc.level ?? 1)))
  npc.xp = Math.max(0, Math.round(npc.xp ?? 0))
  ensureNpcStats(npc)
  while (npc.xp >= xpToNext(npc.level) && npc.level < MAX_LEVEL) {
    npc.xp -= xpToNext(npc.level)
    npc.level += 1
    npc.statPoints = (npc.statPoints ?? 0) + STAT_POINTS_PER_LEVEL
    npc.maxHp = (npc.maxHp ?? 0) + HP_PER_LEVEL
    npc.hp = npc.maxHp
    levels += 1
  }
  return levels
}

/**
 * Adds experience to the player and to every living party member. The state is
 * mutated in place: tools already work on a cloned turn state.
 */
export function awardExperience(state: GameState, amount: number): ExperienceResult {
  const gained = Math.max(0, Math.round(amount))
  const result: ExperienceResult = { gained, levels: 0, party: [] }
  if (gained === 0) return result

  const character = state.character
  character.xp = Math.max(0, Math.round(character.xp ?? 0)) + gained
  while (character.xp >= xpToNext(character.level) && character.level < MAX_LEVEL) {
    character.xp -= xpToNext(character.level)
    character.level += 1
    character.maxHp += HP_PER_LEVEL
    character.hp = character.maxHp
    character.statPoints = (character.statPoints ?? 0) + STAT_POINTS_PER_LEVEL
    result.levels += 1
  }

  for (const npc of state.npcs) {
    if (!npc.party || npc.alive === false) continue
    ensureNpcStats(npc)
    npc.xp = (npc.xp ?? 0) + gained
    const levels = levelUpNpc(npc)
    if (levels > 0) result.party.push({ name: npc.name, level: npc.level ?? 1 })
  }

  return result
}
