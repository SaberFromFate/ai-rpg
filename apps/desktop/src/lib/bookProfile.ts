import { chat, loadSecret, type ChatMessage } from './tauri'
import { bookChapter, bookDetail, type BookProfile } from './library'
import type { ProviderSettings } from './providers'

function requestId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `profile-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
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
  const key = await loadSecret(provider.id)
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

  const outcome = await chat(
    requestId(),
    {
      baseUrl: provider.baseUrl,
      apiKey: key,
      model: provider.model,
      temperature: 0.2,
      maxTokens: Math.min(provider.maxTokens || 2048, 3072),
      disableThinking: provider.disableThinking,
    },
    messages,
  )

  const raw = outcome.text.trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new Error(russian ? 'Модель вернула не JSON.' : 'The model did not return JSON.')
  }
  const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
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
