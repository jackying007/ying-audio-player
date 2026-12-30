#[cfg(any(target_os = "windows", target_os = "macos", target_os = "android"))]
mod installer;

#[tauri::command]
fn build_info(app: tauri::AppHandle) -> serde_json::Value {
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "target": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
    })
}

pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let builder = tauri::plugin::Builder::new("app-update");
    #[cfg(target_os = "macos")]
    let builder = builder.on_event(|_, event| {
        if let tauri::RunEvent::Exit = event {
            installer::macos::relaunch();
        }
    });
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "android"))]
    let builder = {
        use tauri::Manager;
        builder
            .setup(|app, _| {
                app.manage(installer::Updates::default());
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(dir) = installer::update_dir(&app) {
                        installer::cleanup(&dir);
                    }
                });
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                #![plugin(app_update)]
                build_info,
                installer::download,
                installer::cancel,
                installer::install
            ])
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "android")))]
    let builder =
        builder.invoke_handler(tauri::generate_handler![#![plugin(app_update)] build_info]);
    builder.build()
}
