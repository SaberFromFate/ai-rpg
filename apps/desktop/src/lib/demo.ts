import type { Locale } from '@airpg/ui'

/**
 * Stage 0 has no engine yet, so the library and the game screen are fed by a
 * small localized demo dataset. It exists purely to validate the layout and
 * typography; nothing here is persisted.
 */

export type DemoMode = 'original' | 'book'

export interface DemoCampaign {
  id: string
  title: string
  mode: DemoMode
  turns: number
  cover: 'ash' | 'harbor' | 'book'
}

export interface DemoCharacter {
  name: string
  level: number
  hp: { current: number; max: number }
  stats: Array<{ label: string; value: number }>
}

export interface DemoContent {
  campaigns: DemoCampaign[]
  chapters: string[]
  currentChapter: number
  pastScenes: string[]
  scene: string
  choices: string[]
  character: DemoCharacter
  inventory: string[]
  journal: string[]
}

const ru: DemoContent = {
  campaigns: [
    { id: 'ash', title: 'Пепел над Тарном', mode: 'original', turns: 34, cover: 'ash' },
    { id: 'harbor', title: 'Дорога в Лунный порт', mode: 'original', turns: 12, cover: 'harbor' },
    { id: 'innsmouth', title: 'Тень над Иннсмутом', mode: 'book', turns: 7, cover: 'book' },
  ],
  chapters: [
    'Пролог. Дым на горизонте',
    'Глава I. Переправа',
    'Глава II. Стены Тарна',
    'Глава III. То, что осталось',
  ],
  currentChapter: 1,
  pastScenes: [
    'Третий день над Тарном стоял дым — не пожарный, тяжёлый и низкий, а какой-то неподвижный, будто сама земля выдыхала его из трещин. Эйра смотрела на него с холма и считала вдохи, чтобы не начать считать что-то другое.',
    'Старик у развилки не взял монету. Он только повернул голову к западу, где за лесом лежала переправа, и сказал: «Через воду не ходи. Вода сегодня помнит больше, чем ты».',
  ],
  scene:
    'Переправа встретила её туманом, который не двигался. Паром стоял у берега, притянутый канатом, и на его борту сидел человек в мокром плаще — сидел так, будто ждал здесь неделю и не собирался уходить. Когда Эйра подошла ближе, он поднял голову, и она увидела, что глаза у него закрыты.\n\n«Ещё одна», — сказал он негромко, не открывая глаз. «Тебе на тот берег. Всем на тот берег. Только обратно паром уже не ходит, и об этом почему-то никто не спрашивает».',
  choices: [
    'Окликнуть паромщика и спросить о дыме',
    'Осмотреть лодку, привязанную у берега',
    'Пойти берегом, держась кромки деревьев',
  ],
  character: {
    name: 'Эйра из Тарна',
    level: 3,
    hp: { current: 14, max: 18 },
    stats: [
      { label: 'Сила', value: 10 },
      { label: 'Ловкость', value: 16 },
      { label: 'Воля', value: 14 },
      { label: 'Харизма', value: 12 },
    ],
  },
  inventory: ['Фонарь', 'Кинжал', 'Верёвка 15 м', '12 монет'],
  journal: [
    'Дым над Тарном не рассеивается третьи сутки.',
    'Старик у развилки предупредил: через воду не ходить.',
    'Паромщик на переправе сидит с закрытыми глазами.',
  ],
}

const en: DemoContent = {
  campaigns: [
    { id: 'ash', title: 'Ash over Tarn', mode: 'original', turns: 34, cover: 'ash' },
    { id: 'harbor', title: 'The Road to Moon Harbour', mode: 'original', turns: 12, cover: 'harbor' },
    { id: 'innsmouth', title: 'The Shadow over Innsmouth', mode: 'book', turns: 7, cover: 'book' },
  ],
  chapters: [
    'Prologue. Smoke on the Horizon',
    'Chapter I. The Crossing',
    'Chapter II. The Walls of Tarn',
    'Chapter III. What Remained',
  ],
  currentChapter: 1,
  pastScenes: [
    'For three days the smoke had hung over Tarn — not the smoke of a fire, heavy and low, but something motionless, as if the earth itself were breathing it out of its cracks. Eira watched it from the hill and counted her breaths so as not to start counting something else.',
    'The old man at the fork would not take her coin. He only turned his head west, where the crossing lay beyond the wood, and said: “Do not go by the water. The water remembers more than you do today.”',
  ],
  scene:
    'The crossing met her with fog that did not move. The ferry stood at the bank, held by its rope, and a man in a soaked cloak sat on its deck — sat as though he had waited a week and had no intention of leaving. When Eira came closer he raised his head, and she saw that his eyes were closed.\n\n“Another one,” he said quietly, without opening them. “You want the far bank. Everyone wants the far bank. Only the ferry does not come back any more, and somehow nobody asks about that.”',
  choices: [
    'Call out to the ferryman and ask about the smoke',
    'Examine the boat tied up at the bank',
    'Follow the shore, keeping to the treeline',
  ],
  character: {
    name: 'Eira of Tarn',
    level: 3,
    hp: { current: 14, max: 18 },
    stats: [
      { label: 'Strength', value: 10 },
      { label: 'Agility', value: 16 },
      { label: 'Will', value: 14 },
      { label: 'Charisma', value: 12 },
    ],
  },
  inventory: ['Lantern', 'Dagger', '15 m rope', '12 coins'],
  journal: [
    'The smoke over Tarn has not lifted for three days.',
    'The old man at the fork warned: do not go by the water.',
    'The ferryman sits with his eyes closed.',
  ],
}

const CONTENT: Record<Locale, DemoContent> = { ru, en }

export function demoContent(locale: Locale): DemoContent {
  return CONTENT[locale] ?? ru
}
