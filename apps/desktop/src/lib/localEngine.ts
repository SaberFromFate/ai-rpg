import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface GpuInfo {
  name: string
  vramGb: number
}

export interface HardwareInfo {
  os: string
  arch: string
  cpu: string
  cores: number
  physicalCores: number
  ramGb: number
  gpus: GpuInfo[]
  totalVramGb: number
}

export type EngineVariant = 'auto' | 'cuda' | 'vulkan' | 'cpu' | 'metal'

export interface EngineInfo {
  engine: 'llama'
  installed: boolean
  path: string | null
  running: boolean
  port: number | null
  variant: 'cuda' | 'vulkan' | 'cpu' | 'metal' | null
}

export interface EngineUpdateInfo {
  current: string | null
  latest: string | null
  updateAvailable: boolean
  variant: 'cuda' | 'vulkan' | 'cpu' | 'metal' | null
}

export interface ModelPlan {
  layers: number
  context: number
  gpuLayers: number
  cpuMoe: 'off' | 'all' | 'layers'
  cpuMoeLayers: number
  batch: number
  ubatch: number
  threads: number
  cacheType: string
  flashAttn: boolean
  kvOffload: boolean
  noMmap: boolean
  summary: string
  warnings: string[]
}

export interface ModelSuggestion {
  id: string
  name: string
  params: string
  quant: string
  sizeGb: number
  url: string
  note: string
  fits: boolean
  recommended: boolean
  /** Mixture-of-experts: inactive experts can stay in RAM while active layers use the GPU. */
  moe: boolean
  /** Active parameters per token for MoE models. */
  active: string
  /** The family is known to emit OpenAI-style tool calls reliably. */
  toolSupport: boolean
  /** Alignment-removed / mature-content fine-tune. */
  uncensored: boolean
}

export interface CatalogPage {
  models: ModelSuggestion[]
  page: number
  pageCount: number
  total: number
  live: boolean
}

export interface LocalModel {
  file: string
  path: string
  sizeGb: number
}

export interface DownloadProgress {
  kind: 'engine' | 'model'
  name: string
  received: number
  total: number
  /** Bytes per second over the last reporting window. */
  speedBps: number
  /** Estimated seconds left; 0 while the total size is unknown. */
  etaSecs: number
  status: 'active' | 'done' | 'cancelled' | 'error'
  message: string | null
}

export async function hardwareInfo(): Promise<HardwareInfo> {
  return invoke<HardwareInfo>('hardware_info')
}

export async function engineInfo(): Promise<EngineInfo> {
  return invoke<EngineInfo>('engine_info', { engine: 'llama' })
}

export async function engineInstall(variant: EngineVariant = 'auto'): Promise<EngineInfo> {
  return invoke<EngineInfo>('engine_install', { engine: 'llama', variant })
}

export async function engineDelete(): Promise<void> {
  await invoke('engine_delete', { engine: 'llama' })
}

export async function engineUpdateInfo(): Promise<EngineUpdateInfo> {
  return invoke<EngineUpdateInfo>('engine_update_info')
}

export async function modelCatalog(): Promise<ModelSuggestion[]> {
  return invoke<ModelSuggestion[]>('model_catalog')
}

export interface ModelSearchOptions {
  query?: string
  page?: number
  includeUncensored?: boolean
  /** Re-scan Hugging Face and rebuild the cached multi-page list. */
  refresh?: boolean
}

export async function modelSearch(options: ModelSearchOptions = {}): Promise<CatalogPage> {
  return invoke<CatalogPage>('model_search', {
    query: options.query ?? null,
    page: options.page ?? 0,
    includeUncensored: options.includeUncensored ?? false,
    refresh: options.refresh ?? false,
  })
}

export async function modelPlan(
  modelPath: string,
  requestedContext: number,
  cacheType?: string,
): Promise<ModelPlan> {
  return invoke<ModelPlan>('model_plan', {
    modelPath,
    requestedContext,
    cacheType: cacheType ?? null,
  })
}

export async function modelDownload(url: string, fileName: string): Promise<LocalModel> {
  return invoke<LocalModel>('model_download', { url, fileName })
}

export async function modelList(): Promise<LocalModel[]> {
  return invoke<LocalModel[]>('model_list')
}

export async function modelDelete(file: string): Promise<void> {
  await invoke('model_delete', { file })
}

export interface EngineStartOptions {
  engine: 'llama'
  modelPath: string
  port: number
  context: number
  /** Layers on the GPU; 0 keeps everything on the CPU. */
  gpuLayers: number
  /** `all` keeps every expert on the CPU, `layers` offloads the first N layers. */
  cpuMoe?: 'off' | 'all' | 'layers'
  cpuMoeLayers?: number
  tensorSplit?: string
  flashAttn?: boolean
  kvOffload?: boolean
  threads?: number
  noMmap?: boolean
  extraArgs?: string
  batch?: number
  ubatch?: number
  /** `f16`, `q8_0`, `q5_1`, `q4_0` … */
  cacheType?: string
}

export async function engineStart(options: EngineStartOptions): Promise<string> {
  return invoke<string>('engine_start', options as unknown as Record<string, unknown>)
}

export async function engineStop(): Promise<void> {
  await invoke('engine_stop')
}

export async function downloadCancel(kind: 'engine' | 'model', name: string): Promise<boolean> {
  return invoke<boolean>('download_cancel', { kind, name })
}

export type CpuMoeMode = 'auto' | 'off' | 'all' | 'layers'

export interface EngineLaunchOptions {
  /** `null` means automatic: all layers when a GPU is present, CPU otherwise. */
  gpuLayers: number | null
  cpuMoe: CpuMoeMode
  cpuMoeLayers: number
  tensorSplit: string
  flashAttn: boolean
  kvOffload: boolean
  /** 0 means the runtime default. */
  threads: number
  noMmap: boolean
  extraArgs: string
  batch: number
  ubatch: number
  cacheType: string
}

const LAUNCH_KEY = 'airpg.engine.launch.v1'

export const DEFAULT_LAUNCH_OPTIONS: EngineLaunchOptions = {
  gpuLayers: null,
  cpuMoe: 'auto',
  cpuMoeLayers: 0,
  tensorSplit: '',
  flashAttn: false,
  kvOffload: true,
  threads: 0,
  noMmap: false,
  extraArgs: '',
  batch: 0,
  ubatch: 0,
  cacheType: 'f16',
}

export function loadLaunchOptions(): EngineLaunchOptions {
  try {
    const raw = window.localStorage.getItem(LAUNCH_KEY)
    if (!raw) return DEFAULT_LAUNCH_OPTIONS
    const parsed = JSON.parse(raw) as Partial<EngineLaunchOptions>
    return {
      gpuLayers:
        parsed.gpuLayers === null || typeof parsed.gpuLayers === 'number'
          ? parsed.gpuLayers
          : DEFAULT_LAUNCH_OPTIONS.gpuLayers,
      cpuMoe:
        parsed.cpuMoe === 'off' || parsed.cpuMoe === 'all' || parsed.cpuMoe === 'layers'
          ? parsed.cpuMoe
          : DEFAULT_LAUNCH_OPTIONS.cpuMoe,
      cpuMoeLayers:
        typeof parsed.cpuMoeLayers === 'number'
          ? Math.max(0, Math.round(parsed.cpuMoeLayers))
          : DEFAULT_LAUNCH_OPTIONS.cpuMoeLayers,
      tensorSplit: typeof parsed.tensorSplit === 'string' ? parsed.tensorSplit : '',
      flashAttn: typeof parsed.flashAttn === 'boolean' ? parsed.flashAttn : false,
      kvOffload: typeof parsed.kvOffload === 'boolean' ? parsed.kvOffload : true,
      threads: typeof parsed.threads === 'number' ? Math.max(0, Math.round(parsed.threads)) : 0,
      noMmap: typeof parsed.noMmap === 'boolean' ? parsed.noMmap : false,
      extraArgs: typeof parsed.extraArgs === 'string' ? parsed.extraArgs : '',
      batch:
        typeof parsed.batch === 'number' ? Math.max(0, Math.round(parsed.batch)) : 0,
      ubatch:
        typeof parsed.ubatch === 'number' ? Math.max(0, Math.round(parsed.ubatch)) : 0,
      cacheType: typeof parsed.cacheType === 'string' ? parsed.cacheType : 'f16',
    }
  } catch {
    return DEFAULT_LAUNCH_OPTIONS
  }
}

export function saveLaunchOptions(options: EngineLaunchOptions): void {
  try {
    window.localStorage.setItem(LAUNCH_KEY, JSON.stringify(options))
  } catch {
    /* storage unavailable */
  }
}

export async function engineStatus(): Promise<Record<string, string> | null> {
  return invoke<Record<string, string> | null>('engine_status')
}

export async function onDownloadProgress(
  handler: (progress: DownloadProgress) => void,
): Promise<() => void> {
  return listen<DownloadProgress>('download:progress', (event) => handler(event.payload))
}

export function formatGb(value: number): string {
  return `${value.toFixed(1)} GB`
}
