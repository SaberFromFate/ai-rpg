/**
 * Text hygiene for model output. Prose is user-facing, so protocol noise
 * (tool-call echoes, headings, stray fences) must not reach the reader.
 *
 * Besides removing noise, the sanitizer also normalises the layout to book
 * style: every thought is its own paragraph, every remark starts on a new line
 * with an em dash, punctuation is spaced properly, a self-overwriting draft is
 * dropped in favour of its final variant and repeated sentences are not shown
 * twice.
 */

/** Drops `choices.offer({...})` style echoes, including multi-line arguments. */
export function stripToolEchoes(text: string): string {
  const output: string[] = []
  let skipDepth = 0
  let skipping = false

  for (const line of text.split('\n')) {
    if (!skipping && /^\s*[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\s*\(/.test(line)) {
      skipping = true
      skipDepth = 0
    }

    if (skipping) {
      for (const char of line) {
        if (char === '(') skipDepth += 1
        else if (char === ')') skipDepth -= 1
      }
      if (skipDepth <= 0) skipping = false
      continue
    }

    output.push(line)
  }

  return output.join('\n')
}

/**
 * Model self-talk that leaks into the scene between tool rounds:
 * "I need to offer the player concrete actions…", "Мне нужно вызвать
 * choices.offer…". Only lines that also mention the interface are dropped,
 * so ordinary English dialogue in a Russian story survives.
 */
const META_LINE =
  /^\s*(?:I\s+(?:need|should|must|will|'ll)|Let\s+me|Now\s+I|Мне\s+(?:нужно|следует|надо)|Теперь\s+(?:я|нужно|надо)|Надо)\b[^\n]*\b(?:offer|choices?|options?|player|tool|variant|вариант|игрок|инструмент)/i

/** Lines that only prompt the player to pick, duplicating the choices block. */
const CHOICE_PROMPT =
  /^\s*(?:Теперь\s+ты\s+(?:должен|можешь)|Теперь\s+выбери|Что\s+ты\s+(?:будешь\s+)?дела(?:ешь|ть)|Твой\s+(?:выбор|ход)|What\s+do\s+you\s+do|Now\s+you\s+must\s+choose|Choose\s+(?:your|an)\s+(?:action|option))\b/i

/** A bare JSON object left over from a tool call. */
const JSON_ONLY_LINE = /^\s*\{.*"(?:name|arguments|tool_calls?)"\s*:.*\}\s*$/

/** A line made only of role markers around tool calls. */
const ROLE_ONLY_LINE = /^\s*(?:assistant|system|user|tool)\s*:\s*$/i

/**
 * Hermes/Qwen templates wrap calls in `<tool_call>…</tool_call>`. The transport
 * lifts them out, but a truncated or unclosed block can still reach the prose,
 * so the reader must never see the tags themselves.
 */
function stripToolTags(text: string): string {
  return text
    .replace(/<\s*tool_call\s*>[\s\S]*?<\s*\/\s*tool_call\s*>/gi, '')
    .replace(/<\s*tool_call\s*>\s*(?=\{)[\s\S]*$/i, '')
    .replace(/<\s*\/?\s*tool_call\s*>/gi, '')
}

/**
 * Reasoning models (GLM, Qwen, DeepSeek) may put their chain of thought into
 * the content, either in `<think>` tags or before the answer. Tags are never
 * part of the scene; an unclosed block means the answer was cut off inside the
 * thoughts and there is no prose to keep.
 */
function stripThinkBlocks(text: string): string {
  return text.replace(
    /<\s*(?:think|thinking|reasoning)\s*>[\s\S]*?(?:<\s*\/\s*(?:think|thinking|reasoning)\s*>|$)/gi,
    '',
  )
}

function stripMetaLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !META_LINE.test(line))
    .filter((line) => !CHOICE_PROMPT.test(line))
    .filter((line) => !JSON_ONLY_LINE.test(line))
    .filter((line) => !ROLE_ONLY_LINE.test(line))
    .join('\n')
}

const SPEECH_VERB =
  /^(?:сказ|говор|ответ|спрос|спрашива|произн|прошепт|шепн|шепч|крик|рявкн|брос|добав|проборт|повтор|выдохн|фыркн|усмехн|замет|подума|отозв|позв|предупред|приказ|буркн|процед|вздохн|хмыкн|отвеча|замеча|добавля|броса)/i

/**
 * Russian prose marks direct speech with an em dash on a new line, not with
 * quotation marks. Models mix both styles, so quoted speech is rewritten into
 * dash dialogue. Only «ёлочки» and „лапки“ are touched: straight double quotes
 * stay untouched for English scenes.
 */
function convertDialogueLine(line: string): string {
  let out = ''
  let cursor = 0

  while (true) {
    const open = line.indexOf('«', cursor)
    if (open < 0) {
      out += line.slice(cursor)
      break
    }
    const close = line.indexOf('»', open + 1)
    if (close < 0) {
      out += line.slice(cursor)
      break
    }

    const before = line.slice(cursor, open)
    const body = line.slice(open + 1, close)
    const rest = line.slice(close + 1)

    const atLineStart = (out + before).trim() === ''
    const afterColon = /:\s*$/.test(before)
    const afterSentence = /[.!?…]\s+$/.test(before)
    const afterDash = /[—–]\s*$/.test(before)
    const attribution = /^\s*,\s*[—–-]\s*/.test(rest)
    const dashAttribution = /^\s*[—–-]\s*/.test(rest)
    const endOfLine = /^[.!?…]?\s*$/.test(rest)
    const narrationFollows = /^[.!?…]?\s+[А-ЯЁA-Z]/.test(rest)
    const looksSpeech = /[,!?…—]/.test(body) || body.length > 40
    const verbAfterDash =
      dashAttribution && SPEECH_VERB.test(rest.replace(/^\s*[—–-]\s*/, ''))

    const speech =
      afterDash ||
      afterColon ||
      (afterSentence && (attribution || endOfLine || (narrationFollows && looksSpeech))) ||
      (atLineStart &&
        (endOfLine ||
          attribution ||
          (dashAttribution && (verbAfterDash || looksSpeech)) ||
          (narrationFollows && looksSpeech)))

    out += before
    if (!speech) {
      out += `«${body}»`
      cursor = close + 1
      continue
    }

    // Dialogue that follows narration starts its own paragraph.
    if (!atLineStart && afterSentence) {
      out = out.replace(/\s+$/, '') + '\n\n'
    }
    out += afterDash ? body : `— ${body}`
    let next = close + 1

    if (attribution) {
      // “— Жена, — повторяешь ты.”
      const match = rest.match(/^\s*,\s*[—–-]\s*/)
      if (match) {
        out += ', — '
        next += match[0].length
      }
    } else if (dashAttribution) {
      // “— Жена — повторяешь ты.” gains the comma Russian typography expects.
      const match = rest.match(/^\s*[—–-]\s*/)
      if (match) {
        out += ', — '
        next += match[0].length
      }
    } else if (/^[.!?…]/.test(rest)) {
      const punct = rest[0]
      const afterPunct = rest.slice(1)
      if (/^\s+[А-ЯЁA-Z]/.test(afterPunct)) {
        // Narration after the spoken line gets its own paragraph.
        const match = afterPunct.match(/^\s+/)
        out += `${punct}\n\n`
        next += 1 + (match ? match[0].length : 0)
      } else {
        out += punct
        next += 1
      }
    } else if (/^\s+[А-ЯЁA-Z]/.test(rest)) {
      // Speech followed by narration without punctuation.
      const match = rest.match(/^\s+/)
      out += '.\n\n'
      next += match ? match[0].length : 0
    }

    cursor = next
  }

  return out
}

/** Rewrites quoted dialogue as dash dialogue, line by line. */
export function formatDialogue(text: string): string {
  const normalized = text.replace(/„([^“\n]+)“/g, '«$1»')
  return normalized
    .split('\n')
    .map((line) => convertDialogueLine(line))
    .join('\n')
}

/* ------------------------------------------------------------------ */
/* Book layout                                                         */
/* ------------------------------------------------------------------ */

/**
 * Splits a paragraph into sentences, keeping the terminal punctuation and a
 * closing quote/bracket. A boundary is a terminal mark followed by whitespace
 * or the end of the paragraph, so decimals and abbreviations stay intact.
 */
function splitSentences(paragraph: string): string[] {
  const parts: string[] = []
  let start = 0
  let index = 0

  while (index < paragraph.length) {
    const char = paragraph[index]
    if (char === '.' || char === '!' || char === '?' || char === '…') {
      let end = index + 1
      while (end < paragraph.length && /[»"')]/.test(paragraph[end])) end += 1
      const next = paragraph[end]
      if (next === undefined || /\s/.test(next)) {
        const sentence = paragraph.slice(start, end).trim()
        if (sentence) parts.push(sentence)
        start = end
        while (start < paragraph.length && /\s/.test(paragraph[start])) start += 1
        index = start
        continue
      }
    }
    index += 1
  }

  const tail = paragraph.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

function sentenceKey(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim()
}

/**
 * Unifies dash style and puts every remark on its own paragraph.
 *
 * Two glued patterns are repaired here:
 *  - `…рассчитывать.— Слушай.` inside a dialogue line is the model restarting
 *    its own remark: everything before the restart is a dropped draft.
 *  - `…конец. — Слушай.` or `Он говорит: — Иди.` is two pieces glued on one
 *    line; the remark moves to its own paragraph.
 */
function normalizeDashesAndBreaks(text: string): string {
  let output = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
  // En dashes are em dashes in Russian prose, except inside numeric ranges.
  output = output.replace(/–/g, '—').replace(/(\d)—(\d)/g, '$1–$2')
  // A spaced hyphen is a dash in prose: "Она кивнула. - Что делать?"
  output = output.replace(/[ \t]+-[ \t]+/g, ' — ')
  output = output.replace(/\.{3,}/g, '…')

  const paragraphs: string[] = []
  for (const rawLine of output.split('\n')) {
    let line = rawLine.trim()
    if (!line) continue

    if (/^[—–-]/.test(line)) {
      // The model rewrote its remark without a space before the dash.
      const restarts = [...line.matchAll(/[.!?…]—(?=\s*(?:[А-ЯЁA-Z]|«))/g)]
      if (restarts.length > 0) {
        const last = restarts[restarts.length - 1]
        const cut = (last.index ?? 0) + last[0].length - 1
        line = `— ${line.slice(cut + 1).trim()}`
      }
      // Inside a remark an attributed dash continues the same speech, so the
      // only forced break is a colon before a nested remark.
      line = line.replace(/:\s*—\s*/g, ':\n\n— ')
    } else {
      // A remark glued after a narrative sentence ending or after a colon.
      line = line.replace(/([.!?…])\s*—\s*(?=[А-ЯЁA-Z«])/g, '$1\n\n— ')
      line = line.replace(/:\s*—\s*/g, ':\n\n— ')
    }

    for (const piece of line.split(/\n+/)) {
      const value = piece.trim()
      if (value) paragraphs.push(value)
    }
  }
  return paragraphs.join('\n\n')
}

/** Russian typography for one paragraph. */
function normalizeParagraph(paragraph: string): string {
  let value = paragraph.replace(/[ \t]+/g, ' ').trim()
  if (!value) return ''

  // A leading hyphen/en dash becomes the dialogue em dash.
  if (/^[—–-]\s*/.test(value)) value = `— ${value.replace(/^[—–-]\s*/, '')}`

  // Uniform spacing around em dashes.
  value = value.replace(/\s*—\s*/g, ' — ').trim()

  // No space before punctuation, one space after it when a word follows.
  value = value.replace(/[ \t]+([,.;:!?…])/g, '$1')
  value = value.replace(/([,;:])(?=[^\s\d)»"—–])/g, '$1 ')
  value = value.replace(/([.!?…])(?=[А-ЯЁA-Z«"])/g, '$1 ')
  value = value.replace(/([!?…])\.+/g, '$1')
  value = value.replace(/\.{2,}/g, '.')
  value = value.replace(/…{2,}/g, '…')

  // No space after an opening quote/bracket, none before a closing one.
  value = value.replace(/«[ \t]+/g, '«')
  value = value.replace(/[ \t]+([»)])/g, '$1')
  value = value.replace(/\([ \t]+/g, '(')
  value = value.replace(/[ \t]{2,}/g, ' ').trim()
  return value
}

/**
 * Old turns stored by earlier versions can contain a cut-off paragraph followed
 * by the full variant starting with the very same words. The unfinished tail is
 * dropped, while any complete sentences before it stay.
 */
function mergeUnfinished(paragraphs: string[]): string[] {
  const result: string[] = []
  for (let index = 0; index < paragraphs.length; index += 1) {
    const current = paragraphs[index]
    const next = paragraphs[index + 1]
    if (next && !/[.!?…»"')]\s*$/.test(current)) {
      const sentences = splitSentences(current)
      const tail = sentences[sentences.length - 1] ?? ''
      const tailLower = tail.toLowerCase()
      if (tailLower.length >= 12 && next.toLowerCase().startsWith(tailLower)) {
        const rest = sentences.slice(0, -1).join(' ').trim()
        if (rest) result.push(rest)
        continue
      }
    }
    result.push(current)
  }
  return result
}

const STOP_WORDS = new Set([
  'это', 'этот', 'эта', 'эти', 'эту', 'как', 'что', 'чтобы', 'когда', 'только', 'ещё', 'еще',
  'уже', 'меня', 'тебя', 'себя', 'его', 'её', 'ее', 'они', 'она', 'оно', 'мы', 'вы', 'наш', 'ваш',
  'свой', 'свою', 'свои', 'был', 'была', 'было', 'были', 'буду', 'будет', 'будут', 'может',
  'можно', 'надо', 'нужно', 'при', 'для', 'без', 'под', 'над', 'про', 'через', 'пока', 'или',
  'если', 'чем', 'тем', 'всё', 'все', 'так', 'там', 'тут', 'здесь', 'него', 'неё', 'нее', 'ним',
  'ней', 'них', 'мне', 'тебе', 'ему', 'ей', 'им', 'нас', 'вас', 'вами', 'нами', 'ли', 'же', 'бы',
  'не', 'ни', 'но', 'а', 'и', 'в', 'во', 'на', 'с', 'со', 'к', 'ко', 'у', 'о', 'об', 'от', 'до',
  'по', 'за', 'из', 'ты', 'я', 'он', 'да', 'нет', 'этом', 'этого', 'будто', 'словно',
])

function significantWords(paragraph: string): Set<string> {
  const words = paragraph.toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я0-9]+/g) ?? []
  return new Set(words.filter((word) => word.length >= 3 && !STOP_WORDS.has(word)))
}

/**
 * Two dialogue remarks are variants of the same line when they share enough
 * content words (the model wrote a weaker paraphrase). The more complete
 * variant wins; a tie keeps the later one, as models put the final rewrite last.
 */
function dialogueVariants(left: string, right: string): boolean {
  const a = significantWords(left)
  const b = significantWords(right)
  if (a.size < 4 || b.size < 4) return false
  let shared = 0
  for (const word of a) if (b.has(word)) shared += 1
  if (shared < 4) return false
  return shared / Math.min(a.size, b.size) >= 0.35
}

/**
 * Drops repeated sentences and duplicate variants of a dialogue reply. This is
 * what keeps a model that "thinks aloud" from showing two drafts of the same
 * remark in one answer.
 */
function collapseRepetitions(paragraphs: string[]): string[] {
  const seen = new Set<string>()
  const deduped: string[] = []

  for (const paragraph of paragraphs) {
    const sentences = splitSentences(paragraph)
    const kept: string[] = []
    for (const sentence of sentences) {
      const key = sentenceKey(sentence)
      const significant = key.split(' ').filter((word) => word.length >= 3)
      const comparable = key.length >= 18 && significant.length >= 3
      if (comparable && seen.has(key)) continue
      if (comparable) seen.add(key)
      kept.push(sentence)
    }
    const joined = kept.join(' ').replace(/\s+/g, ' ').trim()
    if (joined && !/^[—\s,.;:!?…–-]*$/.test(joined)) deduped.push(joined)
  }

  const keep = deduped.map(() => true)
  for (let left = 0; left < deduped.length; left += 1) {
    if (!keep[left] || !deduped[left].startsWith('—')) continue
    for (let right = left + 1; right < deduped.length; right += 1) {
      if (!keep[right] || !deduped[right].startsWith('—')) continue
      if (!dialogueVariants(deduped[left], deduped[right])) continue
      if (wordCount(deduped[right]) >= wordCount(deduped[left])) {
        keep[left] = false
        break
      }
      keep[right] = false
    }
  }

  return deduped.filter((_, index) => keep[index])
}

/**
 * A wall of text is hard to read on a phone. Non-dialogue paragraphs longer than
 * a book page are split into groups of sentences at natural boundaries.
 */
function breakLongParagraphs(paragraphs: string[]): string[] {
  const result: string[] = []
  for (const paragraph of paragraphs) {
    if (paragraph.startsWith('—') || paragraph.length <= 520) {
      result.push(paragraph)
      continue
    }
    const sentences = splitSentences(paragraph)
    if (sentences.length <= 6) {
      result.push(paragraph)
      continue
    }
    let group: string[] = []
    for (const sentence of sentences) {
      group.push(sentence)
      if (group.length >= 3 && group.join(' ').length >= 320) {
        result.push(group.join(' '))
        group = []
      }
    }
    if (group.length > 0) result.push(group.join(' '))
  }
  return result
}

export interface SanitizeOptions {
  /** Writer produced only dialogue: variants are compared across all paragraphs. */
  dialogueOnly?: boolean
}

/** Full narration cleanup: no noise, book layout, no duplicate drafts. */
export function sanitizeNarration(text: string, _options: SanitizeOptions = {}): string {
  let clean = stripThinkBlocks(text)
  clean = clean.replace(/^\s*```[a-z]*\s*$/gim, '')
  clean = stripMetaLines(stripToolEchoes(stripToolTags(clean)))
  clean = formatDialogue(clean)
  clean = normalizeDashesAndBreaks(clean)
  const paragraphs = clean.split(/\n{2,}/).map(normalizeParagraph).filter(Boolean)
  const merged = mergeUnfinished(paragraphs)
  const collapsed = collapseRepetitions(merged)
  const broken = breakLongParagraphs(collapsed)
  return broken.join('\n\n').trim()
}

/* ------------------------------------------------------------------ */
/* Language guard                                                      */
/* ------------------------------------------------------------------ */

const LATIN_ALLOWED = new Set([
  'hp', 'xp', 'mp', 'sp', 'lv', 'dnd', 'npc', 'd20', 'md', 'ok', 'okay', 'wifi', 'wi-fi', 'usb',
  'api', 'url', 'id', 'ai', 'rpg', 'gpt', 'llm', 'sql', 'json', 'html', 'css', 'pdf', 'ui', 'ux',
  'gm', 'dm', 'exe', 'apk', 'ff', 'gps', 'sms',
])

/**
 * Latin-script words that leaked into a Russian text ("на вид untouched").
 * Short all-caps abbreviations and terms from the allow-list are not flagged;
 * names from the game state are passed in as `allowed`.
 */
export function foreignWords(text: string, allowed: Iterable<string> = []): string[] {
  const names = new Set([...LATIN_ALLOWED])
  for (const item of allowed) names.add(item.toLowerCase())
  const found = new Set<string>()
  for (const match of text.matchAll(/[A-Za-z][A-Za-z'-]{2,}/g)) {
    const word = match[0]
    const lower = word.toLowerCase()
    if (names.has(lower)) continue
    if (word.length <= 5 && word === word.toUpperCase()) continue
    found.add(word)
  }
  return [...found]
}