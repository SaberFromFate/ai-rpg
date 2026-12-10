import { chat, loadSecret, type ChatMessage } from './tauri'
import {
  bookChapter,
  bookDetail,
  type BookMode,
  type BookProfile,
  type CastMember,
} from './library'
import type { ProviderSettings } from './providers'
import type { CharacterBio, WorldInfo } from '@airpg/core'
import { DEFAULT_STATS, normalizeWorld } from '@airpg/core'

function requestId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `profile-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

/** First balanced JSON object in a model answer, ignoring braces in strings. */
function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = raw
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  const start = text.indexOf('{')
  if (start < 0) return null

  const candidates: string[] = []
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        candidates.push(text.slice(start, index + 1))
        break
      }
    }
  }
  const end = text.lastIndexOf('}')
  if (end > start) candidates.push(text.slice(start, end + 1))

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* try the next candidate */
    }
  }
  return null
}

/**
 * Asks the model for one JSON object and retries once when it answers with
 * prose or an unclosed block. Local models regularly ignore the "JSON only"
 * instruction on the first try.
 */
async function requestJsonObject(options: {
  provider: ProviderSettings
  system: string
  user: string
  temperature: number
  maxTokens: number
  russian: boolean
}): Promise<Record<string, unknown>> {
  const key = await loadSecret(options.provider.id)
  const config = {
    baseUrl: options.provider.baseUrl,
    apiKey: key,
    model: options.provider.model,
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    disableThinking: options.provider.disableThinking,
  }
  const strict = options.russian
    ? 'Предыдущий ответ не был корректным JSON. Верни ТОЛЬКО один JSON-объект по схеме: без пояснений, без markdown, без текста до и после объекта.'
    : 'Your previous answer was not valid JSON. Return ONLY one JSON object matching the schema: no prose, no markdown, nothing before or after the object.'

  let raw = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const outcome = await chat(
      requestId(),
      { ...config, temperature: attempt === 0 ? options.temperature : 0.2 },
      [
        { role: 'system', content: attempt === 0 ? options.system : `${options.system}\n\n${strict}` },
        { role: 'user', content: options.user },
      ],
    )
    raw = outcome.text.trim()
    const parsed = extractJsonObject(raw)
    if (parsed) return parsed
  }

  throw new Error(
    options.russian
      ? `Модель вернула не JSON. Ответ начинается так: ${raw.slice(0, 120) || 'пусто'}`
      : `The model did not return JSON. The answer starts with: ${raw.slice(0, 120) || 'empty'}`,
  )
}

/** Reads a representative slice of a book without sending the whole novel. */
async function sampleBook(bookId: string): Promise<{ title: string; text: string }> {
  const detail = await bookDetail(bookId)
  const total = detail.chapters.length
  const indices = new Set<number>([0, 1, 2])
  if (total > 4) indices.add(Math.floor((total - 1) / 2))
  if (total > 2) indices.add(total - 1)
  if (total > 6) indices.add(3)

  const parts: string[] = []
  let budget = 60_000
  for (const index of [...indices].sort((a, b) => a - b)) {
    if (budget <= 0) break
    const chapter = await bookChapter(bookId, index)
    if (!chapter.body.trim()) continue
    const slice = chapter.body.slice(0, Math.min(9000, budget))
    parts.push(`[${chapter.title}]\n${slice}`)
    budget -= slice.length
  }
  return { title: detail.book.title, text: parts.join('\n\n') }
}

const SCHEMA = `{
  "summary": "краткий пересказ всего сюжета, включая развязку — это нужно ведущему, игрок этого не увидит",
  "world": "мир, эпоха, места, правила и реалии книги",
  "tone": "тон, жанр и стиль повествования",
  "rules": "что в этом мире можно и нельзя, важные ограничения",
  "characters": [
    { "name": "имя", "role": "кто это и какова его роль", "description": "характер, внешность, мотивы" }
  ]
}`

export async function extractBookProfile(
  bookId: string,
  provider: ProviderSettings,
  locale: 'ru' | 'en',
): Promise<BookProfile> {
  const { title, text } = await sampleBook(bookId)
  const russian = locale === 'ru'

  const system = russian
    ? [
        'Ты литературный аналитик. Ты готовишь профиль книги для ролевой игры.',
        'Опирайся только на присланный текст. Не выдумывай факты.',
        'Верни строго один JSON-объект без markdown и комментариев по схеме:',
        SCHEMA,
        'В characters перечисли главных и заметных героев (5–12), сначала протагонистов.',
      ].join('\n')
    : [
        'You are a literary analyst preparing a book profile for a role-playing game.',
        'Use only the supplied text. Never invent facts.',
        'Return exactly one JSON object without markdown or comments, using this schema:',
        SCHEMA,
        'List the main and notable characters (5–12), protagonists first.',
      ].join('\n')

  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: (russian ? 'КНИГА: ' : 'BOOK: ') + `${title}\n\n${text}`,
    },
  ]

  const parsed = await requestJsonObject({
    provider,
    system,
    user: messages[1].content,
    temperature: 0.2,
    maxTokens: Math.min(provider.maxTokens || 2048, 3072),
    russian,
  })
  const textField = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const characters = Array.isArray(parsed.characters) ? parsed.characters : []

  return {
    summary: textField(parsed.summary),
    world: textField(parsed.world),
    tone: textField(parsed.tone),
    rules: textField(parsed.rules),
    characters: characters
      .map((entry) => {
        const item = (entry ?? {}) as Record<string, unknown>
        return {
          name: textField(item.name),
          role: textField(item.role),
          description: textField(item.description),
        }
      })
      .filter((entry) => entry.name.length > 0)
      .slice(0, 16),
  }
}

/** World description as labelled lines for prompts. */
function worldLines(world: WorldInfo | undefined, russian: boolean): string {
  if (!world) return ''
  const labels: Array<[keyof WorldInfo, string, string]> = [
    ['name', 'МИР', 'WORLD'],
    ['era', 'ЭПОХА', 'ERA'],
    ['places', 'МЕСТА', 'PLACES'],
    ['factions', 'СИЛЫ И ФРАКЦИИ', 'FACTIONS'],
    ['rules', 'ПРАВИЛА', 'RULES'],
    ['tone', 'ТОН', 'TONE'],
    ['notes', 'ЗАМЕТКИ', 'NOTES'],
  ]
  return labels
    .flatMap(([key, ru, en]) => {
      const value = world[key]
      return value ? [`${russian ? ru : en}: ${value}`] : []
    })
    .join('\n')
}

export interface CharacterRequest {
  provider: ProviderSettings
  locale: 'ru' | 'en'
  mode: 'original' | 'book'
  bookId: string | null
  bookMode: BookMode
  profile: BookProfile | null
  /** Structured world description from the campaign editor. */
  world?: WorldInfo
  title: string
  premise: string
  /** Existing name to keep (the chosen book hero, or a custom name). */
  name: string
  role: string
  replaces: string
}

export interface GeneratedCharacter {
  name: string
  role: string
  bio: string
  profile: CharacterBio
  level: number
  hp: number
  maxHp: number
  stats: Record<string, number>
  inventory: string[]
}

const CHARACTER_SCHEMA = `{
  "name": "имя персонажа",
  "role": "кто он в этом мире: профессия, происхождение, место в истории",
  "bio": "2–4 предложения: внешность, характер, прошлое и мотивация",
  "profile": {
    "gender": "пол",
    "race": "раса или народ",
    "className": "класс, профессия или ремесло",
    "age": "возраст",
    "appearance": "внешность",
    "personality": "характер",
    "background": "прошлое",
    "goal": "цель и мотивация",
    "traits": ["особенность", "особенность"]
  },
  "level": 1,
  "hp": 12,
  "maxHp": 12,
  "stats": { "Сила": 10, "Ловкость": 12, "Воля": 10, "Интеллект": 10, "Мудрость": 10, "Харизма": 10 },
  "inventory": ["предмет", "предмет"]
}`

/**
 * Builds a playable character for the campaign. In book mode the model reads
 * the extracted canon and invents a fitting hero (or fleshes out the chosen
 * canon hero); in original mode it works from the premise. The result is only a
 * draft: the player can edit every field before the campaign starts.
 */
export async function generateCharacter(request: CharacterRequest): Promise<GeneratedCharacter> {
  const russian = request.locale === 'ru'
  const canon: string[] = []
  if (request.mode === 'book' && request.bookId) {
    try {
      const chapter = await bookChapter(request.bookId, 0)
      if (chapter.body.trim()) {
        canon.push(`${russian ? 'НАЧАЛО КНИГИ' : 'BOOK OPENING'}:\n${chapter.body.slice(0, 7000)}`)
      }
    } catch {
      /* the profile alone is enough */
    }
  }
  if (request.profile) {
    const profile = request.profile
    canon.push(
      [
        profile.summary ? `${russian ? 'СЮЖЕТ' : 'PLOT'}: ${profile.summary}` : '',
        profile.world ? `${russian ? 'МИР' : 'WORLD'}: ${profile.world}` : '',
        profile.tone ? `${russian ? 'ТОН' : 'TONE'}: ${profile.tone}` : '',
        profile.rules ? `${russian ? 'ПРАВИЛА' : 'RULES'}: ${profile.rules}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }

  const system = russian
    ? [
        'Ты помогаешь игроку создать персонажа для литературной ролевой игры.',
        'Персонаж должен быть живым, конкретным и уместным для мира и тона кампании.',
        'Не делай его всесильным: слабости и долги интереснее, чем набор достоинств.',
        'Характеристики — целые числа от 3 до 18, обычное значение 10. Здоровье не выше максимума.',
        'Верни строго один JSON-объект без markdown и комментариев по схеме:',
        CHARACTER_SCHEMA,
        request.mode === 'book'
          ? 'Опирайся на канон книги: не противоречь ему и не раскрывай будущие события.'
          : 'Опирайся на завязку кампании; мир можно дополнять, но не ломать его логику.',
        request.replaces
          ? `Игрок занимает место героя «${request.replaces}»: сохрани его узнаваемые черты, но оставь пространство для решений игрока.`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : [
        'You help the player create a character for a literary role-playing game.',
        'The character must be vivid, specific and fitting for the campaign’s world and tone.',
        'Do not make them omnipotent: flaws and debts are more interesting than a list of strengths.',
        'Stats are integers from 3 to 18, with 10 as the human average. HP must not exceed max HP.',
        'Return exactly one JSON object without markdown or comments, using this schema:',
        CHARACTER_SCHEMA,
        request.mode === 'book'
          ? 'Follow the book’s canon: do not contradict it and do not reveal future events.'
          : 'Build on the campaign premise; you may expand the world without breaking its logic.',
        request.replaces
          ? `The player takes the place of “${request.replaces}”: keep their recognisable traits while leaving room for the player’s decisions.`
          : '',
      ]
        .filter(Boolean)
        .join('\n')

  const parts = [
    `${russian ? 'КАМПАНИЯ' : 'CAMPAIGN'}: ${request.title}`,
    request.premise ? `${russian ? 'ЗАВЯЗКА' : 'PREMISE'}: ${request.premise}` : '',
    worldLines(request.world, russian),
    request.name ? `${russian ? 'ИМЯ' : 'NAME'}: ${request.name}` : '',
    request.role ? `${russian ? 'РОЛЬ' : 'ROLE'}: ${request.role}` : '',
    request.replaces ? `${russian ? 'ЗАМЕНЯЕТ' : 'REPLACES'}: ${request.replaces}` : '',
    ...canon,
  ]
    .filter(Boolean)
    .join('\n\n')

  const parsed = await requestJsonObject({
    provider: request.provider,
    system,
    user: parts,
    temperature: 0.8,
    maxTokens: Math.min(request.provider.maxTokens || 1200, 1600),
    russian,
  })
  const textField = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const number = (value: unknown, fallback: number, min: number, max: number): number => {
    const parsedNumber = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(parsedNumber)) return fallback
    return Math.max(min, Math.min(max, Math.round(parsedNumber)))
  }

  const stats: Record<string, number> = {}
  const rawStats = (parsed.stats ?? {}) as Record<string, unknown>
  for (const name of DEFAULT_STATS) {
    stats[name] = number(rawStats[name], name === 'Ловкость' ? 12 : 10, 3, 18)
  }
  const maxHp = number(parsed.maxHp, 12, 1, 999)
  const hp = number(parsed.hp, maxHp, 0, maxHp)
  const inventory = Array.isArray(parsed.inventory)
    ? parsed.inventory
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 6)
    : []

  const rawProfile = (parsed.profile ?? {}) as Record<string, unknown>
  const traits = Array.isArray(rawProfile.traits)
    ? rawProfile.traits
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 12)
    : []
  const profile: CharacterBio = {}
  for (const key of ['gender', 'race', 'className', 'age', 'appearance', 'personality', 'background', 'goal'] as const) {
    const value = textField(rawProfile[key]) || (key === 'className' ? textField(rawProfile.class) : '')
    if (value) profile[key] = value
  }
  if (traits.length > 0) profile.traits = traits

  return {
    name: request.name.trim() || textField(parsed.name) || (russian ? 'Путник' : 'Wanderer'),
    role: textField(parsed.role) || request.role,
    bio: textField(parsed.bio),
    profile,
    level: number(parsed.level, 1, 1, 20),
    hp,
    maxHp,
    stats,
    inventory,
  }
}

export interface WorldRequest {
  provider: ProviderSettings
  locale: 'ru' | 'en'
  mode: 'original' | 'book'
  profile: BookProfile | null
  title: string
  premise: string
  /** Fields the player already typed: the model fills the gaps. */
  seed?: WorldInfo
}

const WORLD_SCHEMA = `{
  "name": "название мира, региона или города",
  "era": "эпоха, технологии, быт",
  "places": "ключевые места и география",
  "factions": "силы, фракции, власти, гильдии",
  "rules": "что возможно и невозможно: магия, боги, законы, табу",
  "tone": "жанр, настроение, стиль",
  "notes": "прочее, что ведущий должен помнить"
}`

/**
 * Builds the structured world description for a new campaign. The player's own
 * fields are kept; the model only fills the gaps.
 */
export async function generateWorld(request: WorldRequest): Promise<WorldInfo> {
  const russian = request.locale === 'ru'
  const canon = request.profile
    ? [
        request.profile.summary ? `${russian ? 'СЮЖЕТ' : 'PLOT'}: ${request.profile.summary}` : '',
        request.profile.world ? `${russian ? 'МИР КНИГИ' : 'BOOK WORLD'}: ${request.profile.world}` : '',
        request.profile.rules ? `${russian ? 'ПРАВИЛА' : 'RULES'}: ${request.profile.rules}` : '',
        request.profile.tone ? `${russian ? 'ТОН' : 'TONE'}: ${request.profile.tone}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : ''

  const system = russian
    ? [
        'Ты придумываешь мир для повествовательной ролевой игры.',
        'Мир должен быть конкретным и пригодным для игры: места, силы, правила и конфликты.',
        'Не противоречь канону книги и завязке кампании, если они даны.',
        'Верни строго один JSON-объект без markdown и комментариев по схеме:',
        WORLD_SCHEMA,
      ].join('\n')
    : [
        'You invent a world for a narrative role-playing game.',
        'The world must be concrete and playable: places, powers, rules and conflicts.',
        'Do not contradict the book’s canon or the campaign premise when they are given.',
        'Return exactly one JSON object without markdown or comments, using this schema:',
        WORLD_SCHEMA,
      ].join('\n')

  const user = [
    `${russian ? 'КАМПАНИЯ' : 'CAMPAIGN'}: ${request.title}`,
    request.premise ? `${russian ? 'ЗАВЯЗКА' : 'PREMISE'}: ${request.premise}` : '',
    canon,
    worldLines(request.seed, russian)
      ? `${russian ? 'УЖЕ ЗАДАНО ИГРОКОМ (сохрани)' : 'ALREADY SET BY THE PLAYER (keep it)'}:\n${worldLines(request.seed, russian)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const parsed = await requestJsonObject({
    provider: request.provider,
    system,
    user,
    temperature: 0.9,
    maxTokens: Math.min(request.provider.maxTokens || 900, 1200),
    russian,
  })

  const generated = normalizeWorld({
    ...request.seed,
    ...Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => typeof value === 'string' && value.trim()),
    ),
  })
  if (!generated) {
    throw new Error(russian ? 'Модель не описала мир.' : 'The model did not describe the world.')
  }
  return generated
}

/** How strictly the model should reproduce the book at the given setting. */export function adherenceGuidance(
  adherence: number,
  locale: 'ru' | 'en',
  mode: BookMode = 'plot',
): string {
  const value = Math.min(1, Math.max(0, adherence))
  if (locale === 'en') {
    if (mode === 'universe') {
      if (value >= 0.75) return 'Stay strictly inside the book’s canon: places, rules, tone and characters must not contradict it.'
      if (value >= 0.4) return 'Use the book’s world and rules as the default, allowing only small local inventions.'
      return 'Use the book as loose inspiration: keep the genre and the familiar names, but you may expand the world.'
    }
    if (value >= 0.85) return 'Follow the book almost word for word: reproduce its events, order and characters, adding only the player’s choices.'
    if (value >= 0.6) return 'Follow the book’s key events and order, allowing small detours between them.'
    if (value >= 0.35) return 'Keep the main storyline, but let the player change how scenes unfold.'
    return 'Treat the book as inspiration: keep the characters and the world, but the plot may go a different way.'
  }
  if (mode === 'universe') {
    if (value >= 0.75) return 'Строго держись канона книги: места, правила, тон и персонажи не должны ему противоречить.'
    if (value >= 0.4) return 'Считай мир и правила книги каноном, допуская лишь небольшие локальные дополнения.'
    return 'Опирайся на книгу как на вдохновение: сохраняй жанр и знакомые имена, но можешь расширять мир.'
  }
  if (value >= 0.85) return 'Следуй книге почти дословно: воспроизводи её события, их порядок и героев, добавляя только действия игрока.'
  if (value >= 0.6) return 'Следуй ключевым событиям книги и их порядку, допуская небольшие отклонения между ними.'
  if (value >= 0.35) return 'Сохраняй основную линию книги, но позволяй игроку менять то, как разворачиваются сцены.'
  return 'Считай книгу вдохновением: сохраняй героев и мир, но сюжет может пойти иначе.'
}

export interface OpeningRequest {
  provider: ProviderSettings
  locale: 'ru' | 'en'
  title: string
  premise: string
  bookId: string | null
  bookMode: BookMode
  adherence: number
  profile: BookProfile | null
  cast: CastMember[]
  /** Structured world description from the campaign editor. */
  world?: WorldInfo
}

/**
 * Writes the first scene with the model instead of leaving the player on an
 * empty page. Book campaigns pass the opening pages as canon; the model only
 * narrates, it does not call tools here.
 */
export async function generateOpening(request: OpeningRequest): Promise<string> {
  const russian = request.locale === 'ru'
  const canon: string[] = []
  if (request.bookId) {
    try {
      const chapter = await bookChapter(request.bookId, 0)
      if (chapter.body.trim()) {
        canon.push(`${russian ? 'НАЧАЛО КНИГИ' : 'BOOK OPENING'}:\n${chapter.body.slice(0, 9000)}`)
      }
    } catch {
      /* the opening can be written from the profile alone */
    }
  }
  if (request.profile) {
    const profile = request.profile
    canon.push(
      [
        profile.summary ? `${russian ? 'СЮЖЕТ' : 'PLOT'}: ${profile.summary}` : '',
        profile.world ? `${russian ? 'МИР' : 'WORLD'}: ${profile.world}` : '',
        profile.tone ? `${russian ? 'ТОН' : 'TONE'}: ${profile.tone}` : '',
        profile.rules ? `${russian ? 'ПРАВИЛА' : 'RULES'}: ${profile.rules}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }
  const cast = request.cast
    .map((member) => {
      const replaced = member.replaces
        ? russian
          ? ` Заменяет героя «${member.replaces}».`
          : ` Replaces “${member.replaces}”.`
        : ''
      const description = member.description ? ` ${member.description}` : ''
      return `${member.name}${member.role ? ` — ${member.role}` : ''}.${description}${replaced}`
    })
    .join('\n')

  const system = russian
    ? [
        'Ты ведущий литературной ролевой игры. Напиши начальную сцену кампании.',
        'Пиши во втором лице («ты»), в настоящем времени, 2–4 абзаца. Не задавай вопросов и не предлагай вариантов действий.',
        request.bookId
          ? request.bookMode === 'plot'
            ? 'Начни историю с самого начала книги, но не пересказывай текст дословно: преврати его в живую сцену.'
            : 'Придумай новую сцену в мире книги; сюжет книги не разыгрывай.'
          : 'Придумай яркое начало по завязке кампании.',
        adherenceGuidance(request.adherence, 'ru', request.bookMode),
        'Не раскрывай будущие события книги и не выдумывай фактов, противоречащих канону.',
      ].join('\n')
    : [
        'You are the host of a literary role-playing game. Write the campaign’s opening scene.',
        'Write in the second person (“you”), present tense, 2–4 paragraphs. Do not ask questions and do not offer choices.',
        request.bookId
          ? request.bookMode === 'plot'
            ? 'Start at the very beginning of the book, but do not retell it verbatim: turn it into a living scene.'
            : 'Invent a new scene inside the book’s world; do not replay the book’s plot.'
          : 'Invent a vivid opening from the campaign premise.',
        adherenceGuidance(request.adherence, 'en', request.bookMode),
        'Do not reveal future events and do not invent facts that contradict the canon.',
      ].join('\n')

  const parts = [
    `${russian ? 'КАМПАНИЯ' : 'CAMPAIGN'}: ${request.title}`,
    request.premise ? `${russian ? 'ЗАВЯЗКА' : 'PREMISE'}: ${request.premise}` : '',
    worldLines(request.world, russian),
    cast ? `${russian ? 'ПЕРСОНАЖИ' : 'CHARACTERS'}:\n${cast}` : '',
    ...canon,
  ]
    .filter(Boolean)
    .join('\n\n')

  const key = await loadSecret(request.provider.id)
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: parts },
  ]
  const outcome = await chat(
    requestId(),
    {
      baseUrl: request.provider.baseUrl,
      apiKey: key,
      model: request.provider.model,
      temperature: 0.85,
      maxTokens: Math.min(request.provider.maxTokens || 1200, 1400),
      disableThinking: request.provider.disableThinking,
    },
    messages,
  )
  const text = outcome.text.trim()
  if (!text) throw new Error(russian ? 'Модель вернула пустое начало.' : 'The model returned an empty opening.')
  return text
}
