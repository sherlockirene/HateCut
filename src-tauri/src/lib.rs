pub mod agent;
mod audio;
pub mod components;
mod desktop;
mod distribution;
mod editing;
mod github;
pub mod live;
pub mod manuscript;
pub mod media;
pub mod perf;
mod project;
#[cfg(hatecut_reference_gui_check)]
mod reference_gui_check;
pub mod remote;
mod speech;
mod startup;
pub mod storage;
#[cfg(feature = "editor-test-timing")]
mod test_timing;
pub mod timeline;
pub mod updates;
pub mod wave;
pub use audio::{pcm_cache, playback};
use desktop::{live_commands, mkv_upload, multitrack_commands, project_commands};
use tauri::Manager;

/// Background console tools only. Keep each caller's stdio and lifecycle policy.
pub(crate) fn background_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let command = std::process::Command::new(program);
    #[cfg(windows)]
    let command = {
        use std::os::windows::process::CommandExt;
        let mut command = command;
        command.creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0);
        command
    };
    command
}

/// Display name shared by the desktop and CLI. Not a storage or executable ID.
pub fn product_name() -> String {
    #[derive(serde::Deserialize)]
    struct Product {
        #[serde(rename = "productName")]
        name: String,
    }
    serde_json::from_str::<Product>(include_str!("../tauri.conf.json"))
        .expect("Tauri config")
        .name
}

pub fn run() {
    use startup::{Step, mark};
    startup::begin();
    let builder = tauri::Builder::default()
        .append_invoke_initialization_script(
            ";try{performance.mark('podcast-document-start')}catch{};",
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("startup")
                .on_navigation(|web, url| startup::navigation(web.label() == "main", url))
                .on_window_ready(|window| {
                    if window.label() == "main" {
                        mark(Step::Window);
                    }
                })
                .on_webview_ready(|web| {
                    if web.label() == "main" {
                        mark(Step::WebView);
                    }
                })
                .build(),
        )
        .on_page_load(|web, payload| {
            if web.label() == "main" {
                use tauri::webview::PageLoadEvent;
                mark(match payload.event() {
                    PageLoadEvent::Started => Step::Navigation,
                    PageLoadEvent::Finished => Step::Loaded,
                });
                #[cfg(hatecut_reference_gui_check)]
                if payload.event() == PageLoadEvent::Finished
                    && payload.url().scheme() == "tauri"
                    && payload.url().host_str() == Some("localhost")
                {
                    reference_gui_check::start(web);
                }
            }
        })
        .manage(agent::Windows::default())
        .manage(agent::foreground::FocusHistory::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(false)) {
                window
                    .state::<agent::foreground::FocusHistory>()
                    .left_window();
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                project::background::close_window(window.label());
                let _ = window.state::<agent::Windows>().set(window.label(), None);
            }
        })
        .manage(project_commands::PendingProject::default())
        .setup(|app| {
            if distribution::REFERENCE && app.config().identifier != distribution::BUNDLE {
                return Err("reference preview must use a separate app bundle".into());
            }
            mark(Step::Setup);
            #[cfg(all(target_os = "macos", debug_assertions))]
            agent::demo::install();
            for arg in std::env::args_os().skip(1) {
                project_commands::open_event(app.handle(), arg.into());
            }
            agent::foreground::observe(app.handle().clone());
            mark(Step::Configured);
            Ok(())
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            let mut focus = args.len() <= 1;
            for arg in args.into_iter().skip(1) {
                let path = std::path::PathBuf::from(arg);
                focus |= !agent::speech_handoff::is_request(&path);
                project_commands::open_event(app, path);
            }
            if focus && let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_updater::Builder::new()
                .pubkey(updates::public_key())
                .build(),
        )
        .manage(updates::Pending::default())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(mkv_upload::Uploads::default())
        .manage(remote::Sharing::default())
        .manage(playback::Transport::default())
        .invoke_handler(tauri::generate_handler![
            remote::remote_addresses,
            components::cloudflare::cloudflare_component,
            components::cloudflare::cloudflare_progress,
            remote::remote_start,
            remote::remote_stop,
            remote::devices::remote_device,
            remote::remote_status,
            remote::lease::remote_lease,
            #[cfg(all(target_os = "macos", debug_assertions))]
            agent::demo::demo_bind,
            #[cfg(all(target_os = "macos", debug_assertions))]
            agent::demo::demo_reply,
            #[cfg(all(target_os = "macos", debug_assertions))]
            agent::demo::demo_release,
            startup::startup_clock,
            #[cfg(feature = "intel-artifact-preview")]
            startup::intel_artifact_home_ready,
            startup::copy_startup,
            storage::storage_action,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            components::component_action,
            distribution::open_reference_model_link,
            #[cfg(hatecut_reference_gui_check)]
            reference_gui_check::reference_gui_receipt,
            desktop::snapshot_commands::project_snapshot,
            desktop::suggestion_commands::edit_suggestions,
            desktop::suggestion_commands::suggestion_audio,
            desktop::agent_commands::active_project,
            desktop::agent_commands::project_cli_activity,
            desktop::agent_commands::codex_foreground,
            desktop::agent_commands::codex_updates,
            desktop::agent_commands::codex_follow,
            desktop::agent_commands::connect_codex,
            desktop::agent_commands::prepare_codex_integration,
            desktop::agent_commands::codex_skill_status,
            desktop::agent_commands::codex_integration_status,
            desktop::agent_commands::open_codex_skill,
            desktop::agent_commands::restore_codex_skill,
            desktop::agent_commands::copy_codex_handoff,
            desktop::agent_commands::agent_debug_files,
            desktop::agent_commands::agent_debug_action,
            desktop::agent_commands::speech_performance,
            live_commands::live_action,
            project_commands::project_take_open,
            project_commands::project_take_prepared,
            project_commands::project_report_prepared,
            project_commands::project_start_prepared,
            project_commands::project_audio,
            project_commands::project_probe,
            project_commands::project_files,
            project_commands::project_cache_budget,
            project_commands::project_save_as,
            project_commands::project_create_in,
            project_commands::intro_demo_available,
            project_commands::intro_demo_create,
            project_commands::project_retain_playback,
            project_commands::project_ingest,
            project_commands::project_relink,
            project_commands::project_reveal,
            project_commands::project_delete_preview,
            project_commands::project_delete,
            project_commands::project_package,
            project_commands::project_rename,
            mkv_upload::mkv_start,
            mkv_upload::mkv_chunk,
            mkv_upload::mkv_finish,
            mkv_upload::mkv_cancel,
            multitrack_commands::multitrack_open,
            #[cfg(feature = "editor-test-timing")]
            multitrack_commands::project_test_timing,
            desktop::speech_commands::speech_action,
            desktop::speech_commands::speech_run,
            multitrack_commands::multitrack_assets,
            multitrack_commands::multitrack_add,
            multitrack_commands::multitrack_import,
            multitrack_commands::multitrack_set_primary,
            multitrack_commands::multitrack_document,
            multitrack_commands::multitrack_import_srt,
            multitrack_commands::multitrack_add_mark,
            multitrack_commands::multitrack_set_structure,
            multitrack_commands::multitrack_preview,
            multitrack_commands::multitrack_waveform,
            multitrack_commands::multitrack_create_from_media,
            multitrack_commands::wave_info,
            multitrack_commands::wave_edit,
            multitrack_commands::timeline_read,
            multitrack_commands::timeline_document,
            multitrack_commands::timeline_changes,
            multitrack_commands::timeline_operation,
            multitrack_commands::timeline_gap_review,
            multitrack_commands::timeline_gap_preview,
            multitrack_commands::timeline_deleted_audio,
            multitrack_commands::timeline_deleted_audition,
            multitrack_commands::timeline_cut_audio,
            multitrack_commands::timeline_cut_audition,
            multitrack_commands::timeline_edit,
            multitrack_commands::prepare_text_delete,
            multitrack_commands::apply_text_delete,
            multitrack_commands::timeline_history,
            multitrack_commands::timeline_compose,
            multitrack_commands::timeline_locate,
            multitrack_commands::timeline_export,
            multitrack_commands::wave_play_start,
            multitrack_commands::wave_play_status,
            multitrack_commands::wave_play_stop,
            multitrack_commands::wave_prepare,
            multitrack_commands::wave_cache_read,
            multitrack_commands::wave_clear_cache,
            multitrack_commands::wave_preview,
            multitrack_commands::wave_export,
            multitrack_commands::multitrack_read_input
        ]);
    #[allow(unused_mut)]
    let mut context = startup::instrument(tauri::generate_context!());
    #[cfg(all(target_os = "macos", feature = "startup-diagnostics"))]
    let mut trial = startup::order::Plan::prepare(&mut context);
    let app = builder
        .build(context)
        .expect("failed to start the podcast desktop application");
    mark(Step::Built);
    app.run(move |_app, event| {
        if matches!(event, tauri::RunEvent::Ready) {
            mark(Step::Ready);
            #[cfg(feature = "startup-diagnostics")]
            startup::observe(_app.clone());
        }
        #[cfg(all(target_os = "macos", feature = "startup-diagnostics"))]
        trial.event(_app, &event);
        #[cfg(all(target_os = "macos", debug_assertions))]
        if matches!(&event, tauri::RunEvent::Exit) {
            agent::demo::release();
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    project_commands::open_event(_app, path);
                }
            }
        }
    });
}
