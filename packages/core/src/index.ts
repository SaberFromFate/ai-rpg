/**
 * Domain types shared by the UI and the (upcoming) game engine.
 *
 * Stage 0 only defines the shapes so the interface and the future engine
 * agree on the same vocabulary. No gameplay logic lives here yet.
 */

export type CampaignMode = 'original' | 'book'

export type GameModule = 'stats' | 'rolls' | 'inventory'

export interface GameModules {
  stats: boolean
  rolls: boolean
  inventory: boolean
}

export interface Campaign {
  id: string
  title: string
  mode: CampaignMode
  modules: GameModules
  createdAt: string
  lastPlayedAt: string | null
  turnCount: number
}

export interface Character {
  name: string
  level: number
  stats: Record<string, number>
  hp: { current: number; max: number }
}

export interface Turn {
  id: string
  campaignId: string
  index: number
  playerAction: string | null
  narration: string
  choices: string[]
}

export interface JournalEntry {
  id: string
  turnIndex: number
  text: string
}

export interface InventoryItem {
  id: string
  name: string
  quantity: number
}

/** Current development stage of the application. */
export const APP_STAGE = 0
