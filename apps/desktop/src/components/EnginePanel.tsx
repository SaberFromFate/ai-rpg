import { useEffect, useMemo, useState } from 'react'
import { Button, Panel, type Translate } from '@airpg/ui'
import {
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

function percent(progress: DownloadProgress): number {
  if (!progress.total) return 0
  return Math.min(100, Math.round((progress.received / progress.total) * 100))
}

export function EnginePanel({ t }: EnginePanelProps) {
  const [hardware, setHardware] = useState<HardwareInfo | null>(null)
  const [engines, setEngines] = useState<Record<'llama' | 'ik', EngineInfo | null>>({
    llama: null,
    ik: null,
  })
  const [catalog, setCatalog] = useState<ModelSuggestion[]>([])
  const [models, setModels] = useState<LocalModel[]>([])
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({})
  const [busy, setBusy] = useState<Busy>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [port, setPort] = useState(8080)
  const [contextSize, setContextSize] = useState(8192)
  const [running, setRunning] = useState<Record<string, string> | null>(null)
  const [selectedModel, setSelectedModel] = useState<string | null>(null)

  const refresh = async () => {
    const [info, llama, ik, list, local] = await Promise.all([
      hardwareInfo(),
      engineInfo('llama'),
      engineInfo('ik'),
      modelCatalog(),
      modelList(),
    ])
    setHardware(info)
    setEngines({ llama, ik })
    setCatalog(list)
    setModels(local)
    setRunning(await engineStatus())
    if (!selectedModel && local.length > 0) setSelectedModel(local[0].path)
  }

  useEffect(() => {
    void refresh().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    )
    let stop: (() => void) | null = null
    void onDownloadProgress((progress) => {
      setDownloads((current) => ({ ...current, [progress.name]: progress }))
    }).then((unsubscribe) => {
      stop = unsubscribe
    })
    return () => stop?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const gpuLayers = useMemo(() => (hardware && hardware.totalVramGb > 0 ? 99 : 0), [hardware])

  const install = async (engine: 'llama' | 'ik') => {
    setBusy(`install-${engine}`)
    setError(null)
    setStatus(null)
    try {
      const info = await engineInstall(engine)
      setEngines((current) => ({ ...current, [engine]: info }))
      setStatus(t('engine.installed'))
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
      setStatus(t('engine.modelReady', { name: local.file }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  const removeModel = async (model: LocalModel) => {
    await modelDelete(model.file)
    const list = await modelList()
    setModels(list)
    if (selectedModel === model.path) setSelectedModel(list[0]?.path ?? null)
  }

  const start = async () => {
    const engine = engines.llama?.installed ? 'llama' : 'ik'
    if (!selectedModel) {
      setError(t('engine.needModel'))
      return
    }
    setBusy('start')
    setError(null)
    try {
      const url = await engineStart({
        engine,
        modelPath: selectedModel,
        port,
        context: contextSize,
        gpuLayers,
      })
      setRunning(await engineStatus())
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

  const engineLabel = (engine: 'llama' | 'ik') =>
    engine === 'llama' ? 'llama.cpp' : 'ik_llama.cpp'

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
            return (
              <div key={engine} className="engine-item">
                <div className="engine-item__main">
                  <strong>{engineLabel(engine)}</strong>
                  <span>
                    {info?.installed ? t('engine.ready') : t('engine.notInstalled')}
                  </span>
                  {engine === 'ik' ? (
                    <small className="hint">{t('engine.ikHint')}</small>
                  ) : null}
                </div>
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
              </div>
            )
          })}
        </div>
      </Panel>

      <Panel title={t('engine.catalog')}>
        <p className="hint hint--top">{t('engine.catalogHint')}</p>
        <ul className="model-list">
          {catalog.map((model) => {
            const progress = downloads[`${model.id}.gguf`]
            const installing = busy === `model-${model.id}`
            return (
              <li key={model.id} className={`model-item ${model.recommended ? 'is-recommended' : ''}`}>
                <div className="model-item__main">
                  <strong>
                    {model.name}
                    {model.recommended ? (
                      <span className="model-item__badge">{t('engine.recommended')}</span>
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
                <Button
                  onClick={() => void downloadModel(model)}
                  disabled={busy !== null || !model.fits}
                >
                  {installing ? t('engine.downloading') : t('engine.download')}
                </Button>
              </li>
            )
          })}
        </ul>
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
                  disabled={busy !== null || (!engines.llama?.installed && !engines.ik?.installed)}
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
