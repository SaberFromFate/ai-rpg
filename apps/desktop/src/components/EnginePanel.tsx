import { useEffect, useMemo, useState } from 'react'
import { confirm } from '@tauri-apps/plugin-dialog'
import { Button, Panel, type Translate } from '@airpg/ui'
import {
  engineDelete,
  engineInfo,
  engineInstall,
  engineStart,
  engineStatus,
  engineStop,
  formatGb,
  hardwareInfo,
  modelCatalog,
  modelDelete,
  modelDownload,
  modelList,
  onDownloadProgress,
  type DownloadProgress,
  type EngineInfo,
  type HardwareInfo,
  type LocalModel,
  type ModelSuggestion,
} from '../lib/localEngine'
import {
  DEFAULT_PROVIDER,
  loadProviders,
  newProviderId,
  saveProviders,
  upsertProvider,
} from '../lib/providers'

interface EnginePanelProps {
  t: Translate
}

type Busy = string | null
type EngineKey = 'llama' | 'ik'

interface Baseline {
  hardware: HardwareInfo
  engines: Record<EngineKey, EngineInfo | null>
  catalog: ModelSuggestion[]
  models: LocalModel[]
  running: Record<string, string> | null
}

/**
 * The engine tab is unmounted whenever the user visits another settings tab.
 * Without this cache every visit re-probed the hardware, re-scanned the runtime
 * folder and re-read the model folder, which made tab switching feel stuck.
 */
let baselineCache: Baseline | null = null
let baselineRequest: Promise<Baseline> | null = null

async function readBaseline(): Promise<Baseline> {
  const [hardware, llama, ik, catalog, models, running] = await Promise.all([
    hardwareInfo(),
    engineInfo('llama'),
    engineInfo('ik'),
    modelCatalog(),
    modelList(),
    engineStatus(),
  ])
  return { hardware, engines: { llama, ik }, catalog, models, running }
}

function loadBaseline(): Promise<Baseline> {
  if (baselineCache) return Promise.resolve(baselineCache)
  if (!baselineRequest) {
    baselineRequest = readBaseline()
      .then((value) => {
        baselineCache = value
        baselineRequest = null
        return value
      })
      .catch((error: unknown) => {
        baselineRequest = null
        throw error
      })
  }
  return baselineRequest
}

function syncCache(patch: Partial<Baseline>): void {
  if (baselineCache) baselineCache = { ...baselineCache, ...patch }
}

function percent(progress: DownloadProgress): number {
  if (!progress.total) return 0
  return Math.min(100, Math.round((progress.received / progress.total) * 100))
}

async function ask(message: string, title: string): Promise<boolean> {
  try {
    return await confirm(message, { title, kind: 'warning' })
  } catch {
    return window.confirm(message)
  }
}

export function EnginePanel({ t }: EnginePanelProps) {
  const cached = baselineCache
  const [hardware, setHardware] = useState<HardwareInfo | null>(cached?.hardware ?? null)
  const [engines, setEngines] = useState<Record<EngineKey, EngineInfo | null>>(
    cached?.engines ?? { llama: null, ik: null },
  )
  const [catalog, setCatalog] = useState<ModelSuggestion[]>(cached?.catalog ?? [])
  const [models, setModels] = useState<LocalModel[]>(cached?.models ?? [])
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({})
  const [busy, setBusy] = useState<Busy>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [port, setPort] = useState(8080)
  const [contextSize, setContextSize] = useState(8192)
  const [running, setRunning] = useState<Record<string, string> | null>(cached?.running ?? null)
  const [selectedModel, setSelectedModel] = useState<string | null>(
    cached?.models[0]?.path ?? null,
  )
  const [selectedEngine, setSelectedEngine] = useState<EngineKey>(() =>
    cached?.engines.llama?.installed ? 'llama' : 'ik',
  )
  const [catalogLoaded, setCatalogLoaded] = useState(Boolean(cached))

  useEffect(() => {
    let cancelled = false
    void loadBaseline()
      .then((value) => {
        if (cancelled) return
        setHardware(value.hardware)
        setEngines(value.engines)
        setCatalog(value.catalog)
        setModels(value.models)
        setRunning(value.running)
        setCatalogLoaded(true)
        setSelectedModel((current) => current ?? value.models[0]?.path ?? null)
        setSelectedEngine((current) =>
          value.engines.llama?.installed
            ? 'llama'
            : value.engines.ik?.installed
              ? 'ik'
              : current,
        )
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })

    let stop: (() => void) | null = null
    void onDownloadProgress((progress) => {
      setDownloads((current) => ({ ...current, [progress.name]: progress }))
    }).then((unsubscribe) => {
      stop = unsubscribe
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [])

  const gpuLayers = useMemo(() => (hardware && hardware.totalVramGb > 0 ? 99 : 0), [hardware])

  const mergeEngines = (engine: EngineKey, info: EngineInfo) => {
    const next = { ...engines, [engine]: info }
    setEngines(next)
    syncCache({ engines: next })
  }

  const install = async (engine: EngineKey) => {
    setBusy(`install-${engine}`)
    setError(null)
    setStatus(null)
    try {
      const info = await engineInstall(engine)
      mergeEngines(engine, info)
      setSelectedEngine(engine)
      setStatus(t('engine.installed'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  const removeEngine = async (engine: EngineKey) => {
    if (!(await ask(t('engine.removeConfirm', { name: engineLabel(engine) }), t('common.delete')))) return
    setBusy(`delete-${engine}`)
    setError(null)
    setStatus(null)
    try {
      await engineDelete(engine)
      mergeEngines(engine, { engine, installed: false, path: null, running: false, port: null })
      if (running?.engine === engine) {
        setRunning(null)
        syncCache({ running: null })
      }
      setStatus(t('engine.removed', { name: engineLabel(engine) }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  const refreshModels = async () => {
    setBusy('catalog')
    setError(null)
    try {
      const [list, local] = await Promise.all([modelCatalog(), modelList()])
      setCatalog(list)
      setModels(local)
      setCatalogLoaded(true)
      syncCache({ catalog: list, models: local })
      setSelectedModel((current) => current ?? local[0]?.path ?? null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  const downloadModel = async (model: ModelSuggestion) => {
    setBusy(`model-${model.id}`)
    setError(null)
    setStatus(null)
    try {
      const local = await modelDownload(model.url, `${model.id}.gguf`)
      const list = await modelList()
      setModels(list)
      setSelectedModel(local.path)
      syncCache({ models: list })
      setStatus(t('engine.modelReady', { name: local.file }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
      setDownloads((current) => {
        const next = { ...current }
        delete next[`${model.id}.gguf`]
        return next
      })
    }
  }

  const removeModel = async (model: LocalModel, label?: string) => {
    if (!(await ask(t('engine.deleteModelConfirm', { name: label ?? model.file }), t('common.delete')))) {
      return
    }
    setError(null)
    try {
      await modelDelete(model.file)
      const list = await modelList()
      setModels(list)
      if (selectedModel === model.path) setSelectedModel(list[0]?.path ?? null)
      syncCache({ models: list })
      setStatus(t('engine.modelRemoved', { name: model.file }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const downloadedFor = (model: ModelSuggestion): LocalModel | undefined =>
    models.find((item) => item.file.toLowerCase() === `${model.id}.gguf`.toLowerCase())

  const start = async () => {
    if (!selectedModel) {
      setError(t('engine.needModel'))
      return
    }
    setBusy('start')
    setError(null)
    try {
      const url = await engineStart({
        engine: activeEngine,
        modelPath: selectedModel,
        port,
        context: contextSize,
        gpuLayers,
      })
      const nextRunning = await engineStatus()
      setRunning(nextRunning)
      syncCache({ running: nextRunning })
      setStatus(t('engine.started', { url }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  const stop = async () => {
    setBusy('stop')
    try {
      await engineStop()
      setRunning(null)
      syncCache({ running: null })
      setStatus(t('engine.stopped'))
    } finally {
      setBusy(null)
    }
  }

  /** Registers the running local server as a ready-to-play provider. */
  const attachProvider = () => {
    const model = models.find((item) => item.path === selectedModel)
    if (!model) return
    const url = `http://127.0.0.1:${running?.port ?? port}/v1`
    const provider = {
      ...DEFAULT_PROVIDER,
      id: newProviderId(),
      label: `${t('engine.localProvider')} · ${model.file.replace(/\.gguf$/i, '')}`,
      baseUrl: url,
      model: model.file.replace(/\.gguf$/i, ''),
      supportsTools: null,
    }
    saveProviders(upsertProvider(loadProviders(), provider))
    setStatus(t('engine.providerAdded', { url }))
  }

  function engineLabel(engine: EngineKey): string {
    return engine === 'llama' ? 'llama.cpp' : 'ik_llama.cpp'
  }

  const installedEngines = (['llama', 'ik'] as const).filter((engine) => engines[engine]?.installed)
  const activeEngine = installedEngines.includes(selectedEngine)
    ? selectedEngine
    : (installedEngines[0] ?? 'llama')

  return (
    <>
      <Panel title={t('engine.hardware')}>
        {hardware ? (
          <div className="engine-hardware">
            <div className="engine-hardware__row">
              <span>{t('engine.cpu')}</span>
              <strong>
                {hardware.cpu} · {hardware.cores} {t('engine.cores')}
              </strong>
            </div>
            <div className="engine-hardware__row">
              <span>{t('engine.ram')}</span>
              <strong>{formatGb(hardware.ramGb)}</strong>
            </div>
            <div className="engine-hardware__row">
              <span>{t('engine.gpu')}</span>
              <strong>
                {hardware.gpus.length > 0
                  ? hardware.gpus
                      .map((gpu) =>
                        gpu.vramGb > 0 ? `${gpu.name} · ${formatGb(gpu.vramGb)}` : gpu.name,
                      )
                      .join(', ')
                  : t('engine.gpuNone')}
              </strong>
            </div>
            <p className="hint">{t('engine.gpuHint')}</p>
          </div>
        ) : (
          <p className="hint">{t('engine.loading')}</p>
        )}
      </Panel>

      <Panel title={t('engine.runtime')}>
        <div className="engine-list">
          {(['llama', 'ik'] as const).map((engine) => {
            const info = engines[engine]
            const label = engineLabel(engine)
            return (
              <div key={engine} className="engine-item">
                <div className="engine-item__main">
                  <strong>{label}</strong>
                  <span>
                    {info?.installed ? t('engine.ready') : t('engine.notInstalled')}
                    {running?.engine === engine ? ` · ${t('engine.serverRunning')}` : ''}
                  </span>
                  {engine === 'ik' ? (
                    <small className="hint">{t('engine.ikHint')}</small>
                  ) : null}
                </div>
                <div className="engine-item__actions">
                  <Button
                    variant={info?.installed ? 'ghost' : 'primary'}
                    onClick={() => void install(engine)}
                    disabled={busy !== null}
                  >
                    {busy === `install-${engine}`
                      ? t('engine.installing')
                      : info?.installed
                        ? t('engine.reinstall')
                        : t('engine.install')}
                  </Button>
                  {info?.installed ? (
                    <Button
                      variant="danger"
                      onClick={() => void removeEngine(engine)}
                      disabled={busy !== null}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </Panel>

      <Panel
        title={t('engine.catalog')}
        aside={
          <Button variant="ghost" onClick={() => void refreshModels()} disabled={busy !== null}>
            {busy === 'catalog' ? t('engine.refreshing') : t('engine.refreshCatalog')}
          </Button>
        }
      >
        <p className="hint hint--top">{t('engine.catalogHint')}</p>
        {!catalogLoaded ? (
          <p className="hint">{t('engine.loading')}</p>
        ) : (
          <ul className="model-list">
            {catalog.map((model) => {
              const progress = downloads[`${model.id}.gguf`]
              const installing = busy === `model-${model.id}`
              const local = downloadedFor(model)
              return (
                <li key={model.id} className={`model-item ${model.recommended ? 'is-recommended' : ''}`}>
                  <div className="model-item__main">
                    <strong>
                      {model.name}
                      {model.recommended ? (
                        <span className="model-item__badge">{t('engine.recommended')}</span>
                      ) : null}
                      {model.moe ? (
                        <span className="model-item__badge model-item__badge--moe">
                          {t('engine.moe')}
                          {model.active ? ` · ${model.active}` : ''}
                        </span>
                      ) : null}
                      {local ? (
                        <span className="model-item__badge model-item__badge--local">
                          {t('engine.downloaded')}
                        </span>
                      ) : null}
                    </strong>
                    <span className="model-item__meta">
                      {model.params} · {model.quant} · {formatGb(model.sizeGb)}
                    </span>
                    <small className="hint">{model.note}</small>
                    {progress && installing ? (
                      <div className="model-progress">
                        <span style={{ width: `${percent(progress)}%` }} />
                        <em>{percent(progress)}%</em>
                      </div>
                    ) : null}
                  </div>
                  {local ? (
                    <Button
                      variant="danger"
                      onClick={() => void removeModel(local, model.name)}
                      disabled={busy !== null}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : (
                    <Button
                      onClick={() => void downloadModel(model)}
                      disabled={busy !== null || !model.fits}
                    >
                      {installing ? t('engine.downloading') : t('engine.download')}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      <Panel title={t('engine.launch')}>
        {models.length === 0 ? (
          <p className="hint">{t('engine.noModels')}</p>
        ) : (
          <>
            <div className="field">
              <label className="field__label" htmlFor="engine-model">
                {t('engine.modelFile')}
              </label>
              <div className="field__row">
                <select
                  id="engine-model"
                  className="input"
                  value={selectedModel ?? ''}
                  onChange={(event) => setSelectedModel(event.target.value)}
                >
                  {models.map((model) => (
                    <option key={model.path} value={model.path}>
                      {model.file} · {formatGb(model.sizeGb)}
                    </option>
                  ))}
                </select>
                <Button
                  variant="ghost"
                  onClick={() => {
                    const model = models.find((item) => item.path === selectedModel)
                    if (model) void removeModel(model)
                  }}
                >
                  {t('common.delete')}
                </Button>
              </div>
            </div>

            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="engine-port">
                  {t('engine.port')}
                </label>
                <input
                  id="engine-port"
                  className="input"
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  onChange={(event) => setPort(Number(event.target.value))}
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="engine-context">
                  {t('engine.context')}
                </label>
                <input
                  id="engine-context"
                  className="input"
                  type="number"
                  min={2048}
                  max={131072}
                  step={1024}
                  value={contextSize}
                  onChange={(event) => setContextSize(Number(event.target.value))}
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="engine-runtime">
                  {t('engine.selectRuntime')}
                </label>
                <select
                  id="engine-runtime"
                  className="input"
                  value={activeEngine}
                  onChange={(event) => setSelectedEngine(event.target.value as EngineKey)}
                >
                  {installedEngines.map((engine) => (
                    <option key={engine} value={engine}>
                      {engineLabel(engine)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="form__actions">
              {running ? (
                <>
                  <Button variant="ghost" onClick={() => void stop()} disabled={busy !== null}>
                    {t('engine.stop')}
                  </Button>
                  <Button variant="primary" onClick={attachProvider}>
                    {t('engine.addProvider')}
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => void start()}
                  disabled={busy !== null || installedEngines.length === 0}
                >
                  {busy === 'start' ? t('engine.starting') : t('engine.run')}
                </Button>
              )}
              <span className="form__spacer" />
              <span className="value">
                {running
                  ? `${t('engine.running')}: :${running.port}`
                  : t('engine.notRunning')}
              </span>
            </div>
          </>
        )}
        {status ? <p className="status status--ok">{status}</p> : null}
        {error ? <p className="status status--error">{error}</p> : null}
      </Panel>
    </>
  )
}
