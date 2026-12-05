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

function stripMetaLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !META_LINE.test(line))
    .join('\n')
}

/** Full narration cleanup: no tool echoes, no code fences, no tripled blank lines. */
export function sanitizeNarration(text: string): string {
  const withoutFences = text.replace(/^\s*```[a-z]*\s*$/gim, '')
  return stripMetaLines(stripToolEchoes(withoutFences))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
