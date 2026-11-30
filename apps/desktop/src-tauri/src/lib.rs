mod commands;
#[cfg(target_os = "macos")]
mod menu;
mod providers;
mod secrets;

use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second launch focuses the running window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .setup(|app| {
            // macOS: native menu in the system menu bar. Other platforms use the
            // in-app menu bar component, so no native menu is attached there.
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                let main_menu = menu::build(&handle, "ru")?;
                app.set_menu(main_menu)?;
            }

            app.on_menu_event(|app, event| {
                let id = event.id().0.clone();

                if id == "devtools" {
                    #[cfg(debug_assertions)]
                    {
                        use tauri::Manager;
                        if let Some(window) = app.get_webview_window("main") {
                            window.open_devtools();
                        }
                    }
                    return;
                }

                let _ = app.emit("menu-action", id);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::cmd_ping,
            commands::cmd_platform_info,
            commands::cmd_open_devtools,
            commands::set_menu_language,
            providers::provider_list_models,
            providers::provider_chat,
            providers::provider_probe_tools,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
