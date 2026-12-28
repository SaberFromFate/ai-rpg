import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foreignWords, sanitizeNarration } from '../src/index'

test('book layout: a cut fragment, its full restart and a self-overwritten dialogue become one clean scene', () => {
  const raw = [
    'Сознание возвращается вместе с холодом, ползущим от сырой земли к лодыжкам. Затылок гудит тупой боль',
    '',
    'Затылок гудит тупой болью, когда ты поднимаешь голову и осваиваешься. Лагерь невелик: три повозки полукругом. Рядом с ближней повозкой, на брошенном добре, ты узнаёшь свой ствол и револьвер — лежат поверх кучи, на вид untouched.',
    '',
    '— Слушай, — шепчет она едва слышно, одними губами. — Когда он отвернётся, я столб расшатаю. Или верёвку перегрызу — эту дрянь я рву зубами.',
    '',
    '— Ты — к оружию. Куча у повозки, шагов десять. Успеешь, пока я его держу?',
    '',
    '— Ну, считаешь себя быстрым? Мне точно знать надо, на кого рассчитывать.— Слушай. — Голос — один шёпот, почти дыхание. — Когда он отвернётся, я столб вырву. Или верёвку перегрызу, это дольше. Мне не всё равно — мне надо, чтоб ты успел.',
    '',
    '— Там, у повозки, твоё железо. Шагов десять. Пока я его держу — беги и бери.',
    '',
    '— Так что решай. Считаешь себя быстрым?',
  ].join('\n')

  const clean = sanitizeNarration(raw)
  const paragraphs = clean.split('\n\n')

  // The unfinished opening is merged into its full variant; the complete first
  // sentence survives as the first paragraph of the scene.
  assert.equal(paragraphs[0], 'Сознание возвращается вместе с холодом, ползущим от сырой земли к лодыжкам.')
  assert.ok(paragraphs[1].startsWith('Затылок гудит тупой болью, когда ты поднимаешь голову'))
  assert.ok(!clean.includes('тупой боль\n'))
  assert.ok(!clean.includes('тупой боль\n\n'))

  // Draft before "рассчитывать.— Слушай" is gone, the final variant stays.
  assert.ok(!clean.includes('Ну, считаешь себя быстрым?'))
  assert.ok(!clean.includes('столб расшатаю'))
  assert.ok(!clean.includes('Ты — к оружию'))
  assert.ok(clean.includes('— Слушай. — Голос — один шёпот, почти дыхание. — Когда он отвернётся, я столб вырву.'))
  assert.ok(clean.includes('— Там, у повозки, твоё железо.'))
  assert.ok(clean.includes('— Так что решай. Считаешь себя быстрым?'))

  // Every dialogue paragraph is one remark starting with a dash on its own line.
  for (const paragraph of paragraphs.slice(2)) {
    assert.ok(paragraph.startsWith('— '), paragraph)
    assert.equal(paragraph.includes('\n'), false)
  }
  // The closed-up dash inside a dialogue line stays inside the same remark.
  assert.ok(!clean.includes('рассчитывать.—'))
})

test('a remark glued after narration moves to its own paragraph; spacing is typographic', () => {
  const raw = 'Он улыбнулся...  —  Слушай, — сказал он ,— у нас мало времени!  Она кивнула. -  Что делать?'
  const clean = sanitizeNarration(raw)
  assert.equal(
    clean,
    'Он улыбнулся…\n\n— Слушай, — сказал он, — у нас мало времени! Она кивнула.\n\n— Что делать?',
  )
})

test('each new thought gets a blank line, not a single line break', () => {
  const raw = 'Первая мысль.\nВторая мысль.\n\n\nТретья мысль.'
  assert.equal(sanitizeNarration(raw), 'Первая мысль.\n\nВторая мысль.\n\nТретья мысль.')
})

test('repeated sentences are shown once and repeated dialogue variants collapse to the longer one', () => {
  const raw = [
    '— Там, у повозки, твоё железо. Шагов десять. Пока я его держу — беги и бери.',
    '',
    '— У повозки твоё железо, шагов десять, пока я держу сторожа — беги и бери его.',
    '',
    '— Нет. Я останусь здесь и буду ждать удобного случая.',
  ].join('\n')
  const clean = sanitizeNarration(raw)
  const paragraphs = clean.split('\n\n')
  assert.equal(paragraphs.length, 2)
  // The later, longer variant is the final rewrite.
  assert.ok(paragraphs[0].startsWith('— У повозки твоё железо'))
  assert.equal(paragraphs[1], '— Нет. Я останусь здесь и буду ждать удобного случая.')

  const prose = sanitizeNarration(
    'Туман над рекой стоит стеной и не двигается. Он смотрит на воду. Туман над рекой стоит стеной и не двигается.',
  )
  assert.equal(prose, 'Туман над рекой стоит стеной и не двигается. Он смотрит на воду.')
})

test('reasoning tags never reach the prose; an unclosed block leaves nothing', () => {
  const open = '<' + 'think>'
  const close = '</' + 'think>'
  const raw = `${open}Сначала подумаю, потом напишу.${close}\n\nТы открываешь глаза.`
  assert.equal(sanitizeNarration(raw), 'Ты открываешь глаза.')
  assert.equal(sanitizeNarration(`${open}рассуждения оборвались на середине`), '')
})

test('a very long prose paragraph is split at sentence boundaries', () => {
  const sentence = (index: number) => `Предложение номер ${index} описывает одно ясное действие героя на странице романа.`
  const long = Array.from({ length: 8 }, (_, index) => sentence(index + 1)).join(' ')
  const clean = sanitizeNarration(long)
  const paragraphs = clean.split('\n\n')
  assert.ok(paragraphs.length >= 2, 'the wall of text is broken into book paragraphs')
  for (const paragraph of paragraphs) {
    assert.ok(paragraph.length < 520)
  }
})

test('foreignWords flags leaked English words but not names, abbreviations or allowed terms', () => {
  assert.deepEqual(foreignWords('На вид untouched. HP 12/15, NPC молчит.'), ['untouched'])
  assert.deepEqual(foreignWords('Kaira держит револьвер.', ['Kaira']), [])
  assert.deepEqual(foreignWords('Всё спокойно, револьвер рядом.'), [])
})