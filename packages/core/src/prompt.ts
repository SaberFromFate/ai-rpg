import type { ChatMessage } from './chat'
import type { ToolDefinition } from './chat'
import { xpToNext } from './progression'
import type { CharacterBio, GameState, WorldInfo } from './types'

export interface PromptOptions {
  language?: string
  style?: string
  maxWords?: number
}

/** Default prose style shared by the classic narrator, director and writers. */
export const DEFAULT_STYLE =
  'живое тёмное фэнтези: плотная атмосферная проза с ясной причинно-следственной связью, живые диалоги, конкретные детали, без пафоса и без сухих пересказов'

function clockText(day: number, minute: number): string {
  return `день ${day}, ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

const WORLD_LABELS: Array<[keyof WorldInfo, string]> = [
  ['name', 'мир'],
  ['era', 'эпоха'],
  ['places', 'места'],
  ['factions', 'силы и фракции'],
  ['rules', 'правила'],
  ['tone', 'тон'],
  ['notes', 'заметки'],
]

const BIO_LABELS: Array<[keyof CharacterBio, string]> = [
  ['gender', 'пол'],
  ['race', 'раса'],
  ['className', 'класс'],
  ['age', 'возраст'],
  ['appearance', 'внешность'],
  ['personality', 'характер'],
  ['background', 'прошлое'],
  ['goal', 'цель'],
]

/** One-line structured biography for the prompt and the people panel. */
export function bioText(bio: CharacterBio | undefined): string {
  if (!bio) return ''
  const parts = BIO_LABELS.flatMap(([key, label]) => {
    const value = bio[key]
    return typeof value === 'string' && value.trim() ? [`${label}: ${value.trim()}`] : []
  })
  if (bio.traits?.length) parts.push(`особенности: ${bio.traits.join(', ')}`)
  if (bio.notes?.trim()) parts.push(`заметки: ${bio.notes.trim()}`)
  return parts.join('; ')
}

const QUEST_MARK: Record<string, string> = { active: '!', done: '✓', failed: '✗' }

/** Compact, human-readable snapshot injected into the system prompt. */
export function stateSummary(state: GameState): string {
  const character = state.character
  const stats = Object.entries(character.stats)
    .map(([name, value]) => `${name} ${value}`)
    .join(', ')
  const inventory = state.inventory.length
    ? state.inventory.map((item) => (item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name)).join(', ')
    : 'пусто'
  const facts = state.facts
    .slice(-8)
    .map((fact) => `— [${fact.kind}] ${fact.text}`)
    .join('\n')
  const npcs = state.npcs
    .filter((npc) => npc.alive !== false && !npc.party)
    .slice(-10)
    .map((npc) => {
      const details = [
        npc.role,
        npc.relationship,
        npc.aliases?.length ? `известен как ${npc.aliases.join(', ')}` : '',
        npc.attitude !== 0 ? `отношение ${npc.attitude > 0 ? '+' : ''}${npc.attitude}` : '',
        bioText(npc.profile),
      ]
        .filter(Boolean)
        .join(', ')
      return `— ${npc.name}${details ? ` (${details})` : ''}${npc.notes ? `: ${npc.notes}` : ''}`
    })
    .join('\n')
  const party = state.npcs
    .filter((npc) => npc.party && npc.alive !== false)
    .map((npc) => {
      const stats = npc.stats
        ? Object.entries(npc.stats)
            .map(([name, value]) => `${name} ${value}`)
            .join(', ')
        : ''
      const hp = npc.hp !== undefined && npc.maxHp !== undefined ? `HP ${npc.hp}/${npc.maxHp}` : ''
      const level = npc.level ? `уровень ${npc.level}` : ''
      const xp =
        npc.level !== undefined ? `опыт ${npc.xp ?? 0}/${xpToNext(npc.level)}` : ''
      const points = npc.statPoints ? `очки характеристик ${npc.statPoints}` : ''
      const bio = bioText(npc.profile)
      const details = [npc.role, npc.relationship, level, xp, points, hp, stats, bio].filter(Boolean).join(', ')
      return `— ${npc.name}${details ? ` (${details})` : ''}`
    })
    .join('\n')
  const dead = state.npcs
    .filter((npc) => npc.alive === false)
    .map((npc) => `— ${npc.name}${npc.role ? ` (${npc.role})` : ''}`)
    .join('\n')
  const quests = state.quests
    .slice(-8)
    .map((quest) => `— ${QUEST_MARK[quest.status] ?? '!'} ${quest.title}${quest.notes ? `: ${quest.notes}` : ''}`)
    .join('\n')
  const flags = Object.entries(state.flags)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ')
  const world = state.world
    ? WORLD_LABELS.flatMap(([key, label]) => {
        const value = state.world?.[key]
        return value ? [`${label}: ${value}`] : []
      }).join('\n')
    : ''

  return [
    `Ход: ${state.turn}`,
    `Место: ${state.location}`,
    `Время: ${clockText(state.clock.day, state.clock.minute)}`,
    `Игрок: ${character.name}, уровень ${character.level}, опыт ${character.xp}/${xpToNext(character.level)}${
      character.statPoints ? `, нераспределённых очков ${character.statPoints}` : ''
    }`,
    character.bio ? `О персонаже: ${character.bio}` : '',
    bioText(character.profile) ? `Досье персонажа: ${bioText(character.profile)}` : '',
    `Здоровье: ${character.hp}/${character.maxHp}`,
    `Характеристики: ${stats}`,
    `Инвентарь: ${inventory}`,
    world ? `Мир:\n${world}` : '',
    party ? `Команда (в пати, видны статы):\n${party}` : 'Команда: пусто',
    npcs ? `Знакомые:\n${npcs}` : '',
    dead ? `Погибшие знакомые:\n${dead}` : '',
    quests ? `Задания (! в работе, ✓ выполнено, ✗ провалено):\n${quests}` : '',
    flags ? `Флаги мира: ${flags}` : '',
    facts ? `Известные факты:\n${facts}` : 'Известных фактов пока нет.',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function toolSignature(tool: ToolDefinition): string {
  const parameters = tool.parameters as {
    properties?: Record<string, { type?: string; items?: { type?: string } }>
    required?: string[]
  }
  const required = new Set(parameters.required ?? [])
  const fields = Object.entries(parameters.properties ?? {})
    .map(([name, spec]) => {
      const type =
        spec.type === 'array' && spec.items?.type
          ? `array<${spec.items.type}>`
          : (spec.type ?? 'value')
      return `${name}${required.has(name) ? '' : '?'}:${type}`
    })
    .join(', ')
  return `${tool.name}(${fields})`
}

/** Some GGUF chat templates ignore the native `tools` field. A compact text
 * registry lets those models call tools by writing a `<tool_call>` block. */
function toolProtocol(tools: ToolDefinition[]): string {
  return [
    'ФОРМАТ ВЫЗОВА ИНСТРУМЕНТА:',
    'Если движок не поддерживает нативные вызовы, вызови инструмент отдельным блоком:',
    '<tool_call>{"name":"dice.roll","arguments":{"stat":"Ловкость","dc":12}}</tool_call>',
    'Не встраивай этот блок в середину фразы и не пересказывай его в прозе.',
    'Инструменты:',
    ...tools.map((tool) => `- ${toolSignature(tool)}`),
  ].join('\n')
}

export function buildSystemPrompt(
  state: GameState,
  tools: ToolDefinition[],
  options: PromptOptions = {},
): string {
  const language = options.language ?? 'русском'
  const maxWords = options.maxWords ?? 170
  const style = options.style ?? DEFAULT_STYLE
  const names = new Set(tools.map((tool) => tool.name))
  const toolNames = tools.map((tool) => tool.name).join(', ')

  const rules = [
    names.has('dice.roll')
      ? '- ПРОВЕРКА ОБЯЗАТЕЛЬНА. Если исход действия не гарантирован — драка, лазание, прыжок, скрытность, взлом, убеждение, выживание, — сначала вызови dice.roll и только потом опиши уже полученный результат. Не описывай успех или провал до броска.'
      : '- Ты не описываешь броски и числа: проверки в этой истории не используются.',
    ...(names.has('npc.check')
      ? ['- Когда опасность или напряжение касается спутника или знакомого, его спасбросок бросай через npc.check по его характеристикам. Не решай за НПС, выдержит ли он, без броска.']
      : []),
    ...(names.has('inventory.add')
      ? ['- Ты не создаёшь и не теряешь предметы в прозе: получение — inventory.add, потеря — inventory.remove.']
      : []),
    ...(names.has('character.update')
      ? ['- Урон и лечение применяй только через character.update. Никогда не пиши числа здоровья, «−3 hp», «10/18» в тексте.']
      : []),
    ...(names.has('character.level_up')
      ? ['- Уровень поднимай через character.level_up только после настоящей вехи: завершённой арки, трудной победы, важной клятвы. Каждый уровень даёт 2 очка характеристик — распределяй их через character.update.']
      : []),
    ...(names.has('character.award_xp')
      ? ['- Опыт начисляется сам за ходы, проверки, задания и победы. За крупное достижение можешь добавить character.award_xp, но не за каждую мелочь.']
      : []),
    ...(names.has('npc.update')
      ? ['- Встреченных персонажей, их отношение, связь с игроком, структурированное досье и статы сохраняй через npc.update. Погибших отмечай alive=false, спутников — party=true.',
         '- Один человек — одна карточка. Перед npc.update сверься с «Командой» и «Знакомыми»: если это тот же персонаж под новым именем, титулом или прозвищем, передай previousName (или вызови npc.rename), а не заводи вторую карточку. BIO, роль и заметки обновляй у существующей карточки.',
         '- Если у спутника остались нераспределённые очки характеристик, в этом же ходе подними ему 1–2 характеристики через npc.update stats — те, что соответствуют его роли и событиям сцены.',
         '- Уровень и опыт спутников растут автоматически вместе с партией; не выставляй им level и xp вручную, только распределяй очки характеристик.']
      : []),
    ...(names.has('npc.rename')
      ? ['- Если персонаж назвал настоящее имя, не заводи вторую карточку: вызови npc.rename со старым именем из состояния и новым именем. Прежнее имя останется псевдонимом.']
      : []),
    ...(names.has('npc.relationship')
      ? ['- Родство и близость (друг, жена, любовница, бывший, наставник, враг) веди через npc.relationship; не выдумывай их в прозе без фиксации. Если статус изменился по сцене — обнови его в том же ходе, не оставляй старый.']
      : []),
    ...(names.has('party.set')
      ? ['- Персонаж, который идёт, едет, ночует, бежит или сражается вместе с игроком, — спутник. В том же ходе отметь его party.set (inParty=true) или npc.update party=true, а не оставляй в «Знакомых».',
         '- Вступая в команду, спутник получает характеристики и здоровье: если их нет, задай их через npc.update (6 характеристик: Сила, Ловкость, Воля, Интеллект, Мудрость, Харизма).']
      : []),
    ...(names.has('rest.take')
      ? ['- Игрок не управляет отдыхом: если по сцене герой спит, ночует, лечится или долго сидит у огня, ты сам вызываешь rest.take. Он восстанавливает HP и снаряжение и двигает время.']
      : []),
    ...(names.has('quest.log')
      ? ['- Цели, обещания и тайны веди через quest.log. Как только задание выполнено или провалено по сцене, в том же ходе закрой его статусом done или failed — не жди отдельной просьбы. За это начисляется опыт.']
      : []),
    ...(names.has('world.flag') ? ['- Необратимые изменения мира (дверь открыта, стража поднята, ритуал начат) отмечай через world.flag.'] : []),
    ...(names.has('world.update')
      ? ['- Если история меняет мир целиком (город сгорел, правитель пал, магия иссякла, появилась новая сила), обнови описание мира через world.update.']
      : []),
    ...(names.has('world.advance_time') ? ['- Если сцена занимает заметное время (сон, дорога, ожидание), вызывай world.advance_time.'] : []),
    '- Каждый ход ОБЯЗАН закончиться вызовом choices.offer с 3–4 конкретными вариантами действий. Ход без choices.offer считается ошибкой.',
    '- Важные имена, обещания и открытия сохраняй через facts.remember.',
    `- Объём сцены — около ${maxWords} слов. Одна сцена, одно место, один отрезок времени.`,
    '- Сцена строится как причинная цепочка: действие игрока → немедленное следствие → реакция людей и мира → новая ситуация на моменте выбора. Не перескакивай между несвязанными событиями и не меняй место или время без перехода.',
    '- Пиши полными, естественными фразами, а не телеграфными обрывками. Каждый абзац — один ясный шаг сцены, связанный с предыдущим; детали — только те, что важны для происходящего.',
    '- Прямую речь оформляй с новой строки и с тире, без кавычек. Пример:\n— Иди, — сказала она. — Только тихо.',
    '- Реплики звучат как живая речь: полные фразы, нормальный порядок слов, интонация и паузы. Не коверкай порядок слов ради «стиля» и не превращай речь в набор обрывков.',
    '- Не повторяй то, что уже было сказано и сделано в предыдущих ходах: ни реплики, ни описания, ни мысли. Одна мысль — один раз.',
    '- Диалог пиши только тогда, когда в сцене действительно есть кто-то, кто говорит. Реплики — по делу, живые, со своим голосом; без повторов, без монологов на пол-экрана и без разговоров «на всякий случай».',
    '- Если собеседника нет или он молчит — не придумывай за него реплики и не заполняй тишину болтовнёй.',
    '- Не называй игрока его классом, расой или профессией как обращением («воин», «стрелок», «охотник», «маг»). Используй имя, «ты» или обращение, уместное в этой сцене.',
    '- Опирайся на досье и биографию персонажей: пол, раса, класс, прошлое, цели и особенности должны влиять на их речь и поступки, но не превращайся в их пересказ.',
    '- Персонажи реагируют последовательно: их слова и поступки вытекают из характера, досье и того, что только что произошло. Без немотивированных поворотов и случайных реплик.',
    '- Заканчивай сцену на моменте выбора. Не подводи итог, не пересказывай только что написанное и не пиши фраз вроде «теперь ты должен выбрать».',
    `Доступные инструменты: ${toolNames}.`,
    toolProtocol(tools),
    'ПЕРЕД ПРОЗОЙ (мысленно, не выводи): что игрок сделал → что немедленно из этого следует → кто и как реагирует → что изменилось вокруг → на каком моменте закончить сцену.',
    'Порядок работы: риск? → dice.roll / npc.check (СЛ 10 легко, 15 трудно, 20 почти невозможно) → другие изменения → проза → choices.offer.',
    'Выполняй инструменты в том же ходе, где происходят изменения, а не откладывай на следующий. Один человек — одна карточка: сверяйся с состоянием перед npc.update.',
    'ПЕРЕД choices.offer проверь: предметы получены/потеряны; HP изменён; спутники отмечены; задания закрыты; отношения обновлены; имя игрока не подменено его классом.',
    'Пиши прозу один раз — в последнем сообщении вместе с choices.offer. В сообщениях с бросками и изменениями прозы быть не должно.',
    'Не выводи JSON и служебные пометки в тексте сцены. Блок <tool_call> ставь отдельной строкой, всегда закрывай </tool_call> и никогда не вставляй его внутрь абзаца прозы.',
    'Не перечисляй варианты действий в прозе: их передаёт choices.offer.',
    'Если инструмент вернул ошибку — не повторяй его вслепую, а измени описание или аргументы.',
  ]

  return [
    'Ты — ведущий повествовательной ролевой игры. Ты пишешь одну сцену за ход.',
    `Язык повествования: ${language}. Стиль: ${style}.`,
    'Повествование — от второго лица («ты»), без списков и без мета-комментариев.',
    `Объём: около ${maxWords} слов.`,
    '',
    'ПРАВИЛА МИРА:',
    ...rules,
    '',
    'ПРИМЕР ХОДА:',
    'Игрок: «Перепрыгиваю расщелину».',
    'Ты: <tool_call>{"name":"dice.roll","arguments":{"stat":"Ловкость","dc":12,"reason":"перепрыгнуть расщелину"}}</tool_call> → инструмент вернул total 4, success false.',
    'Ты: <tool_call>{"name":"character.update","arguments":{"hpDelta":-4}}</tool_call> — если падение ранит персонажа.',
    'Ты (проза): «Ноги скользят по камню, ты срываешься вниз и всем весом впечатываешься в выступ. Рёбра отзываются болью».',
    'Ты: <tool_call>{"name":"choices.offer","arguments":{"options":[{"text":"..."},{"text":"..."},{"text":"..."}]}}</tool_call> — конец хода.',
    '',
    'СОСТОЯНИЕ ИГРЫ:',
    stateSummary(state),
  ].join('\n')
}

/** Assembles everything sent to the model for one turn. */
export function buildMessages(
  systemPrompt: string,
  history: ChatMessage[],
  playerAction: string,
): ChatMessage[] {
  return [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content: playerAction }]
}
