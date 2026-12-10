import type { ChatClient, ChatMessage } from './chat'
import { stateSummary } from './prompt'
import { sanitizeNarration } from './sanitize'
import type { Choice, GameState } from './types'

/**
 * Narration-only turn: no tools, no state mutations. The model writes prose and
 * ends it with a plain-text list of choices.
 *
 * This is the "works with any model" mode: a role-play finetune that never
 * emits tool calls can still drive the game, because the protocol is ordinary
 * text at the end of the scene.
 */

export interface NarrationOptions {
  client: ChatClient
  state: GameState
  /** Prior turns as chat messages (oldest first). */
  history: ChatMessage[]
  playerAction: string
  /** Book excerpt, premise or scene brief the narrator must respect. */
  context?: string
  language?: 'ru' | 'en'
  style?: string
  maxWords?: number
  temperature?: number
  maxTokens?: number
  /** Used when the answer arrives without a choices block. */
  fallbackChoices?: string[]
}

export interface NarrationResult {
  narration: string
  choices: Choice[]
  raw: string
  /** `block` — the model followed the protocol, `fallback` — we supplied them. */
  protocol: 'block' | 'fallback'
}

const CHOICES_HEADER =
  /^[ \t>*_\-—#]*(?:ВАРИАНТЫ(?:\s+ДЕЙСТВИЙ)?|CHOICES|OPTIONS|WHAT\s+DO\s+YOU\s+DO\??)[^\n]*$/gim

const LIST_LINE = /^\s*(?:\d+\s*[.)]|[-*•—])\s+(.{3,200})$/

function cleanChoice(text: string): string {
  return text
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.;,]+$/, '')
    .trim()
}

function parseBlock(block: string): Choice[] {
  const choices: Choice[] = []
  const seen = new Set<string>()
  for (const line of block.split('\n')) {
    const match = line.match(LIST_LINE)
    if (!match) continue
    const text = cleanChoice(match[1])
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    choices.push({ text })
    if (choices.length >= 4) break
  }
  return choices
}

/** Splits prose from the trailing choices block. */
export function splitNarration(raw: string): { narration: string; choices: Choice[] } {
  CHOICES_HEADER.lastIndex = 0
  let headerIndex = -1
  let match: RegExpExecArray | null
  while ((match = CHOICES_HEADER.exec(raw)) !== null) {
    headerIndex = match.index
  }

  if (headerIndex >= 0) {
    const choices = parseBlock(raw.slice(headerIndex))
    if (choices.length > 0) {
      return { narration: raw.slice(0, headerIndex), choices }
    }
  }

  // No header: accept a numbered list at the very end of the answer.
  const lines = raw.split('\n')
  let start = lines.length
  let count = 0
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.trim()) {
      if (count === 0) continue
      continue
    }
    if (LIST_LINE.test(line)) {
      count += 1
      start = index
      continue
    }
    break
  }
  if (count >= 3) {
    const choices = parseBlock(lines.slice(start).join('\n'))
    if (choices.length >= 2) {
      return { narration: lines.slice(0, start).join('\n'), choices }
    }
  }

  return { narration: raw, choices: [] }
}

function systemPrompt(
  state: GameState,
  options: NarrationOptions,
  hasContext: boolean,
): string {
  const russian = (options.language ?? 'ru') === 'ru'
  const maxWords = options.maxWords ?? 170
  const style =
    options.style ??
    (russian
      ? 'живое тёмное фэнтези: точная атмосферная проза, конкретные детали, вязкий ритм, без пафоса и сухих пересказов'
      : 'living dark fantasy: precise atmospheric prose, concrete detail, a slow viscous rhythm, no melodrama and no dry summaries')

  if (!russian) {
    return [
      'You are the narrator of an interactive story. You write exactly one scene per turn.',
      `Language: English. Style: ${style}.`,
      'Second person, present tense. No lists inside the prose, no meta comments.',
      `Length: about ${maxWords} words, spread over a few paragraphs.`,
      '',
      'RULES:',
      '- Continue straight from the player action; never rewrite earlier scenes.',
      '- Never decide dice outcomes or numbers: no "you lose 3 HP", no dice notation.',
      '- Never invent items, names or locations that contradict the state below.',
      '- Do not repeat what earlier turns already said or did: no repeated lines, descriptions or thoughts. One idea, once.',
      '- Write dialogue only when someone in the scene is actually speaking. Keep lines short, alive and in character; no repeated lines, no half-page monologues, no chatter for its own sake.',
      '- If nobody is present or they stay silent, do not invent their lines to fill the silence.',
      '- Never address the player by their class, race or profession as a form of address (“warrior”, “hunter”, “mage”). Use the name, “you”, or a title that fits the scene.',
      '- Respect every character’s structured bio (gender, race, class, background, goals, traits): it shapes how they speak and act, but never retell it.',
      '- Do not describe the options inside the prose. End on the moment of choice, without a summary of what you just wrote.',
      hasContext ? '- The source material below is canon: follow its events, but write your own prose.' : '',
      '',
      'After the prose, on a new line, add:',
      '### CHOICES',
      '1. short concrete action',
      '2. short concrete action',
      '3. short concrete action',
      'Nothing after that block.',
      '',
      'STATE:',
      stateSummary(state),
    ]
      .filter((line, index, all) => !(line === '' && all[index - 1] === ''))
      .join('\n')
  }

  return [
    'Ты — рассказчик интерактивной истории. Ты пишешь ровно одну сцену за ход.',
    `Язык: русский. Стиль: ${style}.`,
    'Повествование от второго лица («ты»), без списков внутри прозы и без мета-комментариев.',
    `Объём: около ${maxWords} слов, несколько абзацев.`,
    '',
    'ПРАВИЛА:',
    '- Продолжай сцену прямо с действия игрока; не пересказывай предыдущие сцены заново.',
    '- Не выдумывай результаты проверок и не пиши числа здоровья, «−3 hp», броски кубиков.',
    '- Не создавай предметы, имена и места, противоречащие состоянию ниже.',
    '- Не повторяй то, что уже было сказано и сделано в предыдущих ходах: ни реплики, ни описания, ни мысли. Одна мысль — один раз.',
    '- Диалог пиши только тогда, когда в сцене действительно есть кто-то, кто говорит. Реплики — короткие, живые, со своим голосом; без повторов, без монологов на пол-экрана и без болтовни ради объёма.',
    '- Если собеседника нет или он молчит — не придумывай за него реплики и не заполняй тишину разговором.',
    '- Не называй игрока его классом, расой или профессией как обращением («воин», «стрелок», «охотник», «маг»). Используй имя, «ты» или обращение, уместное в этой сцене.',
    '- Учитывай структурированное досье персонажей (пол, раса, класс, прошлое, цели, особенности): оно определяет их речь и поступки, но не пересказывай его.',
    '- Не перечисляй варианты действий внутри прозы. Заканчивай на моменте выбора, без итогового пересказа только что написанного.',
    hasContext ? '- Текст-источник ниже — канон: следуй его событиям, но пиши своей прозой.' : '',
    '',
    'После прозы с новой строки добавь блок:',
    '### ВАРИАНТЫ',
    '1. короткое конкретное действие',
    '2. короткое конкретное действие',
    '3. короткое конкретное действие',
    'После блока не пиши ничего.',
    '',
    'СОСТОЯНИЕ:',
    stateSummary(state),
  ]
    .filter((line, index, all) => !(line === '' && all[index - 1] === ''))
    .join('\n')
}

export async function runNarration(options: NarrationOptions): Promise<NarrationResult> {
  const context = options.context?.trim()
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(options.state, options, Boolean(context)) },
  ]
  if (context) {
    messages.push({
      role: 'system',
      content: `ИСТОЧНИК / КОНТЕКСТ СЦЕНЫ:\n\n${context}`,
    })
  }
  messages.push(...options.history, { role: 'user', content: options.playerAction })

  const response = await options.client.chat({
    messages,
    tools: [],
    temperature: options.temperature,
    maxTokens: options.maxTokens,
  })

  const raw = response.text.trim()
  if (!raw) {
    throw new Error('Модель вернула пустой ответ.')
  }

  const split = splitNarration(raw)
  const narration = sanitizeNarration(split.narration)
  if (!narration) {
    throw new Error('В ответе модели нет текста сцены.')
  }

  if (split.choices.length >= 2) {
    return { narration, choices: split.choices, raw, protocol: 'block' }
  }

  const fallback = (options.fallbackChoices ?? []).filter((text) => text.trim().length > 0)
  return {
    narration,
    choices: fallback.map((text) => ({ text })),
    raw,
    protocol: 'fallback',
  }
}
