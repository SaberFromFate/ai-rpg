import { detectLocale, type Locale } from '@airpg/ui'
import { DEFAULT_HOTKEYS, normalizeHotkeys, type HotkeyMap } from './hotkeys'

export type Theme = 'dark' | 'light' | 'sepia'
export type Accent = 'ember' | 'gold' | 'teal' | 'violet' | 'rose' | 'blue'
export type ProseFont = 'serif' | 'sans'
export type ProseAlign = 'left' | 'justify'

export interface Preferences {
  locale: Locale
  theme: Theme
  accent: Accent
  /** Narration font size in px. */
  proseSize: number
  /** Narration column width in ch. */
  measure: number
  proseFont: ProseFont
  /** Line height multiplier for narration. */
  lineHeight: number
  /** Space between paragraphs, in em. */
  paragraphGap: number
  /** Letter spacing in px. */
  letterSpacing: number
  proseAlign: ProseAlign
  /** Disable decorative transitions and animations. */
  reduceMotion: boolean
  /** Start the window in full screen. Off by default: phones have system bars. */
  fullscreen: boolean
  /** Start the game's right-hand panel collapsed on narrow screens. */
  autoHideSidebar: boolean
  /** User-editable keyboard shortcuts. */
  hotkeys: HotkeyMap
}

export const PROSE_SIZE_MIN = 15
export const PROSE_SIZE_MAX = 24
export const MEASURE_MIN = 52
export const MEASURE_MAX = 92
export const LINE_HEIGHT_MIN = 1.35
export const LINE_HEIGHT_MAX = 2.1
export const GAP_MIN = 0.4
export const GAP_MAX = 2.2
export const TRACKING_MIN = -0.3
export const TRACKING_MAX = 1.2

const ACCENTS: Record<Accent, { accent: string; strong: string; ink: string; soft: string }> = {
  ember: { accent: '#cf7a45', strong: '#e0905a', ink: '#1a1109', soft: 'rgba(207, 122, 69, 0.13)' },
  gold: { accent: '#c9a227', strong: '#e0bb45', ink: '#171204', soft: 'rgba(201, 162, 39, 0.14)' },
  teal: { accent: '#3f9a8f', strong: '#55b8ab', ink: '#04120f', soft: 'rgba(63, 154, 143, 0.15)' },
  violet: { accent: '#9a6fd0', strong: '#b58ae6', ink: '#0f0817', soft: 'rgba(154, 111, 208, 0.15)' },
  rose: { accent: '#c9637f', strong: '#e0829b', ink: '#18070c', soft: 'rgba(201, 99, 127, 0.14)' },
  blue: { accent: '#5b8fd6', strong: '#7aa8ea', ink: '#050b16', soft: 'rgba(91, 143, 214, 0.15)' },
}

const FONTS: Record<ProseFont, string> = {
  serif:
    "'Literata', 'Charter', 'Source Serif 4', 'Iowan Old Style', 'Palatino Linotype', Georgia, 'Times New Roman', serif",
  sans:
    "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Inter', system-ui, sans-serif",
}

const STORAGE_KEY = 'airpg.preferences.v1'

export const DEFAULT_PREFERENCES: Preferences = {
  locale: detectLocale(),
  theme: 'dark',
  accent: 'ember',
  proseSize: 18,
  measure: 68,
  proseFont: 'serif',
  lineHeight: 1.72,
  paragraphGap: 1.05,
  letterSpacing: 0,
  proseAlign: 'left',
  reduceMotion: false,
  fullscreen: false,
  autoHideSidebar: true,
  hotkeys: DEFAULT_HOTKEYS,
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function loadPreferences(): Preferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_PREFERENCES
    const parsed = JSON.parse(raw) as Partial<Preferences>
    return {
      locale: parsed.locale === 'en' || parsed.locale === 'ru' ? parsed.locale : DEFAULT_PREFERENCES.locale,
      theme:
        parsed.theme === 'dark' || parsed.theme === 'light' || parsed.theme === 'sepia'
          ? parsed.theme
          : DEFAULT_PREFERENCES.theme,
      accent:
        parsed.accent && parsed.accent in ACCENTS
          ? (parsed.accent as Accent)
          : DEFAULT_PREFERENCES.accent,
      proseFont:
        parsed.proseFont === 'sans' || parsed.proseFont === 'serif'
          ? parsed.proseFont
          : DEFAULT_PREFERENCES.proseFont,
      lineHeight:
        typeof parsed.lineHeight === 'number'
          ? clamp(parsed.lineHeight, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX)
          : DEFAULT_PREFERENCES.lineHeight,
      paragraphGap:
        typeof parsed.paragraphGap === 'number'
          ? clamp(parsed.paragraphGap, GAP_MIN, GAP_MAX)
          : DEFAULT_PREFERENCES.paragraphGap,
      letterSpacing:
        typeof parsed.letterSpacing === 'number'
          ? clamp(parsed.letterSpacing, TRACKING_MIN, TRACKING_MAX)
          : DEFAULT_PREFERENCES.letterSpacing,
      proseAlign: parsed.proseAlign === 'justify' ? 'justify' : 'left',
      reduceMotion: parsed.reduceMotion === true,
      proseSize:
        typeof parsed.proseSize === 'number'
          ? clamp(Math.round(parsed.proseSize), PROSE_SIZE_MIN, PROSE_SIZE_MAX)
          : DEFAULT_PREFERENCES.proseSize,
      measure:
        typeof parsed.measure === 'number'
          ? clamp(Math.round(parsed.measure), MEASURE_MIN, MEASURE_MAX)
          : DEFAULT_PREFERENCES.measure,
      fullscreen:
        typeof parsed.fullscreen === 'boolean' ? parsed.fullscreen : DEFAULT_PREFERENCES.fullscreen,
      autoHideSidebar:
        typeof parsed.autoHideSidebar === 'boolean'
          ? parsed.autoHideSidebar
          : DEFAULT_PREFERENCES.autoHideSidebar,
      hotkeys: normalizeHotkeys(parsed.hotkeys),
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

export function savePreferences(preferences: Preferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  } catch {
    /* storage unavailable — preferences simply do not persist */
  }
}

/** Applies theme and typography to the document root. */
export function applyPreferences(preferences: Preferences): void {
  const root = document.documentElement
  root.dataset.theme = preferences.theme
  root.dataset.motion = preferences.reduceMotion ? 'reduced' : 'full'
  root.lang = preferences.locale
  root.style.setProperty('--prose-size', `${preferences.proseSize}px`)
  root.style.setProperty('--prose-measure', `${preferences.measure}ch`)
  root.style.setProperty('--prose-line-height', String(preferences.lineHeight))
  root.style.setProperty('--prose-gap', `${preferences.paragraphGap}em`)
  root.style.setProperty('--prose-tracking', `${preferences.letterSpacing}px`)
  root.style.setProperty('--prose-align', preferences.proseAlign)
  root.style.setProperty('--font-prose', FONTS[preferences.proseFont])
  const accent = ACCENTS[preferences.accent]
  root.style.setProperty('--accent', accent.accent)
  root.style.setProperty('--accent-strong', accent.strong)
  root.style.setProperty('--accent-ink', accent.ink)
  root.style.setProperty('--accent-soft', accent.soft)
}
