#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock provider for development and CI.
 *
 *   npm run mock:llm            # http://127.0.0.1:4317/v1
 *   PORT=5000 npm run mock:llm
 *
 * Implements the endpoints the app uses:
 *   GET  /v1/models
 *   POST /v1/chat/completions   (streaming and non-streaming, tool calls included)
 *
 * Modes:
 *   - plain chat     — streams a snippet of narration;
 *   - game mode      — when `choices.offer` is among the tools, plays a game
 *                      master: dice.roll first, then narration + inventory.add
 *                      + choices.offer after the tool result comes back;
 *   - capability probe — answers a `ping` tool call when asked.
 */

import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 4317)
const HOST = process.env.HOST ?? '127.0.0.1'

const MODELS = [
  { id: 'mock-storyteller', object: 'model' },
  { id: 'mock-narrator', object: 'model' },
]

let callSequence = 0
function toolCall(name, args) {
  callSequence += 1
  return {
    id: `call_${Date.now()}_${callSequence}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {})
      } catch (error) {
        reject(error)
      }
    })
    request.on('error', reject)
  })
}

function json(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
  })
  response.end(body)
}

function lastUserMessage(messages = []) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return String(messages[i].content ?? '')
  }
  return ''
}

function lastToolMessage(messages = []) {
  const last = messages[messages.length - 1]
  return last?.role === 'tool' ? last : null
}

function hasTool(body, name) {
  return Array.isArray(body.tools) && body.tools.some((tool) => tool?.function?.name === name)
}

function gameNarration(prompt, toolResult) {
  let roll = ''
  if (toolResult?.content) {
    try {
      const parsed = JSON.parse(toolResult.content)
      if (typeof parsed.total === 'number') {
        roll = `Кубик стукнул о камень: ${parsed.d20} + ${parsed.modifier} = ${parsed.total} против ${parsed.dc} — ${
          parsed.success ? 'удача' : 'провал'
        }. `
      }
    } catch {
      roll = ''
    }
  }

  return (
    `${roll}Туман над переправой не двигается. Паромщик медленно поднимает голову, ` +
    'но глаза его остаются закрытыми. «Ещё одна», — произносит он. — «Всем на тот берег. ' +
    'Только обратно паром не ходит». Под бортом лодки, в чёрной воде, что-то светлеет — ' +
    'моток верёвки, брошенный кем-то, кто уже не вернулся.' +
    (prompt ? ` Ты пришёл сюда, чтобы: ${prompt}.` : '')
  )
}

const GAME_CHOICES = {
  options: [
    { text: 'Окликнуть паромщика и спросить о дымке над городом' },
    { text: 'Вытащить верёвку из воды' },
    { text: 'Пойти берегом, держась кромки деревьев' },
  ],
}

function buildAnswer(body) {
  const prompt = lastUserMessage(body.messages)
  const toolMessage = lastToolMessage(body.messages)
  const gameMode = hasTool(body, 'choices.offer')

  if (gameMode) {
    if (toolMessage) {
      const calls = []
      const ropeAlready = body.messages.some(
        (message) => message?.role === 'tool' && message?.name === 'inventory.add',
      )
      if (hasTool(body, 'inventory.add') && !ropeAlready) {
        calls.push(toolCall('inventory.add', { name: 'Верёвка', quantity: 1, tags: ['находка'] }))
      }
      calls.push(toolCall('choices.offer', GAME_CHOICES))
      return { text: gameNarration(prompt, toolMessage), toolCalls: calls, finish: 'tool_calls' }
    }

    return {
      text: '',
      toolCalls: [toolCall('dice.roll', { stat: 'Ловкость', dc: 12, reason: prompt.slice(0, 80) })],
      finish: 'tool_calls',
    }
  }

  if (hasTool(body, 'ping')) {
    return { text: '', toolCalls: [toolCall('ping', { value: 1 })], finish: 'tool_calls' }
  }

  if (hasTool(body, 'dice.roll') && /брось|бросок|проверк|roll|check/i.test(prompt)) {
    return {
      text: '',
      toolCalls: [toolCall('dice.roll', { stat: 'Ловкость', dc: 12, reason: prompt.slice(0, 80) })],
      finish: 'tool_calls',
    }
  }

  const text =
    `Туман над переправой не двигается. ${prompt ? `Ты говоришь: «${prompt}». ` : ''}` +
    'Паромщик медленно поднимает голову, но глаза его остаются закрытыми. ' +
    '«Ещё одна», — произносит он. — «Всем на тот берег. Только обратно паром не ходит». ' +
    'Вдалеке, за водой, что-то тяжёлое ворочается во сне.'

  return { text, toolCalls: null, finish: 'stop' }
}

function streamAnswer(response, body) {
  const answer = buildAnswer(body)
  const created = Math.floor(Date.now() / 1000)

  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
  })

  const send = (payload) => {
    response.write(`data: ${JSON.stringify(payload)}\n\n`)
  }

  const chunk = (delta, finishReason = null) => ({
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created,
    model: body.model ?? 'mock-storyteller',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })

  send(chunk({ role: 'assistant', content: '' }))

  const words = answer.text ? answer.text.split(' ') : []
  let index = 0

  const finish = () => {
    if (answer.toolCalls) {
      send(
        chunk({
          tool_calls: answer.toolCalls.map((call, position) => ({ ...call, index: position })),
        }),
      )
      send(chunk({}, answer.finish))
    } else {
      send(chunk({}, answer.finish))
    }
    response.write('data: [DONE]\n\n')
    response.end()
  }

  if (words.length === 0) {
    finish()
    return
  }

  const timer = setInterval(() => {
    if (index >= words.length) {
      clearInterval(timer)
      finish()
      return
    }
    const piece = (index === 0 ? '' : ' ') + words[index]
    index += 1
    send(chunk({ content: piece }))
  }, 18)

  response.on('close', () => clearInterval(timer))
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${HOST}:${PORT}`)

  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    })
    response.end()
    return
  }

  if (request.method === 'GET' && url.pathname.endsWith('/models')) {
    json(response, 200, { object: 'list', data: MODELS })
    return
  }

  if (request.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
    let body
    try {
      body = await readJson(request)
    } catch {
      json(response, 400, { error: { message: 'Body is not valid JSON' } })
      return
    }

    if (hasTool(body, 'ping')) {
      json(response, 200, {
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        model: body.model ?? 'mock-storyteller',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: [toolCall('ping', { value: 1 })] },
            finish_reason: 'tool_calls',
          },
        ],
      })
      return
    }

    if (body.stream === true) {
      streamAnswer(response, body)
      return
    }

    const answer = buildAnswer(body)
    json(response, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      model: body.model ?? 'mock-storyteller',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: answer.text || null,
            ...(answer.toolCalls ? { tool_calls: answer.toolCalls } : {}),
          },
          finish_reason: answer.finish,
        },
      ],
      usage: { prompt_tokens: 42, completion_tokens: 64, total_tokens: 106 },
    })
    return
  }

  json(response, 404, { error: { message: `Unknown route ${request.method} ${url.pathname}` } })
})

server.listen(PORT, HOST, () => {
  process.stdout.write(`mock provider: http://${HOST}:${PORT}/v1\n`)
})
