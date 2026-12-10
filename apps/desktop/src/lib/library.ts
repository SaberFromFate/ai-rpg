import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { Choice, GameState, ToolInvocation, ToolModules } from '@airpg/core'

/** Mirrors the Rust structs in `src-tauri/src/store.rs`. */

export interface BookSummary {
  id: string
  title: string
  author: string | null
  format: string
  chapters: number
  words: number
  chars: number
  addedAt: number
  progressChapter: number | null
  progressScroll: number | null
  hasProfile: boolean
}

export interface BookCharacter {
  name: string
  role: string
  description: string
}

export interface BookProfile {
  summary: string
  world: string
  tone: string
  rules: string
  characters: BookCharacter[]
}

export interface CastMember {
  name: string
  role: string
  description: string
  replaces: string
  player: boolean
}

export interface BookChapterMeta {
  idx: number
  title: string
  words: number
}

export interface BookDetail {
  book: BookSummary
  chapters: BookChapterMeta[]
}

export interface BookText {
  idx: number
  title: string
  body: string
  chapters: number
}

export type CampaignMode = 'original' | 'book'
/** `plot` follows the book beat by beat, `universe` only borrows its world. */
export type BookMode = 'plot' | 'universe'

export interface BookScene {
  chapter: number
  chapters: number
  title: string
  before: string
  fragment: string
  /** Canon after the current beat; for the model, never rendered in the UI. */
  future: string
  cursor: number
  nextCursor: number
  chars: number
  chapterEnd: boolean
}

export interface CampaignSummary {
  id: string
  title: string
  mode: CampaignMode
  bookId: string | null
  bookTitle: string | null
  premise: string | null
  chapter: number
  bookMode: BookMode
  bookCursor: number
  /** 0..1: how strictly a plot campaign follows the book. */
  bookAdherence: number
  /** Model-written opening scene, shown before the first turn. */
  opening: string | null
  /** Provider chosen for this campaign; null means "use the active one". */
  providerId: string | null
  /** Whether the model may use hidden reasoning tokens. */
  reasoning: boolean
  modules: ToolModules
  cast: CastMember[]
  turns: number
  createdAt: number
  updatedAt: number
}

export interface TurnRecord {
  idx: number
  action: string
  narration: string
  choices: Choice[]
  tools: ToolInvocation[]
  warnings: string[]
  raw: string | null
  createdAt: number
}

export interface CampaignDetail {
  campaign: CampaignSummary
  state: GameState
  choices: Choice[]
  turns: TurnRecord[]
}

export interface Snapshot {
  books: BookSummary[]
  campaigns: CampaignSummary[]
}

export interface NewCampaignInput {
  title: string
  mode: CampaignMode
  bookId: string | null
  premise: string | null
  bookMode: BookMode
  bookAdherence: number
  opening: string | null
  providerId?: string | null
  reasoning?: boolean
  state: GameState
  choices: Choice[]
  modules: ToolModules
  cast: CastMember[]
}

const BOOK_FILTERS = [
  { name: 'Книги', extensions: ['epub', 'fb2', 'pdf', 'txt', 'md'] },
  { name: 'EPUB', extensions: ['epub'] },
  { name: 'FB2', extensions: ['fb2'] },
  { name: 'PDF', extensions: ['pdf'] },
  { name: 'Текст', extensions: ['txt', 'md'] },
]

export async function librarySnapshot(): Promise<Snapshot> {
  return invoke<Snapshot>('library_snapshot')
}

export async function importBook(path: string): Promise<BookSummary> {
  return invoke<BookSummary>('book_import', { path })
}

export async function bookDetail(bookId: string): Promise<BookDetail> {
  return invoke<BookDetail>('book_detail', { bookId })
}

export async function bookChapter(bookId: string, idx: number): Promise<BookText> {
  return invoke<BookText>('book_chapter', { bookId, idx })
}

/** Next canon beat for plot campaigns; nothing past `fragment` is revealed. */
export async function bookScene(
  bookId: string,
  chapter: number,
  cursor: number,
  back = 1400,
  ahead = 1400,
  plotAhead = 0,
): Promise<BookScene> {
  return invoke<BookScene>('book_scene', { bookId, chapter, cursor, back, ahead, plotAhead })
}

export async function bookProfile(bookId: string): Promise<BookProfile | null> {
  return invoke<BookProfile | null>('book_profile_get', { bookId })
}

export async function saveBookProfile(bookId: string, profile: BookProfile): Promise<void> {
  await invoke('book_profile_set', { bookId, profile })
}

export async function deleteBookProfile(bookId: string): Promise<void> {
  await invoke('book_profile_delete', { bookId })
}

export async function bookCharacters(bookId: string): Promise<BookCharacter[]> {
  return invoke<BookCharacter[]>('book_characters', { bookId })
}

/** Creates a virtual book from several sources, preserving their order. */
export async function mergeBooks(bookIds: string[], title: string | null): Promise<BookSummary> {
  return invoke<BookSummary>('book_merge', { bookIds, title })
}

export async function deleteBook(bookId: string): Promise<void> {
  await invoke('book_delete', { bookId })
}

export async function saveBookProgress(bookId: string, chapter: number, scroll: number): Promise<void> {
  await invoke('book_progress', { bookId, chapter, scroll })
}

export async function createCampaign(input: NewCampaignInput): Promise<CampaignSummary> {
  return invoke<CampaignSummary>('campaign_create', { input })
}

export async function campaignDetail(campaignId: string): Promise<CampaignDetail> {
  return invoke<CampaignDetail>('campaign_detail', { campaignId })
}

export async function saveCampaign(
  campaignId: string,
  state: GameState,
  choices: Choice[],
  chapter?: number,
  bookCursor?: number,
  modules?: ToolModules,
): Promise<void> {
  await invoke('campaign_save', { campaignId, state, choices, chapter, bookCursor, modules })
}

export async function deleteCampaign(campaignId: string): Promise<void> {
  await invoke('campaign_delete', { campaignId })
}

/** Copies the campaign from its creation snapshot, without any turns. */
export async function duplicateCampaign(campaignId: string, title?: string): Promise<CampaignSummary> {
  return invoke<CampaignSummary>('campaign_duplicate', { campaignId, title: title ?? null })
}

/** Deletes every turn and returns the campaign to its creation snapshot. */
export async function restartCampaign(campaignId: string): Promise<CampaignDetail> {
  return invoke<CampaignDetail>('campaign_restart', { campaignId })
}

/** Per-campaign model setup: provider id and reasoning toggle. */
export async function updateCampaignMeta(
  campaignId: string,
  providerId: string | null,
  reasoning: boolean | null,
): Promise<void> {
  await invoke('campaign_meta_update', { campaignId, providerId, reasoning })
}

/** Saves a model-written opening scene for a campaign. */
export async function setCampaignOpening(campaignId: string, opening: string): Promise<void> {
  await invoke('campaign_opening_set', { campaignId, opening })
}

/** Removes the latest turn; used after a cancelled generation raced a save. */
export async function deleteLastTurn(campaignId: string): Promise<number | null> {
  return invoke<number | null>('turn_delete_last', { campaignId })
}

export async function appendTurn(
  campaignId: string,
  action: string,
  narration: string,
  choices: Choice[],
  raw: string | null,
  tools: ToolInvocation[] = [],
  warnings: string[] = [],
  state?: GameState,
  bookCursor?: number,
): Promise<TurnRecord> {
  return invoke<TurnRecord>('turn_append', {
    campaignId,
    action,
    narration,
    choices,
    raw,
    tools,
    warnings,
    state,
    bookCursor,
  })
}

/** Returns the campaign to the state right after the chosen turn. */
export async function rewindCampaign(campaignId: string, idx: number): Promise<CampaignDetail> {
  return invoke<CampaignDetail>('campaign_rewind', { campaignId, idx })
}

/**
 * Opens the native file picker and imports every selected book.
 * Returns the imported books and per-file errors so the UI can report both.
 */
export async function pickAndImportBooks(): Promise<{ books: BookSummary[]; errors: string[] }> {
  const picked = await open({ multiple: true, filters: BOOK_FILTERS })
  if (!picked) return { books: [], errors: [] }
  const paths = Array.isArray(picked) ? picked : [picked]

  const books: BookSummary[] = []
  const errors: string[] = []
  for (const path of paths) {
    try {
      books.push(await importBook(path))
    } catch (error) {
      const name = path.split(/[\\/]/).pop() ?? path
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { books, errors }
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value)
}
