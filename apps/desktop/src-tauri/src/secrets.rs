//! API keys live in the OS keychain, never in the webview storage or on disk
//! in plain text: Windows Credential Manager, macOS Keychain, libsecret on Linux.

const SERVICE: &str = "com.airpg.desktop.providers";

fn entry(provider_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, provider_id).map_err(|error| format!("Хранилище ключей: {error}"))
}

#[tauri::command]
pub fn secret_set(provider_id: String, secret: String) -> Result<(), String> {
    entry(&provider_id)?
        .set_password(&secret)
        .map_err(|error| format!("Хранилище ключей: {error}"))
}

#[tauri::command]
pub fn secret_get(provider_id: String) -> Result<Option<String>, String> {
    match entry(&provider_id)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("Хранилище ключей: {error}")),
    }
}

#[tauri::command]
pub fn secret_delete(provider_id: String) -> Result<(), String> {
    match entry(&provider_id)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("Хранилище ключей: {error}")),
    }
}
