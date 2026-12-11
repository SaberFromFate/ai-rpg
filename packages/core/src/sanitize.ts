/**
 * Text hygiene for model output. Prose is user-facing, so protocol noise
 * (tool-call echoes, headings, stray fences) must not reach the reader.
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

function stripMetaLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !META_LINE.test(line))
    .filter((line) => !CHOICE_PROMPT.test(line))
    .filter((line) => !JSON_ONLY_LINE.test(line))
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

/** Full narration cleanup: no tool echoes, no code fences, no tripled blank lines. */
export function sanitizeNarration(text: string): string {
  const withoutFences = text.replace(/^\s*```[a-z]*\s*$/gim, '')
  return formatDialogue(stripMetaLines(stripToolEchoes(stripToolTags(withoutFences))))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
