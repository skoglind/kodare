//! Kodare backend entry point.

/// Kodare's version (semver form of YY.Q.BBBB, e.g. "26.4.307"; T-UI-03, D-153): build/install-local.sh and
/// build/release.sh pass it in `KODARE_VERSION`; other builds have the committed placeholder of Cargo.toml.
pub const KODARE_VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

pub mod activity;
pub mod adf;
pub mod agents;
pub mod aiws;
pub mod app_state;
pub mod changelog;
pub mod claude_cli;
pub mod claude_hooks;
pub mod cli;
pub mod clipboard;
pub mod decisions;
pub mod desktop;
pub mod diagnostics;
pub mod drafts;
pub mod fs;
pub mod git;
pub mod github;
pub mod inbox;
pub mod iso_time;
pub mod jira;
pub mod jira_site;
pub mod json_edit;
pub mod managed;
pub mod nav_guard;
pub mod open_url;
pub mod page;
pub mod proc;
pub mod project;
pub mod project_trust;
pub mod pty;
pub mod search;
pub mod secrets;
pub mod session_end;
pub mod settings;
pub mod statusline;
pub mod statusline_install;
pub mod usage;
pub mod window;
pub mod worklog;

// Moved into the Tauri-free core (T-DEC-01); re-exported so `crate::error`, `crate::persist`, … keep working.
pub use kodare_core::{error, paths, persist, xdg};

use tauri::webview::PageLoadEvent;
use tauri::Manager;

/// Builds and runs the Tauri application.
pub fn run() {
    // Before any thread or child process: the Jira token from the environment is kept and removed (F-M11-S-01).
    secrets::capture_env_token();
    // Panics go to the local diagnostics log too (REQ-DIAG-01).
    diagnostics::install_panic_hook(diagnostics::log());
    // The recorder is shared with the decisions state, which checks provenance records with its key (T-M6-06).
    let activity = activity::Activity::load(paths::config_dir().as_deref());
    let result = tauri::Builder::default()
        // Must be the first plugin: a second instance hands its arguments over and exits before anything else runs.
        .plugin(
            tauri_plugin_single_instance::Builder::new()
                .dbus_id(cli::dbus_id())
                .callback(cli::on_second_instance)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(nav_guard::init())
        .manage(project::registry::Registry::new())
        .manage(app_state::AppStateStore::default())
        .manage(window::CloseCoordinator::default())
        .manage(cli::OpenRequests::default())
        .manage(inbox::InboxHub::default())
        .manage(decisions::notify::DesktopNotes::default())
        .manage(pty::manager::PtyManager::default())
        .manage(search::commands::Searches::default())
        .manage(fs::drop::Drops::default())
        .manage(fs::watch::Watches::default())
        .manage(secrets::Secrets::default())
        .manage(decisions::Decisions::new(activity.clone()))
        .manage(activity)
        .manage(page::PageTokens::default())
        // The rendered HTML view's files (T-M4-12): project-scoped, guarded, read-only.
        .register_asynchronous_uri_scheme_protocol(page::SCHEME, page::handle)
        .setup(|app| {
            // `kodare [dir]` on the first start (AC-M1-21): queued until the frontend listens, ahead of hand-overs
            // that arrived while the app was starting.
            let cwd = std::env::current_dir();
            let first = match &cwd {
                Ok(cwd) => cli::dirs_to_open(std::env::args_os(), cwd),
                Err(e) => {
                    eprintln!("kodare: cannot read the working directory; command-line folders are ignored: {e}");
                    Vec::new()
                }
            };
            // `kodare --decisions [dir]` on the first start (T-M7-06): the Inbox window opens once the main window is up.
            let args: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            if let Ok(cwd) = &cwd {
                cli::forward_inbox(app.handle(), &args, cwd);
            }
            // F-M0-18: read app.json before the (hidden) window is shown, so it opens at the saved geometry. The
            // load notices are kept for the frontend's `app_state_load`.
            let state = app
                .state::<app_state::AppStateStore>()
                .load(paths::config_dir().as_deref())
                .state;
            if let Some(main) = app.get_webview_window(window::MAIN_WINDOW) {
                window::restore(&main, &state.window);
                fs::drop::watch_internal_drags(&main);
            }
            app.state::<cli::OpenRequests>().start(&first);
            // The Decision Inbox window (T-M7-06): asked for on the command line, or open last time with "Open at start".
            inbox::at_start(app.handle());
            // Logout, shutdown, SIGTERM: the close path with a deadline instead of an instant end (S-B5).
            session_end::start(app.handle());
            Ok(())
        })
        .on_window_event(window::on_window_event)
        .on_page_load(|webview, payload| {
            // A project page in the main frame (F-T-M4-12-01): back to Kodare at once.
            let dev = nav_guard::dev_url(webview.app_handle());
            if !nav_guard::is_app(payload.url(), dev.as_ref()) {
                eprintln!("kodare: the main window left Kodare's page; going back");
                let _ = webview.navigate(nav_guard::app_url(webview.app_handle()));
                return;
            }
            // The HTML view's frame gets a white canvas once Kodare's page is in (page::canvas_for).
            let _ = webview.set_background_color(Some(page::canvas_for(payload.event())));
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            // Each window's page has its own decisions channel (T-M7-06): only the loading page's goes.
            webview.state::<decisions::Decisions>().page_loading(webview.label());
            if webview.label() == window::MAIN_WINDOW {
                webview.state::<cli::OpenRequests>().page_loading();
                webview.state::<window::CloseCoordinator>().page_loading();
                webview.state::<fs::drop::Drops>().page_loading();
                webview.state::<fs::watch::Watches>().page_loading();
                webview.state::<inbox::InboxHub>().main_loading();
            }
            if webview.label() == inbox::INBOX_WINDOW {
                webview.state::<inbox::InboxHub>().page_loading();
            }
        })
        // Kodare's commands answer only Kodare's own page (F-T-M4-12-01).
        .invoke_handler(nav_guard::app_only(tauri::generate_handler![
            project::commands::project_open,
            project::commands::project_save,
            project::commands::project_close,
            fs::watch::watch_listen,
            fs::watch::watch_set,
            app_state::app_state_load,
            app_state::app_state_save,
            settings::settings_load,
            settings::settings_set_font_size,
            settings::settings_write_global,
            settings::settings_write_project,
            settings::settings_share_project,
            project::gitignore::project_gitignore_share,
            git::git_status,
            git::git_diff,
            git::git_blame,
            github::github_inbox,
            github::github_pr,
            github::github_reply,
            github::github_resolve,
            activity::activity_read,
            changelog::changelog_read,
            statusline_install::statusline_status,
            usage::usage_read,
            statusline_install::statusline_install,
            statusline_install::statusline_uninstall,
            claude_cli::claude_info,
            claude_cli::claude_test,
            agents::agents_list,
            secrets::jira_token_set,
            secrets::jira_token_delete,
            secrets::jira_token_status,
            jira_site::jira_site_confirm,
            project_trust::project_trust_status,
            project_trust::project_trust_set,
            jira::jira_search,
            jira::jira_test,
            jira::jira_issue,
            jira::jira_transitions,
            jira::jira_transition,
            jira::jira_comment,
            jira::jira_comment_preview,
            window::window_close_listen,
            window::window_close_ready,
            window::window_close_hold,
            window::window_close_cancel,
            window::window_heartbeat,
            cli::cli_listen,
            clipboard::clipboard_read,
            clipboard::clipboard_write,
            pty::commands::pty_spawn,
            pty::commands::pty_write,
            pty::commands::pty_write_binary,
            pty::commands::pty_write_claude,
            pty::commands::pty_resize,
            pty::commands::pty_kill,
            pty::commands::pty_busy,
            pty::commands::pty_cwd,
            pty::commands::pty_status,
            pty::commands::pty_ack,
            fs::commands::fs_list_dir,
            fs::commands::fs_read_file,
            fs::commands::fs_read_image,
            fs::commands::fs_stat,
            fs::commands::fs_write_file,
            fs::commands::fs_create_file,
            fs::commands::fs_create_dir,
            worklog::worklog_ensure,
            aiws::aiws_status,
            aiws::aiws_confirm,
            aiws::aiws_take_ownership,
            aiws::aiws_create,
            aiws::aiws_dismiss_previous,
            aiws::aiws_init_structure,
            decisions::decisions_listen,
            decisions::decisions_list,
            decisions::decision_show,
            fs::commands::fs_backups,
            page::page_token,
            page::page_open_external,
            fs::commands::fs_backup_read,
            drafts::drafts_write,
            drafts::drafts_list,
            drafts::drafts_delete,
            drafts::drafts_clear,
            fs::commands::fs_rename,
            fs::commands::fs_trash,
            fs::commands::fs_move,
            fs::commands::fs_copy,
            fs::commands::fs_duplicate,
            fs::commands::fs_list_files,
            search::commands::search_start,
            search::commands::search_cancel,
            fs::drop::drop_listen,
            fs::drop::drop_discard,
            fs::drop::fs_import_drop,
            fs::reveal::reveal_in_file_manager,
            pty::cd::terminal_cd,
            open_url::open_url,
            diagnostics::diagnostics_log,
            diagnostics::diagnostics_report,
            decisions::answer::decision_answer,
            decisions::answer::decision_commit_proposal,
            decisions::answer::decision_auto_status,
            decisions::answer::decision_auto_set,
            decisions::answer::decision_proposal_pause,
            decisions::answer::decision_proposals_paused,
            decisions::notify::decision_desktop_notify,
            inbox::inbox_open,
            inbox::inbox_sync,
            inbox::inbox_listen,
            inbox::inbox_showing,
            inbox::inbox_options_set,
            inbox::inbox_close,
            inbox::inbox_main_listen,
            inbox::inbox_drafts,
            inbox::inbox_open_file,
        ]))
        .build(tauri::generate_context!())
        .map(|app| {
            app.run(|app, event| {
                // `Drop` does not run when Tauri exits the process, so terminals are ended here (AC-M2-12).
                if let tauri::RunEvent::Exit = event {
                    app.state::<pty::manager::PtyManager>().kill_all();
                }
            })
        });
    if let Err(e) = result {
        // E.g. a second instance whose hand-over to the running one failed (F-T-M1-08-04).
        eprintln!("kodare: {e}");
        std::process::exit(1);
    }
}
