export type HotkeyAction =
  | 'nav.library'
  | 'nav.game'
  | 'nav.settings'
  | 'new.campaign'
  | 'book.import'
  | 'theme.cycle'
  | 'fullscreen'
  | 'rewind'
  | 'proceed'
  | 'view.sidebar'
  | 'game.focusInput'
  | 'quit'

export interface HotkeyDefinition {
  action: HotkeyAction
  labelKey:
    | 'hotkeys.action.library'
    | 'hotkeys.action.game'
    | 'hotkeys.action.settings'
    | 'hotkeys.action.newCampaign'
    | 'hotkeys.action.importBook'
    | 'hotkeys.action.theme'
    | 'hotkeys.action.fullscreen'
    | 'hotkeys.action.rewind'
    | 'hotkeys.action.proceed'
    | 'hotkeys.action.sidebar'
    | 'hotkeys.action.focusInput'
    | 'hotkeys.action.quit'
}

export const HOTKEY_DEFINITIONS: readonly HotkeyDefinition[] = [
  { action: 'nav.library', labelKey: 'hotkeys.action.library' },
  { action: 'nav.game', labelKey: 'hotkeys.action.game' },
  { action: 'nav.settings', labelKey: 'hotkeys.action.settings' },
  { action: 'new.campaign', labelKey: 'hotkeys.action.newCampaign' },
  { action: 'book.import', labelKey: 'hotkeys.action.importBook' },
  { action: 'theme.cycle', labelKey: 'hotkeys.action.theme' },
  { action: 'fullscreen', labelKey: 'hotkeys.action.fullscreen' },
  { action: 'rewind', labelKey: 'hotkeys.action.rewind' },
  { action: 'proceed', labelKey: 'hotkeys.action.proceed' },
  { action: 'view.sidebar', labelKey: 'hotkeys.action.sidebar' },
  { action: 'game.focusInput', labelKey: 'hotkeys.action.focusInput' },
  { action: 'quit', labelKey: 'hotkeys.action.quit' },
]

export type HotkeyMap = Record<HotkeyAction, string>

export const DEFAULT_HOTKEYS: HotkeyMap = {
  'nav.library': 'Ctrl+Digit1',
  'nav.game': 'Ctrl+Digit2',
  'nav.settings': 'Ctrl+Digit3',
  // Single-key shortcuts work when the focus is not in a text field.
  'new.campaign': 'KeyN',
  'book.import': 'KeyO',
  'theme.cycle': 'KeyT',
  fullscreen: 'F11',
  rewind: 'Ctrl+Shift+KeyZ',
  proceed: 'Ctrl+Enter',
  'view.sidebar': 'KeyB',
  'game.focusInput': 'Slash',
  quit: 'Ctrl+KeyQ',
}

interface ParsedHotkey {
  ctrl: boolean
  shift: boolean
  alt: boolean
  code: string
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS'])

function parse(spec: string): ParsedHotkey {
  const parts = spec.split('+').map((part) => part.trim()).filter(Boolean)
  const code = parts.pop() ?? ''
  let ctrl = false
  let shift = false
  let alt = false
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'cmd' || lower === 'meta') ctrl = true
    else if (lower === 'shift') shift = true
    else if (lower === 'alt' || lower === 'option') alt = true
  }
  return { ctrl, shift, alt, code }
}

function keyName(code: string): string {
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  const named: Record<string, string> = {
    Enter: 'Enter',
    Space: 'Space',
    Escape: 'Esc',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Del',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Backquote: '`',
  }
  if (named[code]) return named[code]
  if (/^F\d{1,2}$/.test(code)) return code
  return code
}

export function formatHotkey(spec: string): string {
  const parsed = parse(spec)
  if (!parsed.code) return '—'
  const parts: string[] = []
  if (parsed.ctrl) parts.push('Ctrl')
  if (parsed.alt) parts.push('Alt')
  if (parsed.shift) parts.push('Shift')
  parts.push(keyName(parsed.code))
  return parts.join('+')
}

/** Builds a normalised spec from a key event, or null for unsafe combinations. */
export function hotkeyFromEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key) || !event.code) return null
  // Tab and Escape are reserved for focus navigation and closing dialogs.
  if (event.code === 'Tab' || event.code === 'Escape') return null
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  parts.push(event.code)
  return parts.join('+')
}

/** A shortcut without Ctrl/Alt/Meta that should not fire while typing. */
export function isPlainKey(spec: string): boolean {
  const parsed = parse(spec)
  return !parsed.ctrl && !parsed.alt
}

export function matchesHotkey(event: KeyboardEvent, spec: string): boolean {
  const parsed = parse(spec)
  if (!parsed.code || parsed.code !== event.code) return false
  const ctrl = event.ctrlKey || event.metaKey
  return ctrl === parsed.ctrl && event.shiftKey === parsed.shift && event.altKey === parsed.alt
}

export function normalizeHotkeys(value: unknown): HotkeyMap {
  const result: HotkeyMap = { ...DEFAULT_HOTKEYS }
  if (!value || typeof value !== 'object') return result
  for (const definition of HOTKEY_DEFINITIONS) {
    const raw = (value as Record<string, unknown>)[definition.action]
    if (typeof raw === 'string' && raw.trim()) result[definition.action] = raw.trim()
  }
  return result
}
