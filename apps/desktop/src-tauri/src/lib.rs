mod books;
mod commands;
mod engine;
#[cfg(target_os = "macos")]
mod menu;
mod providers;
mod secrets;
mod store;

use tauri::Emitter;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        );

    // Desktop-only plugins: single-instance, window-state and auto-update do
    // not exist on Android.
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    builder
        .setup(|app| {
            let database = store::open(app.handle())
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            app.manage(store::Db(std::sync::Mutex::new(database)));
            app.manage(engine::EngineState(std::sync::Mutex::new(None)));
            app.manage(engine::DownloadState::new());
            app.manage(providers::ChatState::new());

            // macOS: native menu in the system menu bar. Other platforms use the
            // in-app menu bar component, so no native menu is attached there.
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                let main_menu = menu::build(&handle, "ru")?;
                app.set_menu(main_menu)?;
            }

            // Native menus only exist on desktop; Android has no menu bar.
            #[cfg(desktop)]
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
            providers::provider_cancel,
            providers::provider_probe_tools,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            store::library_snapshot,
            store::book_import,
            store::book_detail,
            store::book_chapter,
            store::book_scene,
            store::book_merge,
            store::book_delete,
            store::book_progress,
            store::book_profile_get,
            store::book_profile_set,
            store::book_profile_delete,
            store::book_characters,
            store::campaign_create,
            store::campaign_duplicate,
            store::campaign_restart,
            store::campaign_detail,
            store::campaign_save,
            store::campaign_opening_set,
            store::campaign_meta_update,
            store::campaign_delete,
            store::turn_append,
            store::turn_delete_last,
            store::campaign_rewind,
            engine::hardware_info,
            engine::engine_install,
            engine::engine_info,
            engine::engine_update_info,
            engine::engine_delete,
            engine::engine_start,
            engine::engine_stop,
            engine::engine_status,
            engine::model_catalog,
            engine::model_search,
            engine::model_plan,
            engine::model_download,
            engine::download_cancel,
            engine::model_list,
            engine::model_delete
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // The local llama-server is a child process; without this hook it
            // survives the window and keeps the model in memory.
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<engine::EngineState>() {
                    engine::stop_server(&state);
                }
            }
        });
}
