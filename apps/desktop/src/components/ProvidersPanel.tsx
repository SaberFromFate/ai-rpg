import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Panel, type Translate } from '@airpg/ui'
import {
  DEFAULT_PROVIDER,
  loadProviders,
  newProviderId,
  saveProviders,
  upsertProvider,
  type ProviderSettings,
} from '../lib/providers'
import {
  chat,
  deleteSecret,
  listModels,
  loadSecret,
  onChatDelta,
  probeTools,
  saveSecret,
  type ChatMessage,
  type ToolCall,
} from '../lib/tauri'

interface ProvidersPanelProps {
  t: Translate
}

type Tone = 'ok' | 'error' | 'info'

interface Status {
  tone: Tone
  text: string
}

/** Tool exposed to the model in the test conversation, so the transport can be verified. */
const TEST_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'dice.roll',
      description: 'Roll a skill check. Use this instead of inventing dice results.',
      parameters: {
        type: 'object',
        properties: {
          stat: { type: 'string', description: 'Attribute name' },
          dc: { type: 'integer', description: 'Difficulty class' },
          reason: { type: 'string', description: 'Why the check happens' },
        },
        required: ['stat', 'dc'],
      },
    },
  },
]

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

export function ProvidersPanel({ t }: ProvidersPanelProps) {
  const [providers, setProviders] = useState<ProviderSettings[]>(() => loadProviders())
  const [draft, setDraft] = useState<ProviderSettings | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<Status | null>(null)

  const [activeId, setActiveId] = useState<string>(() => providers[0]?.id ?? '')
  const [testPrompt, setTestPrompt] = useState('')
  const [testOutput, setTestOutput] = useState('')
  const [testCalls, setTestCalls] = useState<ToolCall[]>([])
  const [testBusy, setTestBusy] = useState(false)
  const unsubscribe = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      unsubscribe.current?.()
    }
  }, [])

  const activeProvider = useMemo(
    () => providers.find((provider) => provider.id === activeId) ?? providers[0] ?? null,
    [providers, activeId],
  )

  const persist = (next: ProviderSettings[]) => {
    setProviders(next)
    saveProviders(next)
  }

  const openNew = () => {
    setDraft({ ...DEFAULT_PROVIDER, id: newProviderId() })
    setKeyInput('')
    setHasKey(false)
    setModels([])
    setStatus(null)
  }

  const openEdit = async (provider: ProviderSettings) => {
    setDraft({ ...provider })
    setKeyInput('')
    setModels([])
    setStatus(null)
    const existing = await loadSecret(provider.id)
    setHasKey(Boolean(existing))
  }

  const closeEditor = () => {
    setDraft(null)
    setKeyInput('')
    setHasKey(false)
    setModels([])
    setStatus(null)
  }

  const patchDraft = (patch: Partial<ProviderSettings>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
  }

  const resolveKey = async (provider: ProviderSettings): Promise<string | null> => {
    const typed = keyInput.trim()
    if (typed) return typed
    if (!hasKey) return null
    return loadSecret(provider.id)
  }

  const configFor = (provider: ProviderSettings, apiKey: string | null) => ({
    baseUrl: provider.baseUrl,
    apiKey,
    model: provider.model,
    temperature: provider.temperature,
    maxTokens: provider.maxTokens,
    disableThinking: provider.disableThinking,
  })

  const handleSave = async () => {
    if (!draft) return
    if (!draft.baseUrl.trim() || !draft.model.trim()) {
      setStatus({ tone: 'error', text: t('providers.needFields') })
      return
    }

    setBusy('save')
    try {
      if (keyInput.trim()) {
        await saveSecret(draft.id, keyInput.trim())
        setHasKey(true)
        setKeyInput('')
      }
      const nextProvider: ProviderSettings = {
        ...draft,
        label: draft.label.trim() || draft.model.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
      }
      persist(upsertProvider(providers, nextProvider))
      setActiveId(nextProvider.id)
      setDraft(nextProvider)
      setStatus({ tone: 'ok', text: t('providers.saved') })
    } catch (error) {
      setStatus({ tone: 'error', text: errorText(error) })
    } finally {
      setBusy(null)
    }
  }

  const handleDeleteKey = async () => {
    if (!draft) return
    await deleteSecret(draft.id)
    setHasKey(false)
    setKeyInput('')
    setStatus({ tone: 'info', text: t('providers.deleted') })
  }

  const handleRemove = async (provider: ProviderSettings) => {
    await deleteSecret(provider.id)
    persist(providers.filter((item) => item.id !== provider.id))
    if (draft?.id === provider.id) closeEditor()
    if (activeId === provider.id) setActiveId('')
    setStatus({ tone: 'info', text: t('providers.removed') })
  }

  const handleLoadModels = async () => {
    if (!draft) return
    if (!draft.baseUrl.trim()) {
      setStatus({ tone: 'error', text: t('providers.needFields') })
      return
    }
    setBusy('models')
    setStatus(null)
    try {
      const key = await resolveKey(draft)
      const list = await listModels(draft.baseUrl.trim(), key)
      setModels(list)
      setStatus({ tone: 'ok', text: t('providers.modelsLoaded', { count: list.length }) })
      if (!draft.model.trim() && list.length > 0) patchDraft({ model: list[0] })
    } catch (error) {
      setModels([])
      setStatus({ tone: 'error', text: errorText(error) })
    } finally {
      setBusy(null)
    }
  }

  const handleProbe = async () => {
    if (!draft) return
    if (!draft.baseUrl.trim() || !draft.model.trim()) {
      setStatus({ tone: 'error', text: t('providers.needFields') })
      return
    }
    setBusy('probe')
    setStatus(null)
    try {
      const key = await resolveKey(draft)
      const supported = await probeTools(configFor(draft, key))
      patchDraft({ supportsTools: supported })
      if (providers.some((provider) => provider.id === draft.id)) {
        persist(upsertProvider(providers, { ...draft, supportsTools: supported }))
      }
      setStatus({
        tone: supported ? 'ok' : 'info',
        text: supported ? t('providers.tools.yes') : t('providers.tools.no'),
      })
    } catch (error) {
      setStatus({ tone: 'error', text: errorText(error) })
    } finally {
      setBusy(null)
    }
  }

  const handleSendTest = async () => {
    if (!activeProvider) {
      setStatus({ tone: 'error', text: t('providers.noProvider') })
      return
    }
    if (!testPrompt.trim()) return

    unsubscribe.current?.()
    setTestBusy(true)
    setTestOutput('')
    setTestCalls([])

    const requestId = `test-${Date.now()}`
    unsubscribe.current = await onChatDelta((id, text) => {
      if (id !== requestId) return
      setTestOutput((current) => current + text)
    })

    try {
      const key = await loadSecret(activeProvider.id)
      const messages: ChatMessage[] = [
        { role: 'system', content: 'You are the narrator of a dark fantasy story. Answer in two short sentences.' },
        { role: 'user', content: testPrompt.trim() },
      ]
      const outcome = await chat(
        requestId,
        configFor(activeProvider, key),
        messages,
        activeProvider.supportsTools !== false ? TEST_TOOLS : [],
      )
      setTestOutput(outcome.text)
      setTestCalls(outcome.toolCalls)
    } catch (error) {
      setTestOutput(errorText(error))
    } finally {
      unsubscribe.current?.()
      unsubscribe.current = null
      setTestBusy(false)
    }
  }

  const toolsLabel = (provider: ProviderSettings): string =>
    provider.supportsTools === true
      ? t('providers.tools.yes')
      : provider.supportsTools === false
        ? t('providers.tools.no')
        : t('providers.tools.unknown')

  return (
    <>
      <Panel
        title={t('providers.list')}
        aside={
          <Button variant="primary" icon="plus" onClick={openNew}>
            {t('providers.add')}
          </Button>
        }
      >
        {providers.length === 0 ? (
          <p className="hint">{t('providers.empty')}</p>
        ) : (
          <ul className="providers">
            {providers.map((provider) => (
              <li key={provider.id} className="provider">
                <div className="provider__main">
                  <span className="provider__label">{provider.label || provider.model}</span>
                  <span className="provider__meta">
                    {provider.baseUrl} · {provider.model}
                  </span>
                </div>
                <span
                  className={`provider__badge ${
                    provider.supportsTools === true
                      ? 'is-ok'
                      : provider.supportsTools === false
                        ? 'is-off'
                        : ''
                  }`}
                >
                  {toolsLabel(provider)}
                </span>
                <Button variant="ghost" onClick={() => void openEdit(provider)}>
                  {t('providers.edit')}
                </Button>
                <Button variant="ghost" onClick={() => void handleRemove(provider)}>
                  {t('providers.remove')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {draft ? (
        <Panel
          title={
            providers.some((provider) => provider.id === draft.id)
              ? draft.label || draft.model || t('providers.new')
              : t('providers.new')
          }
          aside={<span className="value">{draft.model || '—'}</span>}
        >
          <div className="form">
            <div className="field">
              <label className="field__label" htmlFor="provider-label">
                {t('providers.field.label')}
              </label>
              <input
                id="provider-label"
                className="input"
                value={draft.label}
                onChange={(event) => patchDraft({ label: event.target.value })}
                placeholder="Ollama на NAS"
              />
            </div>

            <div className="field">
              <label className="field__label" htmlFor="provider-url">
                {t('providers.field.baseUrl')}
              </label>
              <input
                id="provider-url"
                className="input"
                value={draft.baseUrl}
                onChange={(event) => patchDraft({ baseUrl: event.target.value })}
                placeholder="http://192.168.1.10:11434"
                spellCheck={false}
              />
              <p className="field__hint">{t('providers.field.baseUrlHint')}</p>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="provider-key">
                {t('providers.field.apiKey')}
              </label>
              <div className="field__row">
                <input
                  id="provider-key"
                  className="input"
                  type="password"
                  value={keyInput}
                  onChange={(event) => setKeyInput(event.target.value)}
                  placeholder={
                    hasKey ? t('providers.field.apiKeyPlaceholder') : t('providers.aboutKey')
                  }
                  spellCheck={false}
                  autoComplete="off"
                />
                {hasKey ? (
                  <Button variant="ghost" onClick={() => void handleDeleteKey()}>
                    {t('providers.deleteKey')}
                  </Button>
                ) : null}
              </div>
              <p className="field__hint">{t('providers.field.apiKeyHint')}</p>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="provider-model">
                {t('providers.field.model')}
              </label>
              <div className="field__row">
                <input
                  id="provider-model"
                  className="input"
                  value={draft.model}
                  onChange={(event) => patchDraft({ model: event.target.value })}
                  list="provider-models"
                  placeholder="qwen3:14b"
                  spellCheck={false}
                />
                <datalist id="provider-models">
                  {models.map((model) => (
                    <option key={model} value={model} />
                  ))}
                </datalist>
                <Button onClick={() => void handleLoadModels()} disabled={busy !== null}>
                  {t('providers.loadModels')}
                </Button>
              </div>
              <p className="field__hint">{t('providers.field.modelHint')}</p>
            </div>

            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="provider-temp">
                  {t('providers.field.temperature')}
                </label>
                <input
                  id="provider-temp"
                  className="range"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={draft.temperature}
                  onChange={(event) => patchDraft({ temperature: Number(event.target.value) })}
                />
                <span className="value">{draft.temperature.toFixed(2)}</span>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="provider-tokens">
                  {t('providers.field.maxTokens')}
                </label>
                <input
                  id="provider-tokens"
                  className="input"
                  type="number"
                  min={128}
                  max={32768}
                  step={128}
                  value={draft.maxTokens}
                  onChange={(event) => patchDraft({ maxTokens: Number(event.target.value) })}
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="provider-context">
                  {t('providers.field.contextWindow')}
                </label>
                <input
                  id="provider-context"
                  className="input"
                  type="number"
                  min={1024}
                  max={2000000}
                  step={1024}
                  value={draft.contextWindow}
                  onChange={(event) => patchDraft({ contextWindow: Number(event.target.value) })}
                />
                <p className="field__hint">{t('providers.field.contextWindowHint')}</p>
              </div>
            </div>

            <div className="form__actions">
              <Button onClick={() => void handleProbe()} disabled={busy !== null}>
                {t('providers.checkTools')}
              </Button>
              <span className="form__spacer" />
              <Button variant="ghost" onClick={closeEditor}>
                {t('providers.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void handleSave()} disabled={busy !== null}>
                {t('providers.save')}
              </Button>
            </div>

            {status ? <p className={`status status--${status.tone}`}>{status.text}</p> : null}
          </div>
        </Panel>
      ) : null}

      <Panel
        title={t('providers.test.title')}
        aside={
          providers.length > 1 ? (
            <select
              className="select"
              value={activeProvider?.id ?? ''}
              onChange={(event) => setActiveId(event.target.value)}
            >
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label || provider.model}
                </option>
              ))}
            </select>
          ) : activeProvider ? (
            <span className="value">{activeProvider.label || activeProvider.model}</span>
          ) : null
        }
      >
        <p className="hint hint--top">{t('providers.test.hint')}</p>

        <textarea
          className="input input--area"
          rows={2}
          value={testPrompt}
          placeholder={t('providers.test.placeholder')}
          onChange={(event) => setTestPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void handleSendTest()
            }
          }}
        />

        <div className="form__actions">
          <Button
            variant="primary"
            icon="send"
            onClick={() => void handleSendTest()}
            disabled={testBusy || !testPrompt.trim() || !activeProvider}
          >
            {t('providers.test.send')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setTestOutput('')
              setTestCalls([])
            }}
          >
            {t('providers.test.clear')}
          </Button>
        </div>

        <div className="console">
          {testOutput ? (
            <p className="console__text">{testOutput}</p>
          ) : (
            <p className="console__placeholder">
              {testBusy ? t('providers.test.waiting') : t('providers.test.empty')}
            </p>
          )}
          {testCalls.length > 0 ? (
            <div className="console__calls">
              <div className="console__callsTitle">{t('providers.test.toolCalls')}</div>
              {testCalls.map((call) => (
                <code key={call.id || call.name} className="console__call">
                  {call.name}({call.arguments})
                </code>
              ))}
            </div>
          ) : null}
        </div>
      </Panel>
    </>
  )
}
