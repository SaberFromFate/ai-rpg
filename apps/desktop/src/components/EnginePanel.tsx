import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { confirm } from '@tauri-apps/plugin-dialog'
import { Button, Panel, type Translate } from '@airpg/ui'
import {
  engineDelete,
  engineInfo,
  engineStart,
  engineStatus,
  engineStop,
  engineUpdateInfo,
  formatGb,
  hardwareInfo,
  loadLaunchOptions,
  modelCatalog,
  modelDelete,
  modelList,
  saveLaunchOptions,
  type EngineInfo,
  type EngineLaunchOptions,
  type EngineUpdateInfo,
  type HardwareInfo,
  type LocalModel,
  type ModelSuggestion,
} from '../lib/localEngine'
import {
  cancelDownload,
  clearDownload,
  downloadSnapshot,
  downloadsFinishedAt,
  engineInstallJob,
  formatBytes,
  formatEta,
  formatSpeed,
  percentOf,
  pruneFinished,
  startEngineInstall,
  startModelDownload,
  subscribeDownloads,
  type DownloadEntry,
} from '../lib/downloads'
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
type EngineKey = 'llama'

interface Baseline {
  at: number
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
let catalogCache: ModelSuggestion[] | null = null
let catalogRequest: Promise<ModelSuggestion[]> | null = null

async function readBaseline(): Promise<Baseline> {
  const [hardware, llama, models, running] = await Promise.all([
    hardwareInfo(),
    engineInfo(),
    modelList(),
    engineStatus(),
  ])
  return {
    at: Date.now(),
    hardware,
    engines: { llama },
    catalog: catalogCache ?? [],
    models,
    running,
  }
}

/** The Hugging Face search is slow; never keep the hardware panel waiting on it. */
function loadCatalog(force = false): Promise<ModelSuggestion[]> {
  if (!force && catalogCache) return Promise.resolve(catalogCache)
  if (!catalogRequest) {
    catalogRequest = modelCatalog()
      .then((list) => {
        catalogCache = list
        if (baselineCache) baselineCache = { ...baselineCache, catalog: list }
        catalogRequest = null
        return list
      })
      .catch((error: unknown) => {
        catalogRequest = null
        throw error
      })
  }
  return catalogRequest
}

function loadBaseline(): Promise<Baseline> {
  // A transfer may finish while this tab is unmounted; its cached model list or
  // engine status is stale even though the hardware/catalog work is reusable.
  if (baselineCache && baselineCache.at >= downloadsFinishedAt()) return Promise.resolve(baselineCache)
  baselineCache = null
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

async function ask(message: string, title: string): Promise<boolean> {
  try {
    return await confirm(message, { title, kind: 'warning' })
  } catch {
    return window.confirm(message)
  }
}

function isMoeName(name: string): boolean {
  return /moe|mixtral|a3b|a2\.7b|deepseek[-_ ]?v2|8x7b/i.test(name)
}

function ProgressLine({
  entry,
  t,
  onCancel,
}: {
  entry: DownloadEntry
  t: Translate
  onCancel: () => void
}) {
  const percent = percentOf(entry)
  return (
    <div className="model-progress model-progress--rich">
      <div className="model-progress__bar">
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="model-progress__meta">
        <em>{percent}%</em>
        <span>
          {formatBytes(entry.received)}
          {entry.total > 0 ? ` / ${formatBytes(entry.total)}` : ''}
        </span>
        <span>{formatSpeed(entry.speedBps)}</span>
        <span>{t('engine.eta')}: {formatEta(entry.etaSecs)}</span>
        <Button variant="ghost" onClick={onCancel}>
          {t('engine.cancelDownload')}
        </Button>
      </div>
    </div>
  )
}

export function EnginePanel({ t }: EnginePanelProps) {
  const cached = baselineCache
  const [hardware, setHardware] = useState<HardwareInfo | null>(cached?.hardware ?? null)
  const [engines, setEngines] = useState<Record<EngineKey, EngineInfo | null>>(
    cached?.engines ?? { llama: null },
  )
  const [catalog, setCatalog] = useState<ModelSuggestion[]>(cached?.catalog ?? catalogCache ?? [])
  const [models, setModels] = useState<LocalModel[]>(cached?.models ?? [])
  const [busy, setBusy] = useState<Busy>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [port, setPort] = useState(8080)
  const [contextSize, setContextSize] = useState(16384)
  const [running, setRunning] = useState<Record<string, string> | null>(cached?.running ?? null)
  const [selectedModel, setSelectedModel] = useState<string | null>(
    cached?.models[0]?.path ?? null,
  )
  const [updateInfo, setUpdateInfo] = useState<EngineUpdateInfo | null>(null)
  const [catalogLoaded, setCatalogLoaded] = useState(
    Boolean((cached?.catalog.length ?? 0) || (catalogCache?.length ?? 0)),
  )
  const [options, setOptions] = useState<EngineLaunchOptions>(() => loadLaunchOptions())
  const handled = useRef(new Set<string>())

  const downloads = useSyncExternalStore(subscribeDownloads, downloadSnapshot, downloadSnapshot)
  const entries = downloads.entries

  useEffect(() => {
    saveLaunchOptions(options)
  }, [options])

  useEffect(() => {
    let cancelled = false
    void loadBaseline()
      .then((value) => {
        if (cancelled) return
        setHardware(value.hardware)
        setEngines(value.engines)
        if (value.catalog.length > 0) {
          setCatalog(value.catalog)
          setCatalogLoaded(true)
        }
        setModels(value.models)
        setRunning(value.running)
        setSelectedModel((current) => current ?? value.models[0]?.path ?? null)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })

    void loadCatalog()
      .then((list) => {
        if (cancelled) return
        setCatalog(list)
        setCatalogLoaded(true)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setCatalogLoaded(true)
        setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Reattach to an install that outlived the previous panel instance.
  useEffect(() => {
    const job = engineInstallJob()
    if (job) {
      setBusy('install-llama')
      void job.then((info) => {
        if (info) {
          mergeEngines('llama', info)
          setStatus(t('engine.installed'))
        }
        setBusy(null)
      })
    }
    // Runs once: later installs start through `install`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const mergeEngines = (engine: EngineKey, info: EngineInfo) => {
    setEngines((current) => {
      const next = { ...current, [engine]: info }
      syncCache({ engines: next })
      return next
    })
  }

  const refreshLocalModels = async () => {
    try {
      const list = await modelList()
      setModels(list)
      syncCache({ models: list })
      setSelectedModel((current) =>
        current && list.some((item) => item.path === current) ? current : (list[0]?.path ?? null),
      )
    } catch {
      /* list is cosmetic; the download itself already succeeded */
    }
  }

  // A finished transfer may have completed while another tab was open. Refresh
  // the derived lists once per job instead of polling the folder.
  useEffect(() => {
    for (const entry of entries) {
      if (entry.status !== 'done' || handled.current.has(entry.key)) continue
      handled.current.add(entry.key)
      if (entry.kind === 'model') {
        void refreshLocalModels()
        clearDownload(entry.key)
      } else {
        clearDownload(entry.key)
        // The archive is done; extraction still follows. Drop the cache so the
        // next visit re-reads the disk.
        baselineCache = null
      }
    }
  }, [entries])

  const install = async (engine: EngineKey) => {
    setBusy(`install-${engine}`)
    setError(null)
    setStatus(null)
    try {
      const info = await startEngineInstall()
      if (info) {
        mergeEngines(engine, info)
        setUpdateInfo(null)
        setStatus(t('engine.installed'))
      }
    } finally {
      setBusy(null)
    }
  }

  const checkVersion = async () => {
    setBusy('version')
    setError(null)
    setStatus(null)
    try {
      const info = await engineUpdateInfo()
      setUpdateInfo(info)
      setStatus(
        info.latest === null
          ? t('engine.latestUnavailable')
          : info.updateAvailable
            ? t('engine.updateAvailable')
            : t('engine.upToDate'),
      )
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
      await engineDelete()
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
      const [list, local] = await Promise.all([loadCatalog(true), modelList()])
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

  const downloadModel = (model: ModelSuggestion) => {
    setError(null)
    setStatus(null)
    void startModelDownload(model.url, `${model.id}.gguf`).then((local) => {
      if (!local) return
      setStatus(t('engine.modelReady', { name: local.file }))
      void refreshLocalModels()
    })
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
      const local = models.find((item) => item.path === selectedModel)
      const suggestion = catalog.find(
        (item) => `${item.id}.gguf`.toLowerCase() === (local?.file ?? '').toLowerCase(),
      )
      const moe = suggestion?.moe || isMoeName(local?.file ?? selectedModel)
      const vram = hardware?.totalVramGb ?? 0
      const size = local?.sizeGb ?? 0
      // A rough layer budget: Q4 keeps about 0.16 GB per layer. When the model
      // does not fit, offload only the layers the GPU can actually hold instead
      // of asking llama.cpp for every layer and getting an OOM.
      const autoLayers =
        vram <= 0 ? 0 : size <= vram * 0.85 ? 99 : Math.max(1, Math.floor((vram * 0.85) / 0.16))

      let cpuMoe = options.cpuMoe
      if (cpuMoe === 'auto') {
        cpuMoe = moe && size > vram * 0.9 ? 'all' : 'off'
      }
      if (!moe) cpuMoe = 'off'

      // With the experts on the CPU the rest of the layers can stay on the GPU.
      const gpuLayers =
        options.gpuLayers ?? (moe && cpuMoe === 'all' ? (vram > 0 ? 99 : 0) : autoLayers)

      const url = await engineStart({
        engine: activeEngine,
        modelPath: selectedModel,
        port,
        context: contextSize,
        gpuLayers,
        cpuMoe,
        cpuMoeLayers: options.cpuMoeLayers,
        tensorSplit: options.tensorSplit.trim() || undefined,
        flashAttn: options.flashAttn,
        kvOffload: options.kvOffload,
        threads: options.threads > 0 ? options.threads : undefined,
        noMmap: options.noMmap,
        extraArgs: options.extraArgs.trim() || undefined,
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
    const suggestion = catalog.find(
      (item) => `${item.id}.gguf`.toLowerCase() === model.file.toLowerCase(),
    )
    const url = `http://127.0.0.1:${running?.port ?? port}/v1`
    const provider = {
      ...DEFAULT_PROVIDER,
      id: newProviderId(),
      label: `${t('engine.localProvider')} · ${model.file.replace(/\.gguf$/i, '')}`,
      baseUrl: url,
      model: model.file.replace(/\.gguf$/i, ''),
      supportsTools: suggestion?.toolSupport ?? null,
    }
    saveProviders(upsertProvider(loadProviders(), provider))
    setStatus(t('engine.providerAdded', { url }))
  }

  function engineLabel(_engine: EngineKey): string {
    return 'llama.cpp'
  }

  const installedEngines = (['llama'] as const).filter((engine) => engines[engine]?.installed)
  const activeEngine = 'llama'

  const engineDownloads = useMemo(
    () => entries.filter((entry) => entry.kind === 'engine' && entry.status === 'active'),
    [entries],
  )
  const installingAnything = engineDownloads.length > 0 || busy?.startsWith('install-') === true
  const selectedLocal = models.find((item) => item.path === selectedModel)
  const selectedMoe =
    catalog.find((item) => `${item.id}.gguf`.toLowerCase() === (selectedLocal?.file ?? '').toLowerCase())
      ?.moe || isMoeName(selectedLocal?.file ?? '')
  const autoLayerHint =
    hardware && hardware.totalVramGb > 0
      ? selectedLocal && selectedLocal.sizeGb > hardware.totalVramGb * 0.85
        ? Math.max(1, Math.floor((hardware.totalVramGb * 0.85) / 0.16))
        : 99
      : 0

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
            <p className="hint">{t('engine.anyGpuHint')}</p>
          </div>
        ) : (
          <p className="hint">{t('engine.loading')}</p>
        )}
      </Panel>

      <Panel title={t('engine.runtime')}>
        <div className="engine-list">
          {(['llama'] as const).map((engine) => {
            const info = engines[engine]
            const label = engineLabel(engine)
            const busyInstall = busy === `install-${engine}` || engineDownloads.length > 0
            return (
              <div key={engine} className="engine-item">
                <div className="engine-item__main">
                  <strong>{label}</strong>
                  <span>
                    {info?.installed ? t('engine.ready') : t('engine.notInstalled')}
                    {running?.engine === engine ? ` · ${t('engine.serverRunning')}` : ''}
                  </span>
                  {updateInfo ? (
                    <small className="hint">
                      {updateInfo.current
                        ? t('engine.currentVersion', { version: updateInfo.current })
                        : t('engine.versionUnknown')}
                      {updateInfo.latest
                        ? ` · ${t('engine.latestVersion', { version: updateInfo.latest })}`
                        : ''}
                    </small>
                  ) : null}
                </div>
                <div className="engine-item__actions">
                  {info?.installed ? (
                    <Button
                      variant="ghost"
                      onClick={() => void checkVersion()}
                      disabled={busy !== null}
                    >
                      {busy === 'version' ? t('engine.checkingVersion') : t('engine.checkVersion')}
                    </Button>
                  ) : null}
                  <Button
                    variant={info?.installed ? 'ghost' : 'primary'}
                    onClick={() => void install(engine)}
                    disabled={installingAnything}
                  >
                    {busyInstall
                      ? t('engine.installing')
                      : info?.installed
                        ? updateInfo?.updateAvailable
                          ? t('engine.update')
                          : t('engine.reinstall')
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
        {engineDownloads.map((entry) => (
          <ProgressLine
            key={entry.key}
            entry={entry}
            t={t}
            onCancel={() => void cancelDownload('engine', entry.name)}
          />
        ))}
      </Panel>

      <Panel title={t('engine.downloadedModels')}>
        <p className="hint hint--top">{t('engine.downloadedModelsHint')}</p>
        {models.length === 0 ? (
          <p className="hint">{t('engine.noModels')}</p>
        ) : (
          <ul className="local-model-list">
            {models.map((model) => {
              const selected = model.path === selectedModel
              return (
                <li key={model.path} className={['local-model', selected ? 'is-selected' : ''].filter(Boolean).join(' ')}>
                  <div className="local-model__main">
                    <strong>{model.file}</strong>
                    <span>{formatGb(model.sizeGb)}</span>
                  </div>
                  <div className="local-model__actions">
                    <Button
                      variant={selected ? 'ghost' : 'primary'}
                      onClick={() => setSelectedModel(model.path)}
                      disabled={selected || busy !== null}
                    >
                      {t('engine.useModel')}
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() => void removeModel(model)}
                      disabled={busy !== null}
                    >
                      {t('common.delete')}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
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
              const download = entries.find(
                (entry) =>
                  entry.kind === 'model' &&
                  entry.name.toLowerCase() === `${model.id}.gguf`.toLowerCase(),
              )
              const active = download?.status === 'active'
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
                      {model.toolSupport ? (
                        <span className="model-item__badge model-item__badge--tools">
                          {t('engine.toolsBadge')}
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
                    {download && download.status === 'active' ? (
                      <ProgressLine
                        entry={download}
                        t={t}
                        onCancel={() => void cancelDownload('model', download.name)}
                      />
                    ) : null}
                    {download?.status === 'error' ? (
                      <p className="status status--error">{download.message ?? t('engine.downloadFailed')}</p>
                    ) : null}
                  </div>
                  {local ? (
                    <Button
                      variant="danger"
                      onClick={() => void removeModel(local, model.name)}
                      disabled={busy !== null || active}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : active ? (
                    <Button variant="ghost" onClick={() => void cancelDownload('model', download.name)}>
                      {t('engine.cancelDownload')}
                    </Button>
                  ) : (
                    <Button
                      onClick={() => downloadModel(model)}
                      disabled={busy !== null || !model.fits}
                      title={model.fits ? undefined : t('engine.doesNotFit')}
                    >
                      {t('engine.download')}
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
            </div>

            <h3 className="subhead">{t('engine.offload')}</h3>
            <div className="field-grid">
              <div className="field">
                <label className="field__label" htmlFor="engine-gpu-layers">
                  {t('engine.gpuLayers')}
                </label>
                <div className="field__row">
                  <label className="checkbox checkbox--inline">
                    <input
                      type="checkbox"
                      checked={options.gpuLayers === null}
                      onChange={(event) =>
                        setOptions((current) => ({
                          ...current,
                          gpuLayers: event.target.checked ? null : 99,
                        }))
                      }
                    />
                    <span>{t('engine.auto')}</span>
                  </label>
                  <input
                    id="engine-gpu-layers"
                    className="input"
                    type="number"
                    min={0}
                    max={999}
                    value={options.gpuLayers ?? autoLayerHint}
                    disabled={options.gpuLayers === null}
                    onChange={(event) =>
                      setOptions((current) => ({
                        ...current,
                        gpuLayers: Math.max(0, Math.round(Number(event.target.value) || 0)),
                      }))
                    }
                  />
                </div>
                <p className="field__hint">{t('engine.gpuLayersHint')}</p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="engine-cpu-moe">
                  {t('engine.moeOffload')}
                </label>
                <select
                  id="engine-cpu-moe"
                  className="input"
                  value={options.cpuMoe}
                  onChange={(event) =>
                    setOptions((current) => ({
                      ...current,
                      cpuMoe: event.target.value as EngineLaunchOptions['cpuMoe'],
                    }))
                  }
                >
                  <option value="auto">{t('engine.moeAuto')}</option>
                  <option value="off">{t('engine.moeOff')}</option>
                  <option value="all">{t('engine.moeAll')}</option>
                  <option value="layers">{t('engine.moeLayers')}</option>
                </select>
                {options.cpuMoe === 'layers' ? (
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={999}
                    value={options.cpuMoeLayers}
                    onChange={(event) =>
                      setOptions((current) => ({
                        ...current,
                        cpuMoeLayers: Math.max(0, Math.round(Number(event.target.value) || 0)),
                      }))
                    }
                  />
                ) : null}
                <p className="field__hint">
                  {selectedMoe ? t('engine.moeDetected') : t('engine.moeHint')}
                </p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="engine-tensor-split">
                  {t('engine.tensorSplit')}
                </label>
                <input
                  id="engine-tensor-split"
                  className="input"
                  placeholder={t('engine.tensorSplitPlaceholder')}
                  value={options.tensorSplit}
                  onChange={(event) =>
                    setOptions((current) => ({ ...current, tensorSplit: event.target.value }))
                  }
                />
                <p className="field__hint">{t('engine.tensorSplitHint')}</p>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="engine-threads">
                  {t('engine.threads')}
                </label>
                <input
                  id="engine-threads"
                  className="input"
                  type="number"
                  min={0}
                  max={256}
                  value={options.threads}
                  onChange={(event) =>
                    setOptions((current) => ({
                      ...current,
                      threads: Math.max(0, Math.round(Number(event.target.value) || 0)),
                    }))
                  }
                />
                <p className="field__hint">{t('engine.threadsHint')}</p>
              </div>
            </div>

            <div className="field-grid field-grid--checks">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={options.flashAttn}
                  onChange={(event) =>
                    setOptions((current) => ({ ...current, flashAttn: event.target.checked }))
                  }
                />
                <span>{t('engine.flashAttn')}</span>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={options.kvOffload}
                  onChange={(event) =>
                    setOptions((current) => ({ ...current, kvOffload: event.target.checked }))
                  }
                />
                <span>{t('engine.kvOffload')}</span>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={options.noMmap}
                  onChange={(event) =>
                    setOptions((current) => ({ ...current, noMmap: event.target.checked }))
                  }
                />
                <span>{t('engine.noMmap')}</span>
              </label>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="engine-extra">
                {t('engine.extraArgs')}
              </label>
              <input
                id="engine-extra"
                className="input"
                placeholder={t('engine.extraArgsPlaceholder')}
                value={options.extraArgs}
                onChange={(event) =>
                  setOptions((current) => ({ ...current, extraArgs: event.target.value }))
                }
              />
              <p className="field__hint">{t('engine.extraArgsHint')}</p>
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
        {entries.some((entry) => entry.status === 'cancelled') ? (
          <p className="hint">{t('engine.cancelled')}</p>
        ) : null}
      </Panel>

      <div className="settings__row">
        <Button variant="ghost" onClick={() => pruneFinished()}>
          {t('engine.clearFinished')}
        </Button>
      </div>
    </>
  )
}
