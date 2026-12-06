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
pub mod appearance;
pub mod changelog;
pub mod child_env;
pub mod claude_cli;
pub mod claude_hooks;
pub mod claude_theme;
pub mod cli;
pub mod clipboard;
pub mod crash;
pub mod decisions;
pub mod diagnostics;
pub mod documents_window;
pub mod drafts;
pub mod fs;
pub mod git;
pub mod github;
pub mod github_repos;
pub mod handover;
pub mod identity;
pub mod inbox;
pub mod iso_time;
pub mod jira;
pub mod jira_site;
pub mod json_edit;
pub mod managed;
pub mod nav_guard;
pub mod open_url;
pub mod os_bytes;
pub mod page;
pub mod platform;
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
pub mod tasks;
pub mod tasks_window;
pub mod terminal_gate;
/// The E2E build's switches (D-263): never in a release.
#[cfg(feature = "test-support")]
pub mod test_support;
pub mod update_check;
pub mod usage;
pub mod window;
pub mod worklog;
pub mod worktrees;

/// `p`, a `/`-rooted path of a unit test, absolute on this platform: as it is on Unix; on drive `C:` on Windows, where
/// a path without a drive is not absolute and Kodare ignores it as it would a relative one (TASK-000132).
#[cfg(test)]
pub(crate) fn test_abs(p: &str) -> std::path::PathBuf {
    if cfg!(windows) {
        format!("C:{p}").into()
    } else {
        p.into()
    }
}

// Moved into the Tauri-free core (T-DEC-01); re-exported so `crate::error`, `crate::persist`, … keep working.
pub use kodare_core::{error, paths, persist, xdg};

use std::path::Path;
use tauri::webview::PageLoadEvent;
use tauri::Manager;

/// Builds and runs the Tauri application.
pub fn run() {
    // The window's application id on the desktop (TASK-000043), before GTK starts (a hand-over's dialog, Tauri).
    platform::app_id::set(identity::APP_ID);
    // Before any thread or child process: the Jira token from the environment is kept and removed (F-M11-S-01).
    secrets::capture_env_token();
    // The E2E build's fake Jira (D-264), read and removed as early.
    #[cfg(feature = "test-support")]
    test_support::capture_env();
    // Also before any thread, and before the first web view: WebKit's web-process sandbox (T-INV-29, SEC-10).
    platform::web_sandbox::enable();
    // Likewise: the rendering workaround the user asked for (`rendering.safe`, `--safe-rendering`; T-INV-72, D-279).
    platform::rendering::enable();
    // The desktop's activation token: kept for the hand-over or the first window, and out of the children's
    // environment (TASK-000056).
    platform::activation::capture_env();
    // In a Flatpak: the runtime folders shared with the host, which Flatpak creates 0755, are private again before the
    // hooks, the usage snapshot and the backups check them (TASK-000045).
    #[cfg(unix)]
    if xdg::flatpak() {
        if let Some(runtime) = platform::runtime_dir() {
            xdg::tighten_runtime_shares(&runtime);
        }
    }
    // A Kodare already runs: hand this start over with a time limit, or ask when it does not respond (STAB-22).
    // A release build hands over to a running Kodare of the old identity too (TASK-000043).
    let handed_over = handover::hand_over(&cli::dbus_id()) == handover::Outcome::HandedOver
        || cli::legacy_dbus_id()
            .is_some_and(|old| handover::hand_over(old) == handover::Outcome::HandedOver);
    if handed_over {
        if platform::rendering::switch_given(&std::env::args_os().collect::<Vec<_>>()) {
            eprintln!(
                "kodare: {} applies when Kodare starts; the running Kodare keeps its rendering (quit it first)",
                platform::rendering::SWITCH
            );
        }
        std::process::exit(0);
    }
    // The second guard: two processes of one build never share their state files (STAB-13).
    if let Some(dir) = paths::config_dir() {
        if let Err(why) = handover::hold_instance_lock(&dir, &cli::dbus_id()) {
            handover::tell_already_running(&why);
            std::process::exit(1);
        }
        // Nor beside a Kodare of the old identity that could not be reached (TASK-000043).
        if cli::legacy_dbus_id().is_some_and(|old| handover::instance_lock_held(&dir, old)) {
            handover::tell_already_running(
                "An older Kodare is running for this user, and this start could not reach it (no D-Bus session \
                 bus?). Quit it first.",
            );
            std::process::exit(1);
        }
    }
    // macOS: the login shell's PATH and a UTF-8 LANG for an app started from the Finder (TASK-000023), before Tauri's
    // threads; after the hand-over, which needs neither.
    #[cfg(target_os = "macos")]
    platform::login_env::adopt();
    // Panics go to the local diagnostics log too (REQ-DIAG-01).
    diagnostics::install_panic_hook(diagnostics::log());
    // The config folder and its files are private (SEC-09): what older versions left 755 / 644 is tightened once.
    if let Some(dir) = paths::config_dir() {
        paths::tighten_config_dir(&dir);
    }
    // Temporary files a crash left in Kodare's own config and state folders (BL-12): those older than a day go.
    let state_dir =
        crash::Marker::system("").and_then(|m| m.path().parent().map(Path::to_path_buf));
    for dir in [paths::config_dir(), state_dir].into_iter().flatten() {
        kodare_core::persist::remove_stale_temps(&dir, std::time::Duration::from_secs(24 * 3600));
    }
    // The recorder is shared with the decisions state, which checks provenance records with its key (T-M6-06).
    let activity = activity::Activity::load(paths::config_dir().as_deref());
    // The theme (T-THEME-c): the setting, and the desktop's preference when it follows the system (asked before the
    // first window is built, so it starts in the right palette).
    let appearance = appearance::Appearance::start(paths::config_dir().as_deref());
    let builder = tauri::Builder::default();
    // Must be the first plugin: a second instance hands its arguments over and exits before anything else runs. On
    // macOS the hand-over is Kodare's own socket, one per build ([`platform::instance::listen`] in `setup`;
    // TASK-000122): the plugin's would be one per bundle identifier. Windows likewise (TASK-000132): Kodare's own named
    // pipe, so a second start hands over with the time limit and the "not responding" dialog of [`handover`].
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(
        tauri_plugin_single_instance::Builder::new()
            .dbus_id(cli::dbus_id())
            .callback(cli::on_second_instance)
            .build(),
    );
    // macOS (TASK-000122): Kodare's own menu bar (no Cmd+W "Close Window"), and the web content process's end, which
    // WKWebView reports only to the navigation delegate (Tauri passes it on here).
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(platform::application::menu)
        .on_web_content_process_terminate(|webview| {
            platform::webview::web_process_terminated(webview.label())
        });
    let result = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(nav_guard::init())
        .manage(project::registry::Registry::new(paths::config_dir()))
        .manage(app_state::AppStateStore::default())
        .manage(window::CloseCoordinator::default())
        .manage(crash::RunState::default())
        .manage(cli::OpenRequests::default())
        .manage(inbox::InboxHub::default())
        .manage(tasks_window::TasksWindowHub::default())
        .manage(documents_window::DocumentsWindowHub::default())
        .manage(decisions::notify::DesktopNotes::default())
        .manage(pty::manager::PtyManager::default())
        .manage(terminal_gate::TerminalGate::default())
        .manage(search::commands::Searches::default())
        .manage(fs::drop::Drops::default())
        .manage(fs::watch::Watches::default())
        .manage(secrets::Secrets::default())
        .manage(decisions::Decisions::new(activity.clone()))
        .manage(tasks::Tasks::default())
        .manage(activity)
        .manage(page::PageTokens::default())
        .manage(appearance)
        // The rendered HTML view's files (T-M4-12): project-scoped, guarded, read-only.
        .register_asynchronous_uri_scheme_protocol(page::SCHEME, page::handle)
        .setup(|app| {
            // TASK-000043: the first start with the new app id takes the web view's data along, before the first web
            // view opens it.
            move_web_data(app.handle());
            // Windows (TASK-000132): the backups' runtime folder is not emptied at logout or reboot, so each start
            // removes the backups older than two weeks (in the background: it only reads and removes files).
            #[cfg(windows)]
            std::thread::spawn(|| {
                let removed = fs::backup::Store::system()
                    .prune_older_than(fs::backup::MAX_AGE, std::time::SystemTime::now());
                if let (true, Some(log)) = (removed > 0, diagnostics::log()) {
                    let _ = log.append("startup", &format!("removed {removed} backups older than two weeks"));
                }
            });
            // T-THEME-c: the main window is built here (`create: false` in tauri.conf.json), in the effective theme:
            // its canvas, GTK theme and an initialization script setting `<html data-theme>` before the page paints.
            build_main_window(app)?;
            let appearance = app.state::<appearance::Appearance>().inner().clone();
            appearance.attach(app.handle().clone());
            // T-THEME-d (DEC-000017 `claude_theme`): Claude Code's own theme follows each change
            // (`claude.followTheme`).
            let following = appearance.clone();
            appearance.on_change(move |_| claude_theme::theme_changed(following.clone()));
            app.state::<fs::watch::Watches>()
                .on_global_settings(move || {
                    appearance.reload_settings(paths::config_dir().as_deref());
                });
            // `kodare [dir]` on the first start (AC-M1-21): queued until the frontend listens, ahead of hand-overs
            // that arrived while the app was starting.
            let cwd = std::env::current_dir();
            let first = match &cwd {
                Ok(cwd) => cli::dirs_to_open(std::env::args_os(), cwd),
                Err(e) => {
                    crate::diag_warn!("startup", "kodare: cannot read the working directory; command-line folders are ignored: {e}");
                    Vec::new()
                }
            };
            // `kodare --decisions [dir]` on the first start (T-M7-06): the Inbox window opens once the main window is up.
            let args: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            if let Ok(cwd) = &cwd {
                cli::forward_inbox(app.handle(), &args, cwd);
                // `kodare --tasks [dir]` likewise (T-TASK-e): the Tasks window.
                cli::forward_tasks_window(app.handle(), &args, cwd);
                // `kodare --documents` likewise (TASK-000090): the Documents window.
                cli::forward_documents_window(app.handle(), &args);
            }
            // F-M0-18: read app.json before the (hidden) window is shown, so it opens at the saved geometry. The
            // load notices are kept for the frontend's `app_state_load`.
            let state = app
                .state::<app_state::AppStateStore>()
                .load(paths::config_dir().as_deref())
                .state;
            // The running marker (T-INV-16, STAB-03): a previous run that did not close properly is logged here and
            // told to the page (`run_status`).
            let previous = app
                .state::<crash::RunState>()
                .start(crash::Marker::system(&cli::dbus_id()));
            if let (Some(p), Some(log)) = (&previous, diagnostics::log()) {
                let _ = log.append("start", &crash::describe_previous(p));
            }
            // T-INV-11 (SEC-07): the folders open or recent before this version count as known (once, before the
            // frontend saves a folder opened behind the terminal gate).
            if let Some(dir) = paths::config_dir() {
                let roots = state.projects.iter().chain(&state.recent).map(String::as_str);
                if let Err(e) = terminal_gate::seed(&dir, roots) {
                    crate::diag_warn!("startup", "kodare: could not record the known folders: {e}");
                }
            }
            if let Some(main) = app.get_webview_window(window::MAIN_WINDOW) {
                window::restore(&main, &state.window);
                // Started by a launcher: its token raises the window once it is shown (GTK 3 on Wayland uses a token
                // only when a window is presented; TASK-000056).
                if let Some(token) = platform::activation::take_launch_token() {
                    if let Err(e) = platform::activation::present(&main, &token) {
                        crate::diag_warn!("startup", "kodare: could not raise the window: {e}");
                    }
                }
                fs::drop::watch_internal_drags(&main);
                // A crash of the page's web process reloads it; a hang is logged (T-INV-16).
                crash::watch_page(&main);
            }
            app.state::<cli::OpenRequests>().start(&first);
            // The Decision Inbox window (T-M7-06): asked for on the command line, or open last time with "Open at start".
            inbox::at_start(app.handle());
            // The Tasks window (T-TASK-e), likewise.
            tasks_window::at_start(app.handle());
            // The Documents window (TASK-000090), likewise.
            documents_window::at_start(app.handle());
            // Logout, shutdown, SIGTERM: the close path with a deadline instead of an instant end (S-B5).
            session_end::start(app.handle());
            // macOS (TASK-000122): Cmd+Q, the Dock's Quit and a logout through the close handshake; later starts of
            // this build hand over through Kodare's own socket.
            #[cfg(target_os = "macos")]
            {
                if let Err(e) = platform::application::watch_quit(app.handle()) {
                    crate::diag_warn!("startup", "kodare: Quit (Cmd+Q) will not ask before closing: {e}");
                }
            }
            // macOS and Windows (TASK-000122, TASK-000132): later starts of this build hand over through Kodare's own
            // socket or named pipe.
            #[cfg(any(target_os = "macos", windows))]
            {
                if let Err(e) = platform::instance::listen(app.handle(), &cli::dbus_id()) {
                    crate::diag_warn!("startup", "kodare: a second start cannot hand over to this Kodare: {e}");
                }
            }
            Ok(())
        })
        .on_window_event(window::on_window_event)
        .on_page_load(|webview, payload| {
            // A project page in the main frame (F-T-M4-12-01): back to Kodare at once.
            let dev = nav_guard::dev_url(webview.app_handle());
            if !nav_guard::is_app(payload.url(), dev.as_ref()) {
                crate::diag_warn!("startup", "kodare: the main window left Kodare's page; going back");
                let _ = webview.navigate(nav_guard::app_url(webview.app_handle()));
                return;
            }
            // The HTML view's frame gets a white canvas once Kodare's page is in (page::canvas_for); while it loads,
            // the theme's --bg (T-THEME-c).
            let theme = appearance::current(webview);
            let _ = webview.set_background_color(Some(page::canvas_for(payload.event(), theme)));
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            webview.state::<appearance::Appearance>().page_loading(webview.label());
            // T-INV-73: `appearance.zoom` in every window, a new one too.
            let _ = webview.set_zoom(webview.state::<appearance::Appearance>().zoom_factor());
            // Each window's page has its own decisions channel (T-M7-06): only the loading page's goes.
            webview.state::<decisions::Decisions>().page_loading(webview.label());
            // The tasks channel likewise (T-TASK-c): the main window and the Tasks window each have their own.
            webview.state::<tasks::Tasks>().page_loading(webview.label());
            if webview.label() == window::MAIN_WINDOW {
                webview.state::<cli::OpenRequests>().page_loading();
                webview.state::<window::CloseCoordinator>().page_loading();
                webview.state::<fs::drop::Drops>().page_loading();
                webview.state::<fs::watch::Watches>().page_loading();
                webview.state::<inbox::InboxHub>().main_loading();
                webview.state::<documents_window::DocumentsWindowHub>().main_loading();
            }
            if webview.label() == inbox::INBOX_WINDOW {
                webview.state::<inbox::InboxHub>().page_loading();
            }
            if webview.label() == tasks_window::TASKS_WINDOW {
                webview.state::<tasks_window::TasksWindowHub>().page_loading();
            }
            if webview.label() == documents_window::DOCUMENTS_WINDOW {
                webview.state::<documents_window::DocumentsWindowHub>().page_loading();
                // Its terminals ended with the old page (TASK-000100).
                webview.state::<pty::manager::PtyManager>().kill_documents();
                webview.state::<fs::watch::Watches>().side_gone();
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
            app_state::recent_projects,
            app_state::guide_status,
            app_state::guide_done,
            settings::settings_load,
            settings::settings_set_font_size,
            settings::settings_write_global,
            settings::settings_write_project,
            appearance::appearance_listen,
            settings::settings_share_project,
            settings::settings_files,
            settings::settings_reveal,
            project::gitignore::project_gitignore_share,
            project::gitignore::project_layout_share,
            git::git_status,
            git::git_diff,
            git::git_blame,
            git::git_commit,
            git::git_commit_diff,
            git::git_history,
            worktrees::git_worktrees,
            worktrees::git_worktree_reveal,
            github::github_inbox,
            github::github_pr,
            github::github_reply,
            github::github_resolve,
            github::github_comment,
            github::github_mark_read,
            github::github_mark_all_read,
            github_repos::github_repositories,
            activity::activity_read,
            changelog::changelog_read,
            statusline_install::statusline_status,
            usage::usage_read,
            statusline_install::statusline_install,
            statusline_install::statusline_uninstall,
            managed::init_prompt::init_prompt_status,
            managed::init_prompt::init_prompt_customize,
            managed::init_prompt::init_prompt_reset,
            managed::init_prompt::init_prompt_reveal,
            managed::init_prompt::init_prompt_render,
            managed::init_prompt::init_status,
            managed::init_prompt::init_delivered,
            managed::init_prompt::rebuild_prompt_render,
            claude_cli::claude_info,
            claude_cli::claude_test,
            agents::agents_list,
            secrets::jira_token_set,
            secrets::jira_token_delete,
            secrets::jira_token_status,
            jira_site::jira_site_confirm,
            project_trust::project_trust_status,
            project_trust::project_trust_set,
            terminal_gate::terminal_gate_status,
            terminal_gate::terminal_gate_start,
            claude_cli::ai_tool_status,
            jira::jira_search,
            jira::jira_test,
            jira::jira_issue,
            jira::jira_comments,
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
            worklog::worklog_resume_line,
            aiws::aiws_status,
            managed::block::managed_block_plan,
            aiws::aiws_confirm,
            aiws::aiws_take_ownership,
            aiws::aiws_create,
            aiws::aiws_dismiss_previous,
            aiws::aiws_init_structure,
            decisions::decisions_listen,
            decisions::decisions_list,
            decisions::decisions_archived,
            decisions::decision_show,
            tasks::tasks_listen,
            tasks::tasks_list,
            tasks::task_show,
            tasks::task_update,
            tasks::task_set_status,
            tasks::task_reorder,
            tasks::task_comment,
            tasks::task_create,
            tasks::task_archive,
            tasks::task_delete,
            tasks::tasks_archived,
            fs::commands::fs_backups,
            fs::commands::fs_editorconfig,
            page::page_token,
            page::page_open_external,
            fs::commands::fs_backup_read,
            drafts::drafts_write,
            drafts::drafts_list,
            drafts::drafts_delete,
            drafts::drafts_clear,
            crash::run_status,
            crash::run_unsaved_lost,
            crash::run_drafts_offered,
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
            update_check::update_check,
            decisions::answer::decision_answer,
            decisions::answer::decision_commit_proposal,
            decisions::answer::decision_auto_status,
            decisions::answer::decision_auto_set,
            decisions::answer::decision_proposal_pause,
            decisions::answer::decision_proposals_paused,
            decisions::notify::decision_desktop_notify,
            decisions::notify::claude_waiting_notify,
            inbox::inbox_open,
            inbox::inbox_sync,
            inbox::inbox_listen,
            inbox::inbox_options_set,
            inbox::inbox_close,
            inbox::inbox_main_listen,
            inbox::inbox_drafts,
            inbox::inbox_open_file,
            inbox::inbox_open_settings,
            tasks_window::tasks_window_open,
            tasks_window::tasks_window_listen,
            tasks_window::tasks_window_options_set,
            tasks_window::tasks_window_close,
            tasks_window::tasks_window_open_task,
            documents_window::documents_window_open,
            documents_window::documents_window_send,
            documents_window::documents_window_panel_tabs,
            documents_window::documents_window_main_listen,
            documents_window::documents_window_return,
            documents_window::documents_window_listen,
            documents_window::documents_window_watch_listen,
            documents_window::documents_window_tabs,
            documents_window::documents_window_to_main,
            documents_window::documents_window_returned,
            documents_window::documents_window_options_set,
            documents_window::documents_window_close,
            documents_window::documents_window_terminal_set,
            pty::documents::documents_terminal_spawn,
            pty::documents::documents_terminal_write,
            pty::documents::documents_terminal_write_binary,
            pty::documents::documents_terminal_resize,
            pty::documents::documents_terminal_ack,
            pty::documents::documents_terminal_kill,
            pty::documents::documents_terminal_status,
            pty::documents::documents_terminal_cd,
            pty::documents::pty_documents_status,
        ]))
        .build(tauri::generate_context!())
        .map(|app| {
            app.run(|app, event| {
                // `Drop` does not run when Tauri exits the process, so terminals are ended here (AC-M2-12).
                if let tauri::RunEvent::Exit = event {
                    // macOS: a quit that bypassed the close still writes app.json (TASK-000122).
                    #[cfg(target_os = "macos")]
                    window::flush_at_exit(app);
                    app.state::<pty::manager::PtyManager>().kill_all();
                    // A clean exit: the running marker goes (T-INV-16).
                    app.state::<crash::RunState>().at_exit();
                }
            })
        });
    if let Err(e) = result {
        // E.g. a second instance whose hand-over to the running one failed (F-T-M1-08-04).
        crate::diag_warn!("startup", "kodare: {e}");
        std::process::exit(1);
    }
}

/// The first start with the new app id renames the old WebKit data folder (TASK-000043,
/// [`identity::move_web_data`]), unless a Kodare of the old identity runs (its D-Bus name, or its instance lock where
/// there is no session bus).
fn move_web_data(app: &tauri::AppHandle) {
    let Ok(new_dir) = app.path().app_local_data_dir() else {
        return;
    };
    let old_in_use = || {
        identity::LEGACY_DBUS_IDS.iter().any(|id| {
            platform::instance::running(id)
                || paths::config_dir().is_some_and(|dir| handover::instance_lock_held(&dir, id))
        })
    };
    match identity::move_web_data(&new_dir, old_in_use) {
        Some(Ok(done)) => {
            eprintln!("{done}");
            if let Some(log) = diagnostics::log() {
                let _ = log.append("start", &done);
            }
        }
        Some(Err(why)) => crate::diag_warn!("startup", "{why}"),
        None => {}
    }
}

/// Builds the main window from its entry in tauri.conf.json (`create: false` there; T-THEME-c) in the effective
/// theme: its loading canvas is the palette's `--bg`, its GTK theme follows, and an initialization script sets
/// `<html data-theme>` before the page paints (no dark-to-light flash at start).
fn build_main_window(app: &tauri::App) -> tauri::Result<()> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == window::MAIN_WINDOW)
        .cloned()
    else {
        return Err(tauri::Error::WindowNotFound);
    };
    let theme = appearance::current(app);
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .background_color(theme.canvas())
        .theme(Some(theme.native()))
        .initialization_script(theme.init_script())
        .build()?;
    Ok(())
}
