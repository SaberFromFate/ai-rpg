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

/** Full narration cleanup: no tool echoes, no code fences, no tripled blank lines. */
export function sanitizeNarration(text: string): string {
  const withoutFences = text.replace(/^\s*```[a-z]*\s*$/gim, '')
  return stripMetaLines(stripToolEchoes(stripToolTags(withoutFences)))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
