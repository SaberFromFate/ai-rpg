//! API keys live in the OS keychain on desktop: Windows Credential Manager,
//! macOS Keychain, libsecret on Linux. Android has no keychain API usable from
//! a plain Rust crate, so there keys go into a private app-data file (0600)
//! instead of never being stored.

use tauri::{AppHandle, Manager};

const SERVICE: &str = "com.airpg.desktop.providers";

#[cfg(desktop)]
fn entry(provider_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, provider_id).map_err(|error| format!("Хранилище ключей: {error}"))
}

fn secret_path(app: &AppHandle, provider_id: &str) -> Result<std::path::PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Папка данных: {error}"))?
        .join("secrets");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let safe: String = provider_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    Ok(directory.join(format!("{safe}.key")))
}

fn file_get(app: &AppHandle, provider_id: &str) -> Option<String> {
    let path = secret_path(app, provider_id).ok()?;
    std::fs::read_to_string(path).ok()
}

fn file_set(app: &AppHandle, provider_id: &str, secret: &str) -> Result<(), String> {
    let path = secret_path(app, provider_id)?;
    std::fs::write(&path, secret).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn file_delete(app: &AppHandle, provider_id: &str) -> Result<(), String> {
    let path = secret_path(app, provider_id)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn secret_set(app: AppHandle, provider_id: String, secret: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        match entry(&provider_id)?.set_password(&secret) {
            Ok(()) => return Ok(()),
            // Headless Linux without a secret-service daemon: keep working with
            // a private file rather than refusing to save the key.
            Err(_) => return file_set(&app, &provider_id, &secret),
        }
    }
    #[cfg(not(desktop))]
    {
        file_set(&app, &provider_id, &secret)
    }
}

#[tauri::command]
pub fn secret_get(app: AppHandle, provider_id: String) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        match entry(&provider_id)?.get_password() {
            Ok(value) => return Ok(Some(value)),
            Err(keyring::Error::NoEntry) => {}
            Err(_) => {}
        }
    }
    Ok(file_get(&app, &provider_id))
}

#[tauri::command]
pub fn secret_delete(app: AppHandle, provider_id: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        match entry(&provider_id)?.delete_credential() {
            Ok(()) => {}
            Err(keyring::Error::NoEntry) => {}
            Err(_) => {}
        }
    }
    file_delete(&app, &provider_id)
}
