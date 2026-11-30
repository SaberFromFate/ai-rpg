import { en, type MessageKey, type Messages } from './en'
import { ru } from './ru'

export type Locale = 'ru' | 'en'
export type { MessageKey, Messages }
export { en, ru }

export const LOCALES: readonly Locale[] = ['ru', 'en'] as const

const DICTIONARIES: Record<Locale, Messages> = { en, ru }

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string

/** Builds a synchronous translator bound to a locale. */
export function createTranslator(locale: Locale): Translate {
  const dictionary = DICTIONARIES[locale] ?? en
  return (key, vars) => {
    const template = dictionary[key] ?? en[key] ?? key
    if (!vars) return template
    return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in vars ? String(vars[name]) : whole,
    )
  }
}

/** Picks the interface locale from the OS / browser preference. */
export function detectLocale(): Locale {
  if (typeof navigator === 'undefined') return 'ru'
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const tag of preferred) {
    if (!tag) continue
    const base = tag.toLowerCase().split('-')[0]
    if (base === 'ru') return 'ru'
    if (base === 'en') return 'en'
  }
  return 'ru'
}
