#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock provider for development and CI.
 *
 *   npm run mock:llm            # http://127.0.0.1:4317/v1
 *   PORT=5000 npm run mock:llm
 *
 * Implements the two endpoints the app uses:
 *   GET  /v1/models
 *   POST /v1/chat/completions   (streaming and non-streaming, tool calls included)
 *
 * It answers with deterministic text and can emit a `dice.roll` tool call,
 * which makes it useful for verifying the turn engine without real models.
 */

import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 4317)
const HOST = process.env.HOST ?? '127.0.0.1'

const MODELS = [
  { id: 'mock-storyteller', object: 'model' },
  { id: 'mock-narrator', object: 'model' },
]

const toolsCalls = (name, args) => [
  {
    index: 0,
    id: `call_${Date.now()}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  },
]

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

function hasTool(body, name) {
  return Array.isArray(body.tools) && body.tools.some((tool) => tool?.function?.name === name)
}

function buildAnswer(body) {
  const prompt = lastUserMessage(body.messages)
  const wantsRoll = /брось|бросок|проверк|roll|check/i.test(prompt)

  if (hasTool(body, 'dice.roll') && wantsRoll) {
    return {
      toolCalls: toolsCalls('dice.roll', { stat: 'Ловкость', dc: 12, reason: prompt.slice(0, 80) }),
      text: '',
      finish: 'tool_calls',
    }
  }

  const text =
    `Туман над переправой не двигается. ${prompt ? `Ты говоришь: «${prompt}». ` : ''}` +
    'Паромщик медленно поднимает голову, но глаза его остаются закрытыми. ' +
    '«Ещё одна», — произносит он. — «Всем на тот берег. Только обратно паром не ходит». ' +
    'Вдалеке, за водой, что-то тяжёлое ворочается во сне.'

  return { toolCalls: null, text, finish: 'stop' }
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

  if (answer.toolCalls) {
    send(chunk({ tool_calls: answer.toolCalls.map((call) => ({ ...call, index: 0 })) }))
    send(chunk({}, 'tool_calls'))
    response.write('data: [DONE]\n\n')
    response.end()
    return
  }

  const words = answer.text.split(' ')
  let index = 0
  const timer = setInterval(() => {
    if (index >= words.length) {
      clearInterval(timer)
      send(chunk({}, answer.finish))
      response.write('data: [DONE]\n\n')
      response.end()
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
            message: {
              role: 'assistant',
              content: null,
              tool_calls: toolsCalls('ping', { value: 1 }),
            },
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
