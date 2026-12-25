fn main() {
    let attributes = tauri_build::Attributes::new()
        .plugin(
            "local-audio",
            tauri_build::InlinedPlugin::new().commands(&[
                "list_folders",
                "import_folder",
                "list_audios",
                "get_cover",
                "refresh_folder",
                "remove_folder",
                "pick_folder",
                "read_audio",
                "read_lyrics",
                "codex_status",
                "codex_login",
                "annotation_target",
                "generate_annotation",
                "save_annotation",
            ]),
        )
        .plugin(
            "network-cache",
            tauri_build::InlinedPlugin::new().commands(&[
                "read_cache",
                "save_cache",
                "begin_cache_write",
                "write_cache_chunk",
                "finish_cache_write",
                "abort_cache_write",
            ]),
        )
        .plugin(
            "native-playback",
            tauri_build::InlinedPlugin::new().commands(&["control", "load_cover"]),
        );
    tauri_build::try_build(attributes).expect("failed to build Tauri application");
}
