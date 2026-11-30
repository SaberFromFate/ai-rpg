import { detectLocale, type Locale } from '@airpg/ui'

export type Theme = 'dark' | 'light' | 'sepia'

export interface Preferences {
  locale: Locale
  theme: Theme
  /** Narration font size in px. */
  proseSize: number
  /** Narration column width in ch. */
  measure: number
}

export const PROSE_SIZE_MIN = 15
export const PROSE_SIZE_MAX = 24
export const MEASURE_MIN = 52
export const MEASURE_MAX = 92

const STORAGE_KEY = 'airpg.preferences.v1'

export const DEFAULT_PREFERENCES: Preferences = {
  locale: detectLocale(),
  theme: 'dark',
  proseSize: 18,
  measure: 68,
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
      proseSize:
        typeof parsed.proseSize === 'number'
          ? clamp(Math.round(parsed.proseSize), PROSE_SIZE_MIN, PROSE_SIZE_MAX)
          : DEFAULT_PREFERENCES.proseSize,
      measure:
        typeof parsed.measure === 'number'
          ? clamp(Math.round(parsed.measure), MEASURE_MIN, MEASURE_MAX)
          : DEFAULT_PREFERENCES.measure,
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
  root.lang = preferences.locale
  root.style.setProperty('--prose-size', `${preferences.proseSize}px`)
  root.style.setProperty('--prose-measure', `${preferences.measure}ch`)
}
