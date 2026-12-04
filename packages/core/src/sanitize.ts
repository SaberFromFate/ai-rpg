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

/** Full narration cleanup: no tool echoes, no code fences, no tripled blank lines. */
export function sanitizeNarration(text: string): string {
  const withoutFences = text.replace(/^\s*```[a-z]*\s*$/gim, '')
  return stripToolEchoes(withoutFences)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
