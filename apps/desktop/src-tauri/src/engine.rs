//! Local model runtime: hardware probe, llama.cpp install, model suggestions and
//! a managed `llama-server` process.
//!
//! The point is to let a player run the game without touching a terminal: the app
//! downloads a prebuilt llama.cpp, suggests GGUF models that fit the machine and
//! starts the OpenAI-compatible server itself.

use std::collections::{BTreeMap, HashMap};
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

const USER_AGENT: &str = "ai-rpg-local-engine";
const LLAMA_REPO: &str = "ggml-org/llama.cpp";

pub struct EngineState(pub Mutex<Option<EngineHandle>>);

/// One flag per in-flight download. The flag is shared with the streaming loop,
/// so `download_cancel` can stop an archive or a model without killing the app.
pub struct DownloadState(pub Mutex<HashMap<String, Arc<AtomicBool>>>);

impl DownloadState {
    pub fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

pub struct EngineHandle {
    pub child: Child,
    pub port: u16,
    pub engine: String,
    pub model: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub name: String,
    pub vram_gb: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub os: String,
    pub arch: String,
    pub cpu: String,
    pub cores: usize,
    pub ram_gb: f64,
    pub gpus: Vec<GpuInfo>,
    pub total_vram_gb: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub engine: String,
    pub installed: bool,
    pub path: Option<String>,
    pub running: bool,
    pub port: Option<u16>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub kind: String,
    pub name: String,
    pub received: u64,
    pub total: u64,
    /// Bytes per second over the last reporting window.
    pub speed_bps: u64,
    /// Estimated seconds left; 0 when the total size is unknown.
    pub eta_secs: u64,
    /// `active`, `done`, `cancelled` or `error`.
    pub status: String,
    pub message: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelSuggestion {
    pub id: String,
    pub name: String,
    pub params: String,
    pub quant: String,
    pub size_gb: f64,
    pub url: String,
    pub note: String,
    /// True when the model comfortably fits RAM or VRAM.
    pub fits: bool,
    pub recommended: bool,
    /// Mixture-of-experts model: only a few experts are active per token, so
    /// the inactive experts can stay in RAM while active layers use the GPU.
    pub moe: bool,
    /// Active parameters per token for MoE models ("3B"), otherwise empty.
    pub active: String,
    /// The family is known to emit OpenAI-style tool calls reliably.
    pub tool_support: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub file: String,
    pub path: String,
    pub size_gb: f64,
}

fn app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Не удалось найти папку данных: {error}"))?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app_dir(app)?.join("runtime");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app_dir(app)?.join("models");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|error| format!("HTTP-клиент: {error}"))
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn find_file(root: &Path, name: &str) -> Option<PathBuf> {
    if !root.exists() {
        return None;
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let entries = std::fs::read_dir(&directory).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.eq_ignore_ascii_case(name))
                .unwrap_or(false)
            {
                return Some(path);
            }
        }
    }
    None
}

/// Spawns a helper process without flashing a console window on Windows.
fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn command_output(program: &str, args: &[&str]) -> Option<String> {
    let output = hidden_command(program).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn nvidia_gpus() -> Vec<GpuInfo> {
    let Some(text) = command_output(
        "nvidia-smi",
        &[
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ],
    ) else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| {
            let mut parts = line.split(',').map(str::trim);
            let name = parts.next()?.to_string();
            let memory = parts.next()?.parse::<f64>().ok()?;
            if name.is_empty() {
                return None;
            }
            Some(GpuInfo {
                name,
                vram_gb: (memory / 1024.0 * 10.0).round() / 10.0,
            })
        })
        .collect()
}

#[cfg(target_os = "windows")]
fn fallback_gpus() -> Vec<GpuInfo> {
    let script = "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress";
    let Some(text) = command_output("powershell", &["-NoProfile", "-Command", script]) else {
        return Vec::new();
    };
    let value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let items = match value {
        Value::Array(items) => items,
        item => vec![item],
    };
    items
        .into_iter()
        .filter_map(|item| {
            let name = item.get("Name").and_then(Value::as_str)?.trim().to_string();
            if name.is_empty() {
                return None;
            }
            let lower = name.to_lowercase();
            if lower.contains("basic display") || lower.contains("remote") || lower.contains("virtual") {
                return None;
            }
            let bytes = item.get("AdapterRAM").and_then(Value::as_u64).unwrap_or(0);
            let vram = bytes as f64 / 1024.0 / 1024.0 / 1024.0;
            Some(GpuInfo {
                name,
                vram_gb: (vram * 10.0).round() / 10.0,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn fallback_gpus() -> Vec<GpuInfo> {
    let Some(text) = command_output("system_profiler", &["SPDisplaysDataType"]) else {
        return Vec::new();
    };
    let mut gpus = Vec::new();
    let mut name: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Chipset Model:") {
            name = Some(rest.trim().to_string());
        }
        if let Some(rest) = trimmed.strip_prefix("VRAM (Total):") {
            let vram = rest
                .split_whitespace()
                .next()
                .and_then(|value| value.parse::<f64>().ok())
                .unwrap_or(0.0);
            let unit = if rest.contains("GB") { 1.0 } else { 1.0 / 1024.0 };
            gpus.push(GpuInfo {
                name: name.clone().unwrap_or_else(|| "GPU".to_string()),
                vram_gb: (vram * unit * 10.0).round() / 10.0,
            });
        }
    }
    if gpus.is_empty() {
        if let Some(name) = name {
            gpus.push(GpuInfo { name, vram_gb: 0.0 });
        }
    }
    gpus
}

#[cfg(target_os = "linux")]
fn fallback_gpus() -> Vec<GpuInfo> {
    // `lspci` is not installed everywhere, but DRM nodes exist on any machine
    // with a GPU driver; that is enough to choose the Vulkan build.
    let mut gpus = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("card") || name.contains('-') {
                continue;
            }
            let device = entry.path().join("device");
            let vendor = std::fs::read_to_string(device.join("vendor"))
                .unwrap_or_default()
                .trim()
                .to_string();
            let label = match vendor.as_str() {
                "0x10de" => "NVIDIA GPU",
                "0x1002" | "0x1022" => "AMD GPU",
                "0x8086" => "Intel GPU",
                _ => "GPU",
            };
            let vram = std::fs::read_to_string(device.join("mem_info_vram_total"))
                .ok()
                .and_then(|value| value.trim().parse::<f64>().ok())
                .map(|bytes| (bytes / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0)
                .unwrap_or(0.0);
            gpus.push(GpuInfo {
                name: format!("{label} ({name})"),
                vram_gb: vram,
            });
        }
    }
    if !gpus.is_empty() {
        return gpus;
    }
    let Some(text) = command_output("lspci", &[]) else {
        return Vec::new();
    };
    text.lines()
        .filter(|line| {
            let lower = line.to_lowercase();
            lower.contains("vga") || lower.contains("3d controller") || lower.contains("display")
        })
        .map(|line| {
            let name = line
                .split_once(": ")
                .map(|(_, value)| value)
                .unwrap_or(line)
                .trim()
                .to_string();
            GpuInfo { name, vram_gb: 0.0 }
        })
        .collect()
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn fallback_gpus() -> Vec<GpuInfo> {
    Vec::new()
}

/// Hardware probing shells out to `nvidia-smi` / PowerShell / lspci, so it must
/// never run on the UI thread: a blocked main thread freezes the whole window.
fn probe_hardware() -> HardwareInfo {
    let mut system = sysinfo::System::new_all();
    system.refresh_all();
    let cpu = system
        .cpus()
        .first()
        .map(|cpu| cpu.brand().trim().to_string())
        .unwrap_or_else(|| "Unknown CPU".to_string());
    let cores = system.cpus().len();
    let ram_gb = (system.total_memory() as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0;

    let mut gpus = nvidia_gpus();
    if gpus.is_empty() {
        gpus = fallback_gpus();
    }
    let total_vram_gb = (gpus.iter().map(|gpu| gpu.vram_gb).sum::<f64>() * 10.0).round() / 10.0;

    HardwareInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        cpu,
        cores,
        ram_gb,
        gpus,
        total_vram_gb,
    }
}

#[tauri::command]
pub async fn hardware_info() -> Result<HardwareInfo, String> {
    tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .map_err(|error| format!("Проверка железа: {error}"))
}

fn download_key(kind: &str, name: &str) -> String {
    format!("{kind}:{name}")
}

fn emit_download(app: &AppHandle, progress: DownloadProgress) {
    let _ = app.emit("download:progress", progress);
}

fn download_finished(
    app: &AppHandle,
    kind: &str,
    name: &str,
    received: u64,
    total: u64,
    status: &str,
    message: Option<String>,
) {
    if let Some(state) = app.try_state::<DownloadState>() {
        if let Ok(mut map) = state.0.lock() {
            map.remove(&download_key(kind, name));
        }
    }
    emit_download(
        app,
        DownloadProgress {
            kind: kind.to_string(),
            name: name.to_string(),
            received,
            total,
            speed_bps: 0,
            eta_secs: 0,
            status: status.to_string(),
            message,
        },
    );
}

fn content_range_total(response: &reqwest::Response) -> Option<u64> {
    response
        .headers()
        .get("content-range")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit('/').next())
        .and_then(|value| value.trim().parse::<u64>().ok())
}

fn partial_size(destination: &Path) -> u64 {
    std::fs::metadata(destination).map(|meta| meta.len()).unwrap_or(0)
}

/// Streams `url` into `destination` while emitting speed, percentage and ETA.
/// The transfer owns an `AtomicBool` in `DownloadState`, so the interface can
/// cancel it and keep running in the background when its panel is unmounted.
///
/// Hugging Face redirects large files to a CDN that sometimes closes the body
/// mid-transfer ("error decoding response body"). A single dropped connection
/// used to throw away gigabytes of progress, so every attempt resumes from the
/// bytes already on disk; partial files are kept for a later retry.
async fn download(
    app: &AppHandle,
    kind: &str,
    name: &str,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    const MAX_ATTEMPTS: u32 = 6;

    let flag = Arc::new(AtomicBool::new(false));
    if let Some(state) = app.try_state::<DownloadState>() {
        if let Ok(mut map) = state.0.lock() {
            map.insert(download_key(kind, name), flag.clone());
        }
    }

    let client = match http_client() {
        Ok(client) => client,
        Err(error) => {
            download_finished(app, kind, name, 0, 0, "error", Some(error.clone()));
            return Err(error);
        }
    };

    let mut received = partial_size(destination);
    let mut total: u64 = 0;
    let mut last_error = String::new();

    for attempt in 1..=MAX_ATTEMPTS {
        if flag.load(Ordering::Relaxed) {
            let _ = std::fs::remove_file(destination);
            download_finished(app, kind, name, received, total, "cancelled", None);
            return Err("Загрузка отменена".to_string());
        }

        let mut request = client.get(url);
        if received > 0 {
            request = request.header("Range", format!("bytes={received}-"));
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => {
                last_error = format!("Не удалось скачать {name}: {error}");
                if attempt < MAX_ATTEMPTS {
                    tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                    })
                    .await
                    .ok();
                    continue;
                }
                download_finished(app, kind, name, received, total, "error", Some(last_error.clone()));
                return Err(last_error);
            }
        };

        let status = response.status();
        if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            // The bytes on disk already cover the whole file.
            download_finished(app, kind, name, received, received.max(total), "done", None);
            return Ok(());
        }
        if !status.is_success() {
            let message = format!("{name}: HTTP {}", status.as_u16());
            // A 5xx may be a temporary CDN failure; a 4xx will not improve.
            if status.is_server_error() && attempt < MAX_ATTEMPTS {
                last_error = message;
                tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                })
                .await
                .ok();
                continue;
            }
            download_finished(app, kind, name, received, total, "error", Some(message.clone()));
            return Err(message);
        }

        let ranged = status == reqwest::StatusCode::PARTIAL_CONTENT;
        total = content_range_total(&response).unwrap_or_else(|| {
            let length = response.content_length().unwrap_or(0);
            if ranged && received > 0 {
                received + length
            } else {
                length
            }
        });
        if !ranged && received > 0 {
            // The server ignored Range: start the file over instead of appending.
            received = 0;
        }
        let mut file = match if received > 0 {
            OpenOptions::new().append(true).open(destination)
        } else {
            File::create(destination)
        } {
            Ok(file) => file,
            Err(error) => {
                download_finished(app, kind, name, received, total, "error", Some(error.to_string()));
                return Err(error.to_string());
            }
        };

        let mut stream = response.bytes_stream();
        let mut last_emit = std::time::Instant::now();
        let mut window_bytes: u64 = 0;
        let mut cancelled = false;
        let mut failure: Option<String> = None;

        while let Some(chunk) = stream.next().await {
            if flag.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            let bytes = match chunk {
                Ok(bytes) => bytes,
                Err(error) => {
                    failure = Some(format!("Обрыв загрузки: {error}"));
                    break;
                }
            };
            if let Err(error) = file.write_all(&bytes) {
                failure = Some(error.to_string());
                break;
            }
            received += bytes.len() as u64;
            window_bytes += bytes.len() as u64;
            if last_emit.elapsed().as_millis() > 200 {
                let elapsed = last_emit.elapsed().as_secs_f64().max(0.001);
                let speed = (window_bytes as f64 / elapsed) as u64;
                let remaining = total.saturating_sub(received);
                let eta = if speed > 0 { remaining / speed } else { 0 };
                last_emit = std::time::Instant::now();
                window_bytes = 0;
                emit_download(
                    app,
                    DownloadProgress {
                        kind: kind.to_string(),
                        name: name.to_string(),
                        received,
                        total,
                        speed_bps: speed,
                        eta_secs: eta,
                        status: "active".to_string(),
                        message: None,
                    },
                );
            }
        }

        let _ = file.flush();
        drop(file);

        if cancelled {
            let _ = std::fs::remove_file(destination);
            download_finished(app, kind, name, received, total, "cancelled", None);
            return Err("Загрузка отменена".to_string());
        }
        if let Some(error) = failure {
            last_error = error;
        } else if total > 0 && received < total {
            last_error = format!(
                "Загрузка прервалась на {} из {} байт",
                received, total
            );
        } else if total == 0 && received == 0 {
            last_error = "Сервер вернул пустой файл".to_string();
        } else {
            download_finished(app, kind, name, received, total, "done", None);
            return Ok(());
        }

        if attempt < MAX_ATTEMPTS {
            // Keep the partial file: the next attempt continues from `received`.
            emit_download(
                app,
                DownloadProgress {
                    kind: kind.to_string(),
                    name: name.to_string(),
                    received,
                    total,
                    speed_bps: 0,
                    eta_secs: 0,
                    status: "active".to_string(),
                    message: Some(format!("Соединение оборвалось, продолжаю с {attempt}/{}", MAX_ATTEMPTS)),
                },
            );
            tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(std::time::Duration::from_millis(1500));
            })
            .await
            .ok();
        }
    }

    last_error.push_str(". Частичный файл сохранён — нажмите «Скачать» ещё раз, чтобы продолжить.");
    download_finished(app, kind, name, received, total, "error", Some(last_error.clone()));
    Err(last_error)
}

/// Sets the cancel flag for a running transfer. Returns false when it already
/// finished, which lets the UI treat the click as harmless.
#[tauri::command]
pub fn download_cancel(
    state: State<'_, DownloadState>,
    kind: String,
    name: String,
) -> Result<bool, String> {
    let map = state.0.lock().map_err(|_| "Загрузки заняты".to_string())?;
    match map.get(&download_key(&kind, &name)) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

fn unzip(archive: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|error| error.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|error| error.to_string())?;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|error| error.to_string())?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let output = target.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            continue;
        }
        if let Some(parent) = output.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut out = File::create(&output).map_err(|error| error.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Some(mode) = entry.unix_mode() {
                let _ = std::fs::set_permissions(
                    &output,
                    std::fs::Permissions::from_mode(mode | 0o755),
                );
            }
        }
    }
    Ok(())
}

fn untar_gz(archive: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|error| error.to_string())?;
    let decoder = flate2::read::GzDecoder::new(BufReader::new(file));
    let mut tar = tar::Archive::new(decoder);
    tar.unpack(target).map_err(|error| error.to_string())
}

fn extract(archive: &Path, target: &Path) -> Result<(), String> {
    std::fs::create_dir_all(target).map_err(|error| error.to_string())?;
    let name = archive
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();
    if name.ends_with(".zip") {
        unzip(archive, target)
    } else if name.ends_with(".tar.gz") {
        untar_gz(archive, target)
    } else {
        Err(format!("Неизвестный формат архива: {name}"))
    }
}

fn asset_suffix(has_gpu: bool) -> &'static str {
    #[cfg(target_os = "windows")]
    {
        if has_gpu {
            "bin-win-vulkan-x64.zip"
        } else {
            "bin-win-cpu-x64.zip"
        }
    }
    #[cfg(target_os = "linux")]
    {
        if has_gpu {
            "bin-ubuntu-vulkan-x64.tar.gz"
        } else {
            "bin-ubuntu-x64.tar.gz"
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = has_gpu;
        if std::env::consts::ARCH == "aarch64" {
            "bin-macos-arm64.tar.gz"
        } else {
            "bin-macos-x64.tar.gz"
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = has_gpu;
        ""
    }
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

async fn latest_llama_release() -> Result<GitHubRelease, String> {
    let releases: Vec<GitHubRelease> = http_client()?
        .get(format!(
            "https://api.github.com/repos/{LLAMA_REPO}/releases?per_page=1"
        ))
        .send()
        .await
        .map_err(|error| format!("GitHub: {error}"))?
        .json()
        .await
        .map_err(|error| format!("GitHub: {error}"))?;
    releases
        .into_iter()
        .next()
        .ok_or_else(|| "У llama.cpp нет релизов".to_string())
}

async fn install_llama(app: &AppHandle) -> Result<EngineInfo, String> {
    let suffix = asset_suffix(!probe_hardware().gpus.is_empty());
    if suffix.is_empty() {
        return Err("Для этой платформы нет готовой сборки llama.cpp".to_string());
    }

    let release = latest_llama_release().await?;
    let asset = release
        .assets
        .iter()
        .find(|asset| asset.name.contains(suffix))
        .ok_or_else(|| format!("В релизе {} нет сборки {suffix}", release.tag_name))?;

    let runtime = runtime_dir(app)?;
    let engine_dir = runtime.join("llama.cpp");
    if engine_dir.exists() {
        let _ = std::fs::remove_dir_all(&engine_dir);
    }
    std::fs::create_dir_all(&engine_dir).map_err(|error| error.to_string())?;

    // Download into a `.part` file so an interrupted transfer can resume and a
    // failed archive never looks like a valid engine.
    let partial = runtime.join(format!("{}.part", asset.name));
    let archive = runtime.join(&asset.name);
    download(app, "engine", &asset.name, &asset.browser_download_url, &partial).await?;
    let _ = std::fs::remove_file(&archive);
    std::fs::rename(&partial, &archive).map_err(|error| error.to_string())?;
    extract(&archive, &engine_dir)?;
    let _ = std::fs::remove_file(&archive);

    let server = find_file(&engine_dir, &exe("llama-server"))
        .ok_or_else(|| "В архиве не найден llama-server".to_string())?;

    Ok(EngineInfo {
        engine: "llama".to_string(),
        installed: true,
        path: Some(server.to_string_lossy().to_string()),
        running: false,
        port: None,
    })
}

/// Version string reported by the installed `llama-server` binary.
fn llama_version(path: &Path) -> Option<String> {
    let output = hidden_command(path.to_str()?).arg("--version").output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let text = if stdout.trim().is_empty() { stderr } else { stdout };
    let line = text
        .lines()
        .find(|line| line.to_lowercase().contains("version"))
        .or_else(|| text.lines().next())?;
    let value = line
        .split_once(':')
        .map(|(_, value)| value)
        .unwrap_or(line)
        .trim()
        .to_string();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn engine_root(app: &AppHandle) -> Option<PathBuf> {
    let runtime = runtime_dir(app).ok()?;
    Some(runtime.join("llama.cpp"))
}

fn engine_server(app: &AppHandle, engine: &str) -> Option<PathBuf> {
    if engine != "llama" {
        return None;
    }
    let root = engine_root(app)?;
    find_file(&root, &exe("llama-server"))
}

#[tauri::command]
pub async fn engine_install(app: AppHandle, engine: String) -> Result<EngineInfo, String> {
    if engine != "llama" {
        return Err("Поддерживается только llama.cpp".to_string());
    }
    install_llama(&app).await
}

#[tauri::command]
pub async fn engine_info(
    app: AppHandle,
    state: State<'_, EngineState>,
    engine: String,
) -> Result<EngineInfo, String> {
    let running = state.0.lock().ok().and_then(|guard| {
        guard
            .as_ref()
            .filter(|handle| handle.engine == engine)
            .map(|handle| handle.port)
    });

    // Scanning a source-built runtime can touch thousands of files, so keep it
    // away from the UI thread (the settings tab must not freeze on open).
    let scan_app = app.clone();
    let scan_engine = engine.clone();
    let path = tauri::async_runtime::spawn_blocking(move || engine_server(&scan_app, &scan_engine))
        .await
        .map_err(|error| format!("Поиск движка: {error}"))?;

    Ok(EngineInfo {
        engine,
        installed: path.is_some(),
        path: path.map(|value| value.to_string_lossy().to_string()),
        running: running.is_some(),
        port: running,
    })
}

/// Removes an installed runtime, stopping its server first. Model files and
/// campaigns are untouched.
#[tauri::command]
pub async fn engine_delete(
    app: AppHandle,
    state: State<'_, EngineState>,
    engine: String,
) -> Result<(), String> {
    if let Ok(mut guard) = state.0.lock() {
        if guard
            .as_ref()
            .map(|handle| handle.engine == engine)
            .unwrap_or(false)
        {
            if let Some(mut running) = guard.take() {
                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
    }
    let root = engine_root(&app);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(root) = root {
            if root.exists() {
                std::fs::remove_dir_all(&root).map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Удаление движка: {error}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineUpdateInfo {
    pub current: Option<String>,
    pub latest: Option<String>,
    pub update_available: bool,
}

/// Compares the installed llama-server with the latest GitHub release. The
/// binary is asked directly, so a manually replaced runtime is reported too.
#[tauri::command]
pub async fn engine_update_info(app: AppHandle) -> Result<EngineUpdateInfo, String> {
    let server_app = app.clone();
    let server = tauri::async_runtime::spawn_blocking(move || engine_server(&server_app, "llama"))
        .await
        .map_err(|error| format!("Поиск движка: {error}"))?
        .ok_or_else(|| "llama.cpp не установлен".to_string())?;

    let current = tauri::async_runtime::spawn_blocking(move || llama_version(&server))
        .await
        .map_err(|error| format!("Версия движка: {error}"))?;
    let latest = latest_llama_release().await.map(|release| release.tag_name).ok();

    let update_available = match (&current, &latest) {
        (Some(current), Some(latest)) => {
            let number = latest.trim_start_matches('b');
            !(current.contains(latest.as_str()) || current.contains(number))
        }
        (None, Some(_)) => true,
        _ => false,
    };

    Ok(EngineUpdateInfo {
        current,
        latest,
        update_available,
    })
}

#[tauri::command]
pub async fn model_catalog() -> Result<Vec<ModelSuggestion>, String> {
    let hardware = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .map_err(|error| format!("Подбор моделей: {error}"))?;
    // Prefer a live Hugging Face search so the list is not frozen at build time.
    // Offline machines still get a verified fallback list.
    match hf_catalog(&hardware).await {
        Ok(models) if !models.is_empty() => Ok(models),
        _ => Ok(fallback_catalog(&hardware)),
    }
}

/// Families that follow an OpenAI-compatible tool-call format and are published
/// as single-file GGUF builds. The list is only a search hint: the actual
/// repositories, sizes and URLs come from the Hugging Face API.
const TOOL_FAMILIES: &[(&str, &str)] = &[
    ("Qwen3 GGUF", "Qwen3"),
    ("Qwen2.5 Instruct GGUF", "Qwen2.5"),
    ("Llama 3.1 Instruct GGUF", "Llama 3.1"),
    ("Mistral Nemo Instruct GGUF", "Mistral Nemo"),
    ("Hermes 3 GGUF", "Hermes 3"),
    ("GLM-4 GGUF", "GLM-4"),
    ("DeepSeek V2 Lite GGUF", "DeepSeek V2 Lite"),
    ("Mixtral GGUF", "Mixtral"),
    ("Qwen3 30B A3B GGUF", "Qwen3 A3B"),
    ("Qwen3 235B A22B GGUF", "Qwen3 A22B"),
];

#[derive(Deserialize)]
struct HfSibling {
    rfilename: String,
    #[serde(default)]
    size: u64,
}

#[derive(Deserialize)]
struct HfModel {
    id: String,
    #[serde(default)]
    siblings: Vec<HfSibling>,
}

fn parse_params(lower: &str) -> f64 {
    // "8x7B" style MoE names are counted as 8 experts of 7B. Only a digit-x-digit
    // pattern counts, so the `x` in "mixtral" cannot hijack the parser.
    let bytes = lower.as_bytes();
    for index in 1..bytes.len().saturating_sub(1) {
        if bytes[index] != b'x' || !bytes[index - 1].is_ascii_digit() || !bytes[index + 1].is_ascii_digit()
        {
            continue;
        }
        let left: String = lower[..index]
            .chars()
            .rev()
            .take_while(|character| character.is_ascii_digit())
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        let right: String = lower[index + 1..]
            .chars()
            .take_while(|character| character.is_ascii_digit() || *character == '.')
            .collect();
        if let (Ok(experts), Ok(size)) = (left.parse::<f64>(), right.parse::<f64>()) {
            if experts > 1.0 && size > 0.0 {
                return experts * size;
            }
        }
    }
    let mut best = 0.0;
    for (index, character) in lower.char_indices() {
        if !character.is_ascii_digit() {
            continue;
        }
        // Skip the tail of a decimal or of a larger number: 2.5B must not
        // become 5B.
        if index > 0 && (bytes[index - 1].is_ascii_digit() || bytes[index - 1] == b'.') {
            continue;
        }
        // Skip the active-parameter suffix of MoE names such as A3B.
        if index > 0 && bytes[index - 1] == b'a' {
            continue;
        }
        let rest = &lower[index..];
        let number: String = rest
            .chars()
            .take_while(|value| value.is_ascii_digit() || *value == '.')
            .collect();
        if let Ok(value) = number.parse::<f64>() {
            let suffix = rest[number.len()..].chars().next();
            let absolute = match suffix {
                Some('b') => value,
                Some('m') => value / 1000.0,
                _ => continue,
            };
            if absolute > best {
                best = absolute;
            }
        }
    }
    best
}

fn active_params(lower: &str) -> Option<String> {
    let bytes = lower.as_bytes();
    for (index, character) in lower.char_indices() {
        if character != 'a' || index + 1 >= bytes.len() || !bytes[index + 1].is_ascii_digit() {
            continue;
        }
        let rest = &lower[index + 1..];
        let number: String = rest
            .chars()
            .take_while(|value| value.is_ascii_digit() || *value == '.')
            .collect();
        if rest[number.len()..].starts_with('b') && !number.is_empty() {
            return Some(format!("{number}B"));
        }
    }
    None
}

fn is_moe(lower: &str) -> bool {
    if lower.contains("moe")
        || lower.contains("mixtral")
        || lower.contains("8x7b")
        || lower.contains("a3b")
        || lower.contains("a2.7b")
        || lower.contains("deepseek-v2")
        || lower.contains("deepseek v2")
    {
        return true;
    }
    // Names such as Qwen3-235B-A22B or GLM-4.6-268B-A32B use the same
    // "total / active" notation without the literal word MoE.
    if let Some(active) = active_params(lower) {
        let active_value: f64 = active.trim_end_matches('B').parse().unwrap_or(0.0);
        let total = parse_params(lower);
        if active_value > 0.0 && total > active_value * 1.5 {
            return true;
        }
    }
    false
}

fn format_params(value: f64) -> String {
    if (value - value.round()).abs() < 0.05 {
        format!("{}B", value.round() as u64)
    } else {
        let text = format!("{value:.1}");
        format!("{}B", text.trim_end_matches(".0"))
    }
}

/// Human-readable name from a repository id, without the growing suffix soup.
fn pretty_model_name(id: &str) -> String {
    let base = id
        .rsplit('/')
        .next()
        .unwrap_or(id)
        .trim_end_matches("-GGUF")
        .trim_end_matches("-gguf");
    let mut value = String::with_capacity(base.len());
    for character in base.chars() {
        if character == '-' || character == '_' {
            if !value.ends_with(' ') {
                value.push(' ');
            }
        } else {
            value.push(character);
        }
    }
    value.trim().to_string()
}

fn slug(text: &str) -> String {
    let mut value: String = text
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while value.contains("--") {
        value = value.replace("--", "-");
    }
    value.trim_matches('-').to_string()
}

/// Picks a single-file Q4 GGUF and returns its file name, preferred quant and
/// the size reported by the API (0 when the API did not include it).
fn pick_gguf(model: &HfModel) -> Option<(String, u64)> {
    let mut best: Option<(u8, String, u64)> = None;
    for sibling in &model.siblings {
        let name = sibling.rfilename.as_str();
        let lower = name.to_lowercase();
        if !lower.ends_with(".gguf") || lower.contains("-of-") {
            continue;
        }
        if ["q2", "q3", "q8", "f16", "bf16", "iq1", "iq2"]
            .iter()
            .any(|part| lower.contains(part))
        {
            continue;
        }
        let score = if lower.contains("q4_k_m") {
            6
        } else if lower.contains("q4_k_xl") {
            5
        } else if lower.contains("q4_k_s") {
            4
        } else if lower.contains("q4_0") {
            3
        } else if lower.contains("q5_k_m") {
            2
        } else {
            1
        };
        if best.as_ref().map(|(current, _, _)| score > *current).unwrap_or(true) {
            best = Some((score, name.to_string(), sibling.size));
        }
    }
    best.map(|(_, name, size)| (name, size))
}

async fn remote_size(client: &reqwest::Client, url: &str) -> u64 {
    if let Ok(response) = client
        .head(url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
    {
        if let Some(length) = response.content_length() {
            if length > 0 {
                return length;
            }
        }
    }
    // Some CDNs answer HEAD without a length but accept a one-byte range.
    if let Ok(response) = client
        .get(url)
        .header("Range", "bytes=0-0")
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
    {
        if let Some(range) = response
            .headers()
            .get("content-range")
            .and_then(|value| value.to_str().ok())
        {
            if let Some(total) = range.split('/').nth(1) {
                if let Ok(value) = total.trim().parse::<u64>() {
                    return value;
                }
            }
        }
    }
    0
}

/// Memory a GGUF may comfortably occupy: weights plus context and the runtime
/// overhead. RAM and VRAM are pooled because llama.cpp can split a model
/// between them, but a slice is always reserved for the OS and the KV cache.
fn model_budget(hardware: &HardwareInfo) -> f64 {
    hardware.ram_gb * 0.75 + hardware.total_vram_gb * 0.9
}

#[derive(Clone)]
struct HfCandidate {
    label: String,
    id: String,
    file: String,
    known_size: u64,
    params: String,
    moe: bool,
    active: String,
    url: String,
    estimate_gb: f64,
}

async fn hf_catalog(hardware: &HardwareInfo) -> Result<Vec<ModelSuggestion>, String> {
    let budget = model_budget(hardware);
    let client = http_client()?;

    let mut requests = Vec::new();
    for (query, label) in TOOL_FAMILIES {
        let client = client.clone();
        let query = (*query).to_string();
        let label = (*label).to_string();
        requests.push(async move {
            let response = client
                .get("https://huggingface.co/api/models")
                .query(&[
                    ("search", query.as_str()),
                    ("filter", "gguf"),
                    ("sort", "downloads"),
                    ("direction", "-1"),
                    ("limit", "20"),
                    ("full", "true"),
                ])
                .timeout(std::time::Duration::from_secs(20))
                .send()
                .await
                .ok()?;
            if !response.status().is_success() {
                return None;
            }
            let models: Vec<HfModel> = response.json().await.ok()?;
            Some((label, models))
        });
    }

    let results = futures_util::future::join_all(requests).await;
    let mut candidates: Vec<HfCandidate> = Vec::new();

    for result in results.into_iter().flatten() {
        let (label, models) = result;
        let mut family: Vec<HfCandidate> = Vec::new();
        for model in models.into_iter() {
            let id_lower = model.id.to_lowercase();
            if ["awq", "gptq", "mlx", "onnx", "imatrix", "lora", "coder", "-vl", "vision", "audio"]
                .iter()
                .any(|part| id_lower.contains(part))
            {
                continue;
            }
            if [
                "heretic",
                "uncensor",
                "abliterat",
                "derestrict",
                "nsfw",
                "roleplay",
                "thinking",
                "reasoning",
            ]
            .iter()
            .any(|part| id_lower.contains(part))
            {
                continue;
            }
            if id_lower.contains("base") && !id_lower.contains("instruct") && !id_lower.contains("chat") {
                continue;
            }
            let Some((file, known_size)) = pick_gguf(&model) else {
                continue;
            };
            let lower = format!("{} {}", id_lower, file.to_lowercase());
            let params_value = parse_params(&lower);
            if params_value <= 0.0 {
                continue;
            }
            let moe = is_moe(&lower);
            let active = if moe {
                active_params(&lower).unwrap_or_default()
            } else {
                String::new()
            };
            let params = format_params(params_value);
            // Hugging Face omits blob sizes in search results. Estimate from the
            // parameter count first, so obviously oversized models are dropped
            // before any per-file HEAD requests.
            let estimate_gb = if known_size > 0 {
                (known_size as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0
            } else {
                (params_value * 0.65 * 10.0).round() / 10.0
            };
            if estimate_gb + 2.5 > budget {
                continue;
            }
            if budget >= 10.0 && estimate_gb < 3.0 {
                continue;
            }
            family.push(HfCandidate {
                label: label.clone(),
                id: model.id.clone(),
                file: file.clone(),
                known_size,
                params,
                moe,
                active,
                url: format!("https://huggingface.co/{}/resolve/main/{}", model.id, file),
                estimate_gb,
            });
        }
        // Only a few largest fitting candidates per family need an exact size.
        family.sort_by(|a, b| b.estimate_gb.total_cmp(&a.estimate_gb));
        candidates.extend(family.into_iter().take(6));
    }

    // The same repository can match several search hints.
    let mut requested: Vec<String> = Vec::new();
    candidates.retain(|candidate| {
        let key = format!("{}-{}", candidate.id, candidate.file);
        if requested.contains(&key) {
            false
        } else {
            requested.push(key);
            true
        }
    });

    let resolved = futures_util::future::join_all(candidates.into_iter().map(|candidate| {
        let client = client.clone();
        async move {
            let bytes = if candidate.known_size > 0 {
                candidate.known_size
            } else {
                remote_size(&client, &candidate.url).await
            };
            (candidate, bytes)
        }
    }))
    .await;

    let mut families: BTreeMap<String, Vec<ModelSuggestion>> = BTreeMap::new();
    let mut seen: Vec<String> = Vec::new();

    for (candidate, size_bytes) in resolved {
        let size_gb = if size_bytes > 0 {
            (size_bytes as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0
        } else {
            candidate.estimate_gb
        };
        if size_gb <= 0.0 || size_gb + 2.5 > budget {
            continue;
        }
        if budget >= 10.0 && size_gb < 3.0 {
            continue;
        }
        let suggestion_id = format!(
            "{}-{}-{}",
            slug(&candidate.id),
            slug(&candidate.params),
            if candidate.moe { "moe" } else { "dense" }
        );
        if seen.contains(&suggestion_id) {
            continue;
        }
        seen.push(suggestion_id.clone());

        let note = if candidate.moe {
            format!(
                "Hugging Face: {}. MoE — неактивные эксперты можно оставить в RAM, активные слои на GPU. Умеет вызывать инструменты.",
                candidate.label
            )
        } else {
            format!(
                "Hugging Face: {}. Умеет вызывать инструменты через шаблон чата (--jinja).",
                candidate.label
            )
        };
        let base_name = pretty_model_name(&candidate.id);
        let name = if base_name.is_empty() {
            candidate.label.trim_end_matches(" GGUF").to_string()
        } else if base_name.to_lowercase().contains(&candidate.params.to_lowercase()) {
            base_name
        } else {
            format!("{base_name} {}", candidate.params)
        };
        families.entry(candidate.label).or_default().push(ModelSuggestion {
            id: suggestion_id,
            name,
            params: candidate.params,
            quant: "Q4".to_string(),
            size_gb,
            url: candidate.url,
            note,
            fits: true,
            recommended: false,
            moe: candidate.moe,
            active: candidate.active,
            tool_support: true,
        });
    }

    if families.is_empty() {
        return Err("Hugging Face не вернул подходящих GGUF".to_string());
    }

    let mut suggestions: Vec<ModelSuggestion> = Vec::new();
    for (_, mut models) in families {
        models.sort_by(|a, b| b.size_gb.total_cmp(&a.size_gb));
        let Some(best) = models.first().cloned() else {
            continue;
        };
        let best_size = best.size_gb;
        suggestions.push(best);
        // Keep a faster alternative only when it is a real step down, not a
        // toy model next to a 30B recommendation.
        if let Some(alt) = models
            .iter()
            .find(|model| model.size_gb < best_size * 0.96 && model.size_gb >= (best_size * 0.6).max(3.0))
        {
            suggestions.push(alt.clone());
        }
    }

    suggestions.sort_by(|a, b| b.size_gb.total_cmp(&a.size_gb));
    let best_dense = suggestions.iter().find(|model| !model.moe).map(|model| model.id.clone());
    let best_moe = suggestions.iter().find(|model| model.moe).map(|model| model.id.clone());
    for model in suggestions.iter_mut() {
        model.recommended = Some(&model.id) == best_dense.as_ref() || Some(&model.id) == best_moe.as_ref();
    }
    suggestions.sort_by(|a, b| {
        b.recommended
            .cmp(&a.recommended)
            .then(b.size_gb.total_cmp(&a.size_gb))
    });
    suggestions.truncate(14);
    Ok(suggestions)
}

fn fallback_catalog(hardware: &HardwareInfo) -> Vec<ModelSuggestion> {
    // Keep the same conservative pool as the live search: weights, context and
    // the runtime must all fit into RAM plus VRAM.
    let budget = model_budget(hardware);
    let entries: Vec<(&str, &str, &str, &str, f64, &str, &str, bool, &str)> = vec![
        (
            "qwen2.5-1.5b",
            "Qwen2.5 1.5B Instruct",
            "1.5B",
            "Q4_K_M",
            1.1,
            "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
            "Самый лёгкий вариант: быстро даже на CPU, но сюжет проще.",
            false,
            "",
        ),
        (
            "qwen2.5-3b",
            "Qwen2.5 3B Instruct",
            "3B",
            "Q4_K_M",
            2.0,
            "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf",
            "Компромисс для слабых машин и ноутбуков.",
            false,
            "",
        ),
        (
            "qwen2.5-7b",
            "Qwen2.5 7B Instruct",
            "7B",
            "Q4_K_M",
            4.4,
            "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf",
            "Хороший баланс качества и скорости; нужен GPU или много RAM.",
            false,
            "",
        ),
        (
            "qwen3-8b",
            "Qwen3 8B",
            "8B",
            "Q4_K_M",
            5.1,
            "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
            "Сильнее в диалогах и инструментах, но любит рассуждения — выключи Reasoning.",
            false,
            "",
        ),
        (
            "llama31-8b",
            "Llama 3.1 8B Instruct",
            "8B",
            "Q4_K_M",
            4.6,
            "https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf",
            "Ровная английская проза; русский слабее Qwen.",
            false,
            "",
        ),
        (
            "mistral-nemo-12b",
            "Mistral Nemo 12B Instruct",
            "12B",
            "Q4_K_M",
            7.1,
            "https://huggingface.co/bartowski/Mistral-Nemo-Instruct-2407-GGUF/resolve/main/Mistral-Nemo-Instruct-2407-Q4_K_M.gguf",
            "Богаче язык, требует 8+ ГБ видеопамяти.",
            false,
            "",
        ),
        (
            "qwen2.5-14b",
            "Qwen2.5 14B Instruct",
            "14B",
            "Q4_K_M",
            8.4,
            "https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf",
            "Заметно лучше держит длинную историю; нужна мощная видеокарта.",
            false,
            "",
        ),
        (
            "qwen3-30b-a3b",
            "Qwen3 30B A3B",
            "30B",
            "Q4_K_M",
            17.3,
            "https://huggingface.co/Qwen/Qwen3-30B-A3B-GGUF/resolve/main/Qwen3-30B-A3B-Q4_K_M.gguf",
            "MoE: 3B активных параметров. Сильная модель для 16+ ГБ RAM/VRAM; выключи Reasoning.",
            true,
            "3B",
        ),
        (
            "deepseek-v2-lite",
            "DeepSeek V2 Lite Chat",
            "16B",
            "Q4_K_M",
            9.7,
            "https://huggingface.co/mradermacher/DeepSeek-V2-Lite-Chat-GGUF/resolve/main/DeepSeek-V2-Lite-Chat.Q4_K_M.gguf",
            "MoE: 2.4B активных параметров, хороший русский; эксперты можно держать в RAM.",
            true,
            "2.4B",
        ),
        (
            "mixtral-8x7b",
            "Mixtral 8x7B Instruct",
            "47B",
            "Q4_K_M",
            24.6,
            "https://huggingface.co/TheBloke/Mixtral-8x7B-Instruct-v0.1-GGUF/resolve/main/mixtral-8x7b-instruct-v0.1.Q4_K_M.gguf",
            "MoE: 47B параметров при 13B активных. Нужно много RAM; часть экспертов уйдёт в память.",
            true,
            "13B",
        ),
    ];

    let mut models: Vec<ModelSuggestion> = entries
        .into_iter()
        .filter(|(_, _, _, _, size_gb, _, _, _, _)| *size_gb + 2.5 <= budget)
        .map(
            |(id, name, params, quant, size_gb, url, note, moe, active)| ModelSuggestion {
                id: id.to_string(),
                name: name.to_string(),
                params: params.to_string(),
                quant: quant.to_string(),
                size_gb,
                url: url.to_string(),
                note: note.to_string(),
                fits: true,
                recommended: false,
                moe,
                active: active.to_string(),
                tool_support: true,
            },
        )
        .collect();
    models.sort_by(|a, b| b.size_gb.total_cmp(&a.size_gb));
    if let Some(best_dense) = models.iter().find(|model| !model.moe).map(|model| model.id.clone()) {
        for model in models.iter_mut() {
            model.recommended = model.id == best_dense;
        }
    } else if let Some(first) = models.first_mut() {
        first.recommended = true;
    }
    models
}

#[tauri::command]
pub async fn model_download(
    app: AppHandle,
    url: String,
    file_name: String,
) -> Result<LocalModel, String> {
    let safe: String = file_name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    if !safe.to_lowercase().ends_with(".gguf") {
        return Err("Модель должна быть файлом .gguf".to_string());
    }
    let directory = models_dir(&app)?;
    let path = directory.join(&safe);
    let partial = directory.join(format!("{safe}.part"));
    download(&app, "model", &safe, &url, &partial).await?;
    let _ = std::fs::remove_file(&path);
    std::fs::rename(&partial, &path).map_err(|error| error.to_string())?;
    let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    Ok(LocalModel {
        file: safe,
        path: path.to_string_lossy().to_string(),
        size_gb: (size as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
    })
}

#[tauri::command]
pub fn model_list(app: AppHandle) -> Vec<LocalModel> {
    let Ok(directory) = models_dir(&app) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut models: Vec<LocalModel> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("gguf") {
                return None;
            }
            let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            Some(LocalModel {
                file: path.file_name()?.to_string_lossy().to_string(),
                path: path.to_string_lossy().to_string(),
                size_gb: (size as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
            })
        })
        .collect();
    models.sort_by(|a, b| a.file.cmp(&b.file));
    models
}

#[tauri::command]
pub async fn model_delete(app: AppHandle, file: String) -> Result<(), String> {
    let path = models_dir(&app)?.join(file);
    tauri::async_runtime::spawn_blocking(move || {
        if path.exists() {
            std::fs::remove_file(path).map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Удаление модели: {error}"))?
}

fn port_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn engine_start(
    app: AppHandle,
    engine: String,
    model_path: String,
    port: u16,
    context: u32,
    gpu_layers: i32,
    cpu_moe: Option<String>,
    cpu_moe_layers: Option<u32>,
    tensor_split: Option<String>,
    flash_attn: Option<bool>,
    kv_offload: Option<bool>,
    threads: Option<u32>,
    no_mmap: Option<bool>,
    extra_args: Option<String>,
) -> Result<String, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_server(
            &handle,
            engine,
            model_path,
            port,
            context,
            gpu_layers,
            cpu_moe,
            cpu_moe_layers,
            tensor_split,
            flash_attn,
            kv_offload,
            threads,
            no_mmap,
            extra_args,
        )
    })
    .await
    .map_err(|error| format!("Запуск сервера: {error}"))?
}

#[allow(clippy::too_many_arguments)]
fn start_server(
    app: &AppHandle,
    engine: String,
    model_path: String,
    port: u16,
    context: u32,
    gpu_layers: i32,
    cpu_moe: Option<String>,
    cpu_moe_layers: Option<u32>,
    tensor_split: Option<String>,
    flash_attn: Option<bool>,
    kv_offload: Option<bool>,
    threads: Option<u32>,
    no_mmap: Option<bool>,
    extra_args: Option<String>,
) -> Result<String, String> {
    let state = app.state::<EngineState>();
    let mut guard = state.0.lock().map_err(|_| "Движок занят".to_string())?;
    if let Some(mut running) = guard.take() {
        let _ = running.child.kill();
    }
    if !port_free(port) {
        return Err(format!("Порт {port} занят"));
    }
    let server = engine_server(app, &engine)
        .ok_or_else(|| "Движок не установлен".to_string())?;
    if !Path::new(&model_path).exists() {
        return Err("Файл модели не найден".to_string());
    }

    let log_path = app_dir(app)?.join("llama-server.log");
    let log = File::create(&log_path).map_err(|error| error.to_string())?;
    let log_err = log.try_clone().map_err(|error| error.to_string())?;

    // Every flag below is optional: llama.cpp/i_llama.cpp builds differ, so a
    // user can switch off an option that its build does not understand.
    let mut args: Vec<String> = vec![
        "-m".into(),
        model_path.clone(),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.to_string(),
        "-c".into(),
        context.to_string(),
        "-ngl".into(),
        gpu_layers.to_string(),
        "--jinja".into(),
    ];
    match cpu_moe.as_deref() {
        Some("all") => args.push("--cpu-moe".into()),
        Some("layers") => {
            let layers = cpu_moe_layers.unwrap_or(0);
            if layers > 0 {
                args.push("--n-cpu-moe".into());
                args.push(layers.to_string());
            }
        }
        _ => {}
    }
    if let Some(split) = tensor_split.filter(|value| !value.trim().is_empty()) {
        args.push("--tensor-split".into());
        args.push(split.trim().to_string());
    }
    if flash_attn.unwrap_or(false) {
        args.push("-fa".into());
    }
    if kv_offload == Some(false) {
        args.push("--no-kv-offload".into());
    }
    if let Some(count) = threads.filter(|value| *value > 0) {
        args.push("-t".into());
        args.push(count.to_string());
    }
    if no_mmap.unwrap_or(false) {
        args.push("--no-mmap".into());
    }
    if let Some(extra) = extra_args.filter(|value| !value.trim().is_empty()) {
        args.extend(extra.split_whitespace().map(str::to_string));
    }

    let mut command = Command::new(&server);
    command
        .args(&args)
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Не удалось запустить llama-server: {error}"))?;

    // Wait for the HTTP port: the caller adds the provider right after this and
    // would otherwise hit a dead port for the first few seconds.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    let mut ready = false;
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            ready = true;
            break;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    if !ready {
        let _ = child.kill();
        return Err(format!(
            "llama-server не поднялся за 120 секунд. Лог: {}",
            log_path.display()
        ));
    }

    *guard = Some(EngineHandle {
        child,
        port,
        engine,
        model: model_path,
    });

    Ok(format!("http://127.0.0.1:{port}/v1"))
}

#[tauri::command]
pub fn engine_stop(state: State<'_, EngineState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "Движок занят".to_string())?;
    if let Some(mut running) = guard.take() {
        let _ = running.child.kill();
        let _ = running.child.wait();
    }
    Ok(())
}

#[tauri::command]
pub fn engine_status(state: State<'_, EngineState>) -> Option<BTreeMap<String, String>> {
    let guard = state.0.lock().ok()?;
    let handle = guard.as_ref()?;
    let mut map = BTreeMap::new();
    map.insert("engine".to_string(), handle.engine.clone());
    map.insert("model".to_string(), handle.model.clone());
    map.insert("port".to_string(), handle.port.to_string());
    Some(map)
}

