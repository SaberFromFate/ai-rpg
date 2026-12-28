import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createInitialState,
  runDirectorTurn,
  XP_AWARD,
  type ChatClient,
  type ChatRequest,
  type ChatResponse,
  type DirectorStep,
  type GameState,
  type ToolCall,
} from '../src/index'

type Role = 'director' | 'forced' | 'story' | 'dialogue' | 'reconcile' | 'other'

interface Recorded {
  role: Role
  request: ChatRequest
}

function toolNames(request: ChatRequest): string[] {
  const tools = (request.tools ?? []) as Array<{ function?: { name?: string } }>
  return tools.map((tool) => tool?.function?.name ?? '')
}

function roleOf(request: ChatRequest): Role {
  const names = toolNames(request)
  const system = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n')
  if (names.includes('story.write') || names.includes('dialogue.write')) return 'director'
  if (names.includes('choices.offer')) return 'forced'
  if (names.length > 0) return 'reconcile'
  if (system.includes('Ты — прозаик')) return 'story'
  if (system.includes('Ты — мастер диалогов')) return 'dialogue'
  return 'other'
}

function call(name: string, args: unknown, id = `c_${name}`): ToolCall {
  return { id, name, arguments: JSON.stringify(args) }
}

/** A model answer that consists of one tool call. */
function calls(name: string, args: unknown): ChatResponse {
  return { text: '', toolCalls: [call(name, args, `c_0_${name}`)], finishReason: 'tool_calls' }
}

const DEFAULT_CHOICES = calls('choices.offer', {
  options: [{ text: 'Шаг 1' }, { text: 'Шаг 2' }, { text: 'Шаг 3' }],
})

type ScriptedText = string | Partial<ChatResponse>

interface Script {
  director?: ChatResponse[]
  forced?: ChatResponse[]
  story?: ScriptedText[]
  dialogue?: ScriptedText[]
}

/** Fake model: the same "model" answers every role, routed by the request it gets. */
function fakeClient(script: Script) {
  const queue = {
    director: [...(script.director ?? [])],
    forced: [...(script.forced ?? [])],
    story: [...(script.story ?? [])],
    dialogue: [...(script.dialogue ?? [])],
  }
  const recorded: Recorded[] = []
  const client: ChatClient = {
    async chat(request) {
      const role = roleOf(request)
      recorded.push({ role, request: { ...request } })
      if (role === 'director' || role === 'forced') {
        const next = role === 'forced' ? queue.forced.shift() ?? DEFAULT_CHOICES : queue.director.shift()
        if (!next) throw new Error(`unexpected ${role} call #${recorded.length}`)
        return next
      }
      if (role === 'story' || role === 'dialogue') {
        const next = queue[role].shift()
        if (next === undefined) return { text: '', toolCalls: [], finishReason: 'stop' }
        if (typeof next === 'string') return { text: next, toolCalls: [], finishReason: 'stop' }
        return { text: next.text ?? '', toolCalls: next.toolCalls ?? [], finishReason: next.finishReason ?? 'stop' }
      }
      return { text: '', toolCalls: [], finishReason: 'stop' }
    },
  }
  return { client, recorded }
}

function lastUser(request: ChatRequest): string {
  const users = request.messages.filter((message) => message.role === 'user')
  return users[users.length - 1]?.content ?? ''
}

function byRole(recorded: Recorded[], role: Role): Recorded[] {
  return recorded.filter((entry) => entry.role === role)
}

function baseState(): GameState {
  const state = createInitialState({
    location: 'Переправа через Тарн',
    character: {
      name: 'Эйра',
      level: 1,
      xp: 0,
      statPoints: 0,
      hp: 12,
      maxHp: 12,
      stats: { Сила: 10, Ловкость: 14, Воля: 12, Интеллект: 10, Мудрость: 10, Харизма: 10 },
    },
  })
  state.npcs.push({
    name: 'Кайра',
    role: 'Спутница',
    attitude: 2,
    relationship: 'Жена',
    party: true,
    alive: true,
    profile: {
      gender: 'женщина',
      personality: 'прямая и наблюдательная',
      background: 'выросла у переправы',
    },
    notes: 'Не любит туман',
    updatedTurn: 0,
  })
  return state
}

const HISTORY = [
  { role: 'user' as const, content: 'Прошлый ход: осматриваю берег' },
  { role: 'assistant' as const, content: 'Прошлая сцена: туман над водой не двигается.' },
]

const CANON = 'КАНОН: переправа через Тарн, паром ходит только на тот берег.'

test('dialogue → prose → choices: the director decides the order and writers see the chronicle', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('dialogue.write', {
        participants: ['Кайра'],
        purpose: 'ответить, видела ли она следы',
        tone: 'настороженно',
      }),
      calls('story.write', { brief: 'Кайра отводит взгляд и замолкает' }),
      calls('choices.offer', {
        options: [{ text: 'Спросить прямо' }, { text: 'Промолчать' }, { text: 'Осмотреть ручей' }],
      }),
    ],
    dialogue: ['— Видела, — Кайра понижает голос. — Утром, у ручья.'],
    story: ['Кайра отводит взгляд и молчит. Пальцы её теребят рукав.'],
  })

  const steps: DirectorStep[] = []
  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: HISTORY,
    playerAction: 'Спрашиваю Кайру, видела ли она, кто оставил следы',
    context: CANON,
    temperature: 1,
    reconcile: false,
    onStep: (step) => steps.push(step),
  })

  // The sequence is exactly what the director chose: no writer step was prescribed.
  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'dialogue', 'director', 'story', 'director'],
  )
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['dialogue.write', true],
      ['story.write', true],
      ['choices.offer', true],
    ],
  )
  assert.equal(result.narration, '— Видела, — Кайра понижает голос. — Утром, у ручья.\n\nКайра отводит взгляд и молчит. Пальцы её теребят рукав.')
  assert.deepEqual(
    result.choices.map((choice) => choice.text),
    ['Спросить прямо', 'Промолчать', 'Осмотреть ручей'],
  )
  assert.equal(result.rounds, 3)
  assert.equal(result.endedBy, 'choices')

  const directors = byRole(recorded, 'director')
  const dialogues = byRole(recorded, 'dialogue')
  const stories = byRole(recorded, 'story')

  // Director calls: strict single-tool mode, short answer, low temperature, no streaming.
  for (const entry of directors) {
    assert.equal(entry.request.toolChoice, 'required')
    assert.equal(entry.request.stream, false)
    assert.equal(entry.request.maxTokens, 900)
    assert.equal(entry.request.temperature, 0.45)
    assert.ok(entry.request.messages.some((message) => message.content === HISTORY[1].content))
    assert.ok(entry.request.messages.some((message) => message.content.includes(CANON)))
  }

  // The chronicle grows between steps: the second decision sees the dialogue, the third sees both pieces.
  const secondDirector = lastUser(directors[1].request)
  assert.match(secondDirector, /\[диалог\]/)
  assert.ok(secondDirector.includes('— Видела, — Кайра понижает голос.'))
  assert.doesNotMatch(secondDirector, /\[проза\]/)
  assert.ok(secondDirector.includes('проза ×0, диалог ×1'))
  const thirdDirector = lastUser(directors[2].request)
  assert.ok(thirdDirector.includes('проза ×1, диалог ×1'))
  assert.match(thirdDirector, /\[диалог\]/)
  assert.match(thirdDirector, /\[проза\]/)
  assert.ok(thirdDirector.includes('Пальцы её теребят рукав.'))

  // Dialogue writer: full card, the action, no tools, the provider temperature; the lines are not written yet.
  const dialogueTask = lastUser(dialogues[0].request)
  assert.ok(dialogueTask.includes('прямая и наблюдательная'))
  assert.ok(dialogueTask.includes('Жена'))
  assert.ok(dialogueTask.includes('Не любит туман'))
  assert.ok(dialogueTask.includes('Спрашиваю Кайру'))
  assert.ok(!dialogueTask.includes('— Видела, — Кайра понижает голос.'))
  assert.deepEqual(dialogues[0].request.tools, [])
  assert.equal(dialogues[0].request.stream, true)
  assert.equal(dialogues[0].request.temperature, 1)
  assert.equal(dialogues[0].request.maxTokens, 2048)
  assert.ok(dialogues[0].request.messages.some((message) => message.content === HISTORY[1].content))

  // Story writer: gets the dialogue as the previous piece of the chronicle, never as a question.
  const storyTask = lastUser(stories[0].request)
  assert.ok(storyTask.includes('— Видела, — Кайра понижает голос.'))
  assert.ok(storyTask.includes('Кайра отводит взгляд и замолкает'))
  assert.deepEqual(stories[0].request.tools, [])
  assert.equal(stories[0].request.maxTokens, 2048)

  const decisions = steps.filter((step) => step.kind === 'director').map((step) => step.command)
  assert.deepEqual(decisions, ['dialogue.write', 'story.write', 'choices.offer'])
})

test('a different decision order gives a different turn: roll → prose → prose → choices', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('dice.roll', { stat: 'Ловкость', dc: 18, reason: 'перепрыгнуть расщелину' }),
      calls('story.write', { brief: 'Прыжок срывается, герой падает на выступ' }),
      calls('story.write', { brief: 'Кайра подбегает к краю и протягивает руку' }),
      calls('choices.offer', {
        options: [{ text: 'Ухватиться за руку' }, { text: 'Встать самому' }, { text: 'Осмотреть выступ' }],
      }),
    ],
    story: ['Ноги скользят по камню, и ты падаешь на выступ. Рёбра пронзает болью.', 'Кайра подбегает к краю и протягивает руку.'],
  })

  const state = baseState()
  const result = await runDirectorTurn({
    client,
    state,
    history: [],
    playerAction: 'Перепрыгиваю расщелину',
    rng: () => 0,
    reconcile: false,
  })

  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'director', 'story', 'director', 'story', 'director'],
  )
  assert.deepEqual(
    result.invocations.map((invocation) => invocation.name),
    ['dice.roll', 'story.write', 'story.write', 'choices.offer'],
  )
  const dice = result.invocations[0].result as Record<string, unknown>
  assert.equal(dice.success, false)
  assert.equal(dice.total, 3)

  // The second decision already sees the failed roll in the chronicle.
  const secondDirector = lastUser(byRole(recorded, 'director')[1].request)
  assert.match(secondDirector, /\[бросок\]/)
  assert.ok(secondDirector.includes('ПРОВАЛ'))
  assert.ok(secondDirector.includes('dice.roll'))

  assert.equal(result.narration, 'Ноги скользят по камню, и ты падаешь на выступ. Рёбра пронзает болью.\n\nКайра подбегает к краю и протягивает руку.')
  assert.equal(result.rounds, 4)
  assert.equal(result.endedBy, 'choices')

  // Turn XP plus the failed check XP: progression still runs through the same code.
  assert.ok(result.state.character.xp > state.character.xp)
  assert.equal(state.turn, 0, 'the input state is never mutated')
  assert.equal(result.state.turn, 1)
})

test('state tools run between director steps and the next step sees the updated snapshot', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('character.update', { hpDelta: -5 }),
      calls('story.write', { brief: 'Боль в боку после падения' }),
      calls('choices.offer', { options: [{ text: 'Встать' }, { text: 'Позвать Кайру' }, { text: 'Отдохнуть' }] }),
    ],
    story: ['Бок отзывается тупой болью.'],
  })

  const state = baseState()
  const result = await runDirectorTurn({
    client,
    state,
    history: [],
    playerAction: 'Перепрыгиваю расщелину',
    reconcile: false,
  })

  assert.equal(result.state.character.hp, 7)
  assert.equal(state.character.hp, 12)
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['character.update', true],
      ['story.write', true],
      ['choices.offer', true],
    ],
  )
  const secondDirector = lastUser(byRole(recorded, 'director')[1].request)
  assert.ok(secondDirector.includes('Здоровье: 7/12'), 'the director sees the new HP')
  assert.match(secondDirector, /\[изменение\] character\.update/)
  assert.equal(result.narration, 'Бок отзывается тупой болью.')
})

test('free text from the director never reaches the prose; a text-only answer is retried once', async () => {
  const { client, recorded } = fakeClient({
    director: [
      { text: 'Он выхватывает меч и бросается вперёд, рассекая туман.', toolCalls: [], finishReason: 'stop' },
      calls('story.write', { brief: 'Туман не двигается' }),
      calls('choices.offer', { options: [{ text: 'Шагнуть вперёд' }, { text: 'Остаться' }, { text: 'Окликнуть' }] }),
    ],
    story: ['Туман стоит стеной, и звук шагов тонет в нём.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Иду вдоль берега',
    reconcile: false,
  })

  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'director', 'story', 'director'],
  )
  assert.equal(result.narration, 'Туман стоит стеной, и звук шагов тонет в нём.')
  assert.ok(!result.narration.includes('выхватывает меч'))

  // The retry shows the model its own rejected text and the single-step reminder.
  const retryMessages = recorded[1].request.messages
  assert.ok(retryMessages.some((message) => message.role === 'assistant' && message.content.includes('выхватывает меч')))
  assert.ok(retryMessages.some((message) => message.role === 'user' && message.content.includes('Вызови ровно один инструмент')))
  assert.equal(result.endedBy, 'choices')
})

test('endless writing hits the step and piece limits, and the code forces choices', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'кусок 1' }),
      calls('story.write', { brief: 'кусок 2' }),
      calls('story.write', { brief: 'кусок 3' }),
      calls('story.write', { brief: 'кусок 4' }),
    ],
    story: ['Первый кусок.', 'Второй кусок.', 'Третий кусок.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    maxSteps: 3,
    maxWrites: 2,
    reconcile: false,
  })

  assert.equal(byRole(recorded, 'director').length, 3)
  assert.equal(byRole(recorded, 'story').length, 2, 'the third commission never reaches the writer')
  assert.equal(byRole(recorded, 'forced').length, 1)

  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['story.write', true],
      ['story.write', true],
      ['story.write', false],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[2].error ?? '', /Лимит текстовых кусков/)
  assert.equal(result.narration, 'Первый кусок.\n\nВторой кусок.')
  assert.equal(result.rounds, 4)
  assert.equal(result.endedBy, 'choices')
  assert.equal(result.choices.length, 3)
})

test('a repeated call in the same turn is rejected instead of executed again (no dice XP farming)', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('dice.roll', { stat: 'Ловкость', dc: 12 }),
      // Same call with keys in another order: still the same step.
      calls('dice.roll', { dc: 12, stat: 'Ловкость' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
  })

  const state = baseState()
  const result = await runDirectorTurn({
    client,
    state,
    history: [],
    playerAction: 'Прыгаю',
    rng: () => 0,
    reconcile: false,
  })

  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['dice.roll', true],
      ['dice.roll', false],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[1].error ?? '', /уже был в этом ходе/)
  assert.equal(
    result.state.character.xp,
    state.character.xp + XP_AWARD.turn + XP_AWARD.checkFailed,
    'the check is rolled and rewarded once',
  )
  assert.equal(byRole(recorded, 'director').length, 3)
})

test('an identical writer commission is not carried out twice', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'один и тот же кусок' }),
      calls('story.write', { brief: 'один и тот же кусок' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Единственный кусок.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    reconcile: false,
  })

  assert.equal(byRole(recorded, 'story').length, 1)
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['story.write', true],
      ['story.write', false],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[1].error ?? '', /уже был в этом ходе/)
  assert.equal(result.narration, 'Единственный кусок.')
})

test('three failed steps in a row stop the director and the code forces choices', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('dialogue.write', { participants: [], purpose: 'ответить' }),
      calls('dialogue.write', { participants: [], purpose: 'ответить' }),
      calls('dialogue.write', { participants: [], purpose: 'ответить' }),
      calls('dialogue.write', { participants: [], purpose: 'ответить' }),
      calls('dialogue.write', { participants: [], purpose: 'ответить' }),
    ],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Молчу',
    reconcile: false,
  })

  assert.equal(byRole(recorded, 'director').length, 3)
  assert.equal(byRole(recorded, 'dialogue').length, 0)
  assert.equal(byRole(recorded, 'forced').length, 1)
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['dialogue.write', false],
      ['dialogue.write', false],
      ['dialogue.write', false],
      ['choices.offer', true],
    ],
  )
  assert.equal(result.narration, '')
  assert.equal(result.endedBy, 'choices')
  assert.equal(result.choices.length, 3)
})

test('a run of text commissions without any other step is capped, and the code forces choices', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'кусок 1' }),
      calls('story.write', { brief: 'кусок 2' }),
      calls('story.write', { brief: 'кусок 3' }),
      calls('story.write', { brief: 'кусок 4' }),
    ],
    story: ['Первый кусок.', 'Второй кусок.', 'Третий кусок.', 'Четвёртый кусок.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    reconcile: false,
  })

  // The director gets a chance to move on after the third piece; a fourth prose order in a row is refused.
  assert.equal(byRole(recorded, 'director').length, 4)
  assert.equal(byRole(recorded, 'story').length, 3)
  assert.equal(byRole(recorded, 'forced').length, 1)
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['story.write', true],
      ['story.write', true],
      ['story.write', true],
      ['story.write', false],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[3].error ?? '', /Подряд написано уже 3/)
  assert.equal(result.narration, 'Первый кусок.\n\nВторой кусок.\n\nТретий кусок.')
  assert.equal(result.endedBy, 'choices')
})

test('an event between prose pieces starts a new run of writing', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'до броска' }),
      calls('story.write', { brief: 'вторая часть до броска' }),
      calls('dice.roll', { stat: 'Ловкость', dc: 12 }),
      calls('story.write', { brief: 'после броска' }),
      calls('story.write', { brief: 'вторая часть после броска' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Раз.', 'Два.', 'Три.', 'Четыре.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Прыгаю',
    rng: () => 0.99,
    reconcile: false,
  })

  assert.equal(byRole(recorded, 'story').length, 4)
  assert.equal(result.narration, 'Раз.\n\nДва.\n\nТри.\n\nЧетыре.')
  assert.equal(result.endedBy, 'choices')
  assert.deepEqual(
    result.invocations.map((invocation) => invocation.name),
    ['story.write', 'story.write', 'dice.roll', 'story.write', 'story.write', 'choices.offer'],
  )
})

test('an empty writer is reported to the director and the turn goes on', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'первая попытка' }),
      calls('story.write', { brief: 'вторая попытка' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    // Two empty answers = the failed first writer (initial try + retry), then the second writer succeeds.
    story: ['', '', 'Второй заход удался.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    reconcile: false,
  })

  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'story', 'story', 'director', 'story', 'director'],
  )
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['story.write', false],
      ['story.write', true],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[0].error ?? '', /Прозаик ничего не написал/)
  const secondDirector = lastUser(byRole(recorded, 'director')[1].request)
  assert.match(secondDirector, /\[ошибка\] story\.write/)
  assert.ok(secondDirector.includes('Прозаик ничего не написал'))
  assert.equal(result.narration, 'Второй заход удался.')
})

test('invalid writer arguments are rejected before any writer call', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('dialogue.write', { participants: ['Кайра'] }),
      calls('story.write', { brief: '   ' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Молча смотрю на воду',
    reconcile: false,
  })

  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'director', 'director'],
  )
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['dialogue.write', false],
      ['story.write', false],
      ['choices.offer', true],
    ],
  )
  assert.match(result.invocations[0].error ?? '', /purpose/)
  const directors = byRole(recorded, 'director')
  const second = lastUser(directors[1].request)
  assert.match(second, /\[ошибка\] dialogue\.write/)
  assert.ok(second.includes('Не указано, что должны сделать реплики'))
  assert.ok(lastUser(directors[2].request).includes('Не указан brief'))
  assert.equal(result.narration, '')
})

test('writer output is sanitised: dash dialogue, no tool tags, no choice echoes', async () => {
  const { client } = fakeClient({
    director: [
      calls('dialogue.write', { participants: ['Кайра'], purpose: 'ответить' }),
      calls('story.write', { brief: 'туман' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    dialogue: ['«Видела, — сказала Кайра. — Утром, у ручья». <tool_call>{"name":"choices.offer","arguments":{}}</tool_call>'],
    story: ['Туман стоит стеной.\nchoices.offer({"options":[]})\nТишина.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Спрашиваю Кайру',
    reconcile: false,
  })

  assert.equal(result.narration, '— Видела, — сказала Кайра. — Утром, у ручья.\n\nТуман стоит стеной.\n\nТишина.')
  assert.ok(!result.narration.includes('<tool_call>'))
  assert.ok(!result.narration.includes('choices.offer'))
})

test('when the director only writes text, the turn ends without prose and still asks for choices', async () => {
  const { client, recorded } = fakeClient({
    director: [
      { text: 'Сначала нужно описать туман.', toolCalls: [], finishReason: 'stop' },
      { text: 'Я же сказал: туман.', toolCalls: [], finishReason: 'stop' },
    ],
    forced: [{ text: 'Не буду вызывать инструмент.', toolCalls: [], finishReason: 'stop' }],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    maxSteps: 1,
    reconcile: false,
  })

  assert.deepEqual(
    recorded.map((entry) => entry.role),
    ['director', 'director', 'forced'],
  )
  assert.equal(result.narration, '')
  assert.equal(result.choices.length, 0)
  assert.equal(result.endedBy, 'no-tools')
  assert.equal(result.rounds, 2)
})

test('a provider that rejects a forced tool_choice is retried on auto', async () => {
  const recorded: Recorded[] = []
  let directorCalls = 0
  const client: ChatClient = {
    async chat(request) {
      const role = roleOf(request)
      recorded.push({ role, request: { ...request } })
      if (role === 'director') {
        directorCalls += 1
        if (directorCalls === 1) throw new Error('HTTP 400: tool_choice required is not supported')
        return calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] })
      }
      return { text: '', toolCalls: [], finishReason: 'stop' }
    },
  }

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осматриваюсь',
    reconcile: false,
  })

  assert.ok(recorded.length >= 2)
  assert.equal(recorded[0].request.toolChoice, 'required')
  assert.equal(recorded[1].request.toolChoice, undefined)
  assert.equal(result.endedBy, 'choices')
  assert.equal(result.choices.length, 3)
})

test('a piece cut by the token limit is rolled back, retried with a doubled budget and accepted whole', async () => {
  const resets: Array<string | undefined> = []
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'пробуждение у столба' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: [
      { text: 'Сознание возвращается. Затылок гудит тупой боль', finishReason: 'length' },
      'Сознание возвращается вместе с холодом. Затылок гудит тупой болью, когда ты поднимаешь голову.',
    ],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осмотреться',
    onStreamReset: (keep) => resets.push(keep),
    // The provider budget arrives from the settings: the writer gets it as is.
    maxTokens: 2048,
    reconcile: false,
  })

  const stories = byRole(recorded, 'story')
  assert.equal(stories.length, 2, 'one retry after a cut answer')
  assert.equal(stories[0].request.maxTokens, 2048)
  assert.equal(stories[1].request.maxTokens, 4096, 'the retry gets double the budget')
  assert.ok(lastUser(stories[1].request).includes('оборвался на середине'))
  assert.deepEqual(resets, [''], 'the cut draft is removed from the screen before the retry')

  const invocation = result.invocations[0]
  assert.equal(invocation.ok, true)
  assert.deepEqual(invocation.result, {
    accepted: true,
    words: 13,
    finishReason: 'stop',
    attempts: 2,
  })
  assert.equal(
    result.narration,
    'Сознание возвращается вместе с холодом. Затылок гудит тупой болью, когда ты поднимаешь голову.',
  )
})

test('a piece that ends mid-sentence with finishReason stop is treated as cut and retried', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'стена перед героем' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Стена вырастает перед тобой', 'Стена вырастает перед тобой вплотную.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Иду вперёд',
    reconcile: false,
  })

  const stories = byRole(recorded, 'story')
  assert.equal(stories.length, 2, 'the unfinished ending is not accepted as prose')
  assert.equal(stories[1].request.maxTokens, 4096)
  assert.equal(result.narration, 'Стена вырастает перед тобой вплотную.')
  assert.equal(result.invocations[0].ok, true)
})

test('a piece cut twice is discarded as a step error; nothing half-written reaches the prose', async () => {
  const resets: Array<string | undefined> = []
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'пробуждение у столба' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: [
      { text: 'Сознание возвращается. Затылок гудит тупой боль', finishReason: 'length' },
      { text: 'Затылок гудит тупой болью, когда ты', finishReason: 'length' },
    ],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осмотреться',
    onStreamReset: (keep) => resets.push(keep),
    maxTokens: 2048,
    reconcile: false,
  })

  const stories = byRole(recorded, 'story')
  assert.equal(stories.length, 2, 'only one retry, no third writer call')
  assert.equal(stories[1].request.maxTokens, 4096)

  const invocation = result.invocations[0]
  assert.equal(invocation.name, 'story.write')
  assert.equal(invocation.ok, false)
  assert.match(invocation.error ?? '', /оборвался по лимиту длины/)
  assert.deepEqual(invocation.result, { finishReason: 'length', attempts: 2, truncated: true })
  assert.deepEqual(resets, ['', ''], 'both the retry draft and the failed draft are rolled back')
  assert.equal(result.narration, '')

  // The director sees the failure and the reason in the chronicle.
  const next = lastUser(byRole(recorded, 'director')[1].request)
  assert.match(next, /\[ошибка\] story\.write/)
  assert.ok(next.includes('оборвался по лимиту длины'))
})

test('a failed retry keeps the pieces already accepted this turn on screen', async () => {
  const resets: Array<string | undefined> = []
  const { client } = fakeClient({
    director: [
      calls('story.write', { brief: 'первый кусок' }),
      calls('dialogue.write', { participants: ['Кайра'], purpose: 'ответить' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Первый кусок уже принят.'],
    dialogue: [
      { text: '— Слушай, я', finishReason: 'length' },
      { text: '— Слушай, я хотела сказ', finishReason: 'length' },
    ],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Спрашиваю Кайру',
    onStreamReset: (keep) => resets.push(keep),
    reconcile: false,
  })

  assert.deepEqual(resets, ['Первый кусок уже принят.', 'Первый кусок уже принят.'])
  assert.deepEqual(
    result.invocations.map((invocation) => [invocation.name, invocation.ok]),
    [
      ['story.write', true],
      ['dialogue.write', false],
      ['choices.offer', true],
    ],
  )
  assert.equal(result.narration, 'Первый кусок уже принят.')
})

test('Latin words in a Russian piece trigger one corrective retry, then the clean piece is accepted', async () => {
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'осмотр лагеря' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Револьвер лежит поверх кучи, на вид untouched.', 'Револьвер лежит поверх кучи, на вид целый и не тронутый.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осмотреться',
    reconcile: false,
  })

  const stories = byRole(recorded, 'story')
  assert.equal(stories.length, 2)
  const corrective = lastUser(stories[1].request)
  assert.ok(corrective.includes('untouched'))
  assert.ok(corrective.includes('только по-русски'))
  assert.equal(stories[0].request.maxTokens, stories[1].request.maxTokens, 'a language retry adds no budget')
  assert.equal(result.narration, 'Револьвер лежит поверх кучи, на вид целый и не тронутый.')
  assert.deepEqual(result.invocations[0].result, {
    accepted: true,
    words: 10,
    finishReason: 'stop',
    attempts: 2,
  })
})

test('a piece that still contains Latin words after the retry is discarded', async () => {
  const { client } = fakeClient({
    director: [
      calls('story.write', { brief: 'осмотр лагеря' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['На вид untouched.', 'Всё ещё untouched.'],
  })

  const result = await runDirectorTurn({
    client,
    state: baseState(),
    history: [],
    playerAction: 'Осмотреться',
    reconcile: false,
  })

  assert.equal(result.narration, '')
  assert.equal(result.invocations[0].ok, false)
  assert.match(result.invocations[0].error ?? '', /английские слова \(untouched\)/)
})

test('Latin names from the state cards are allowed in a Russian piece', async () => {
  const state = baseState()
  state.npcs[0].name = 'Kaira'
  state.character.name = 'Eira'
  const { client, recorded } = fakeClient({
    director: [
      calls('story.write', { brief: 'Кайра смотрит на реку' }),
      calls('choices.offer', { options: [{ text: 'А' }, { text: 'Б' }, { text: 'В' }] }),
    ],
    story: ['Kaira отводит взгляд от реки и молчит.'],
  })

  const result = await runDirectorTurn({
    client,
    state,
    history: [],
    playerAction: 'Смотрю на реку',
    reconcile: false,
  })

  assert.equal(byRole(recorded, 'story').length, 1, 'no retry for a name from the cards')
  assert.equal(result.narration, 'Kaira отводит взгляд от реки и молчит.')
})