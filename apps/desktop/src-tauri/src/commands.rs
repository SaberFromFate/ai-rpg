use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub version: String,
}

/// Cheap IPC probe: proves the webview ⇄ Rust channel is alive.
#[tauri::command]
pub fn cmd_ping() -> &'static str {
    "pong"
}

#[tauri::command]
pub fn cmd_platform_info(app: AppHandle) -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: app.package_info().version.to_string(),
    }
}

#[tauri::command]
pub fn cmd_open_devtools(app: AppHandle) {
    #[cfg(debug_assertions)]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("main") {
            window.open_devtools();
        }
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = app;
    }
}

/// Rebuilds the native menu for the selected interface language.
///
/// Only macOS gets a native menu: there it lives in the system menu bar.
/// Windows and Linux draw an in-app menu bar instead, because a menu attached
/// to an undecorated window is not rendered by the OS.
#[tauri::command]
pub fn set_menu_language(app: AppHandle, lang: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let menu = crate::menu::build(&app, &lang).map_err(|error| error.to_string())?;
        app.set_menu(menu).map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, lang);
    }
    Ok(())
}
