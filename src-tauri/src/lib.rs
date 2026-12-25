/// Semver form of YY.Q.BBBB ("26.4.307"), passed in `KODARE_VERSION` by build/install-local.sh and build/release.sh;
/// other builds have the placeholder of Cargo.toml.
pub const KODARE_VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

pub mod activity;
pub mod adf;
pub mod agent_cli;
pub mod aiws;
pub mod app_state;
pub mod appearance;
pub mod claude_theme;
pub mod cli;
pub mod clipboard;
pub mod computer;
mod computer_notice;
pub mod crash;
pub mod decisions;
pub mod diagnostics;
pub mod documents_window;
pub mod drafts;
pub mod files;
pub mod follow_up;
pub mod followers;
pub mod fs;
pub mod git;
pub mod github;
mod github_repos;
pub mod identity;
pub mod inbox;
pub mod install_kind;
pub mod iso_time;
pub mod jira;
pub mod jira_site;
pub mod keep_going;
pub mod listeners;
pub mod main_window;
pub mod managed;
pub mod nav_guard;
pub mod news;
pub mod open_url;
pub use kodare_core::platform::os::bytes as os_bytes;
pub mod page;
pub mod pictures;
pub mod platform;
pub mod private_folder;
pub mod proc;
pub mod project;
pub mod project_trust;
pub mod pty;
pub mod records;
pub mod screenshots;
pub mod search;
pub mod secrets;
pub mod session_end;
pub mod settings;
pub mod side_page;
pub mod side_window;
pub mod statusline_install;
pub mod tasks;
pub mod tasks_window;
pub mod terminal_gate;
/// The E2E build's switches: never in a release.
#[cfg(feature = "test-support")]
pub mod test_support;
pub mod usage;
pub mod usage_control;
pub mod usage_resets;
pub mod window;
pub mod window_forms;
pub mod worklog;
pub mod worktrees;

// Re-exported from the Tauri-free core so `crate::error`, `crate::persist`, … name them too.
pub use kodare_core::{child_env, diag_warn, error, paths, percent, persist, xdg};
pub use kodare_terminals::{
    agent, claude_hooks, heavy_hook, private_file, session_keep, session_tell, statusline,
    terminals, typing_gate, untold, usage_computer, usage_model, usage_rules_hook,
};

use std::path::Path;
use tauri::webview::PageLoadEvent;
use tauri::Manager;

use listeners::PageGone;

/// In this order.
const PROJECT_LIFECYCLE: project::commands::Lifecycle = project::commands::Lifecycle {
    opened: |app, id| {
        let registry = app.state::<project::registry::Registry>();
        if let (Ok(root), Ok(uuid)) = (registry.root(id), registry.project_id(id)) {
            let root =
                kodare_core::platform::os::Canonical::canonical(root.as_path()).unwrap_or(root);
            app.state::<terminals::Terminals>().know(id, uuid, &root);
        }
        let watches = app.state::<files::watch::Watches>();
        watches.sync_decisions(&registry, id);
        app.state::<decisions::Decisions>()
            .open(&registry, &watches, id);
        app.state::<tasks::Tasks>().open(&registry, &watches, id);
        followers::open(app, id);
    },
    closed: &[
        |app, p| app.state::<followers::Followers>().close(&p.id),
        |app, p| app.state::<terminals::Terminals>().kill_project(&p.id),
        // A closed project does not go on with its work when the usage is back.
        |app, p| {
            if let Some(project) = p.project {
                app.state::<usage_control::UsageControl>().forget(&project);
            }
        },
        |app, p| {
            app.state::<search::commands::Searches>()
                .cancel_project(&p.id)
        },
        |app, p| app.state::<files::watch::Watches>().remove_project(&p.id),
        |app, p| app.state::<decisions::Decisions>().close(&p.id),
        |app, p| app.state::<tasks::Tasks>().close(&p.id),
        |app, p| app.state::<page::PageTokens>().forget(&p.id),
        |_, p| {
            if let Some(root) = &p.root {
                // So settings kept for this project's file are not brought back when it opens again.
                settings::forget(&settings::project_settings_path(root));
                settings::forget(&settings::shared_config_path(root));
                // Its AI workspace is free for another project again.
                aiws::lock::Locks::global().release(root);
            }
        },
    ],
};

/// In this order: the forms before the window's own part, as the main window names what is lost from it.
const PAGE_GONE: PageGone = PageGone(&[
    |app, label| {
        app.state::<appearance::Appearance>().page_loading(label);
        app.state::<decisions::Decisions>().page_loading(label);
        app.state::<tasks::Tasks>().page_loading(label);
        app.state::<screenshots::Screenshots>().page_loading(label);
        app.state::<followers::Followers>().page_loading(label);
        app.state::<pty::commands::MemoryKills>()
            .page_loading(label);
        app.state::<side_window::CloseQuestions>().heard(label);
    },
    window_forms::page_gone,
    |app, label| {
        if let Some(side) = side_window::of(label) {
            (side.page_gone)(app);
        }
    },
    |app, label| {
        if label == window::MAIN_WINDOW {
            app.state::<terminals::Terminals>().page_gone();
            app.state::<cli::OpenRequests>().page_loading();
            app.state::<window::CloseCoordinator>().page_loading();
            app.state::<files::drop::Drops>().page_loading();
            app.state::<files::watch::Watches>().page_loading();
            app.state::<inbox::InboxHub>().main_loading();
            app.state::<documents_window::DocumentsWindowHub>()
                .main_loading();
        }
    },
]);

pub fn run() {
    // Before GTK starts.
    platform::app_id::set(identity::APP_ID);
    // Before any thread or child process: the Jira token is taken out of the environment.
    secrets::capture_env_token();
    // As early, for the E2E build's fake Jira.
    #[cfg(feature = "test-support")]
    test_support::capture_env();
    // Also before any thread, and before the first web view.
    platform::web_sandbox::enable();
    // Likewise.
    platform::rendering::enable();
    // Out of the children's environment; kept for the hand-over or the first window.
    platform::activation::capture_env();
    // A Kodare already runs: hand this start over with a time limit, or ask when it does not respond.
    let handed = platform::handover::hand_over(&cli::dbus_id());
    if handed == platform::handover::Outcome::NotEnded {
        platform::handover::tell_already_running(platform::handover::NOT_ENDED);
        std::process::exit(1);
    }
    if handed == platform::handover::Outcome::HandedOver {
        if platform::rendering::switch_given(&std::env::args_os().collect::<Vec<_>>()) {
            eprintln!(
                "kodare: {} applies when Kodare starts; the running Kodare keeps its rendering (quit it first)",
                platform::rendering::SWITCH
            );
        }
        std::process::exit(0);
    }
    // The second guard: two processes of one build never share their state files.
    if let Some(dir) = paths::config_dir() {
        if let Err(why) = platform::handover::hold_instance_lock(&dir, &cli::dbus_id()) {
            platform::handover::tell_already_running(&why);
            std::process::exit(1);
        }
    }
    // The login shell's PATH and a UTF-8 LANG for an app started from the Finder: before Tauri's threads, after the
    // hand-over, which needs neither.
    #[cfg(target_os = "macos")]
    platform::login_env::adopt(agent_cli::login_path);
    diagnostics::install_panic_hook(diagnostics::log());
    kodare_core::warn::log_to(diagnostics::log_warning);
    // What older versions left 755 / 644 is tightened.
    if let Some(dir) = paths::config_dir() {
        paths::tighten_config_dir(&dir);
    }
    // Those a crash left, older than a day.
    let state_dir =
        crash::Marker::system("").and_then(|m| m.path().parent().map(Path::to_path_buf));
    for dir in [paths::config_dir(), state_dir].into_iter().flatten() {
        kodare_core::persist::remove_stale_temps(&dir, std::time::Duration::from_secs(24 * 3600));
    }
    if let Some(drafts) = drafts::Store::system() {
        drafts.remove_stale_temps(std::time::Duration::from_secs(24 * 3600));
    }
    // Shared with the decisions state, which checks provenance records with its key.
    let activity = activity::Activity::load(paths::config_dir().as_deref());
    // Before the first window is built, so it starts in the right palette.
    let appearance = appearance::Appearance::start(paths::config_dir().as_deref());
    let memory_kills = pty::commands::MemoryKills::default();
    let told = memory_kills.clone();
    let terminals = pty::service::terminals(&cli::dbus_id(), move |kill| told.send(&kill));
    let builder = tauri::Builder::default();
    // The OS's plugins first: a second start hands its arguments over and exits before anything else runs.
    let callbacks = platform::Callbacks {
        dbus_id: cli::dbus_id(),
        second_instance: cli::on_second_instance,
        quit_requested: window::quit_requested,
        close_finished: |app| app.state::<window::CloseCoordinator>().is_finished(),
    };
    let builder = platform::lifecycle::configure(builder, &callbacks);
    let result = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(nav_guard::init())
        .manage(project::registry::Registry::default())
        .manage(PROJECT_LIFECYCLE)
        .manage(PAGE_GONE)
        .manage(app_state::AppStateStore::default())
        .manage(window::CloseCoordinator::default())
        .manage(crash::RunState::default())
        .manage(cli::OpenRequests::default())
        .manage(screenshots::Screenshots::default())
        .manage(inbox::InboxHub::default())
        .manage(tasks_window::TasksWindowHub::default())
        .manage(documents_window::DocumentsWindowHub::default())
        .manage(side_window::CloseQuestions::default())
        .manage(window_forms::WindowForms::default())
        .manage(decisions::notify::DesktopNotes::default())
        .manage(terminals)
        .manage(memory_kills)
        .manage(terminal_gate::TerminalGate::default())
        .manage(computer::Computer::default())
        .manage(keep_going::UserAt::default())
        .manage(followers::Followers::default())
        .manage(news::News::new(xdg::state_dir(), news::fetch::Place::default()))
        .manage(usage_control::UsageControl::new(
            paths::config_dir(),
            platform::runtime_dir(),
        ))
        .manage(untold::UntoldStore::new(paths::config_dir()))
        .manage(search::commands::Searches::default())
        .manage(files::drop::Drops::default())
        .manage(files::watch::Watches::default())
        .manage(secrets::Secrets::with_store(token_store()))
        .manage(decisions::Decisions::new(activity.clone()))
        .manage(tasks::Tasks::default())
        .manage(activity)
        .manage(page::PageTokens::default())
        .manage(appearance)
        // The rendered HTML view's files: project-scoped, guarded, read-only.
        .register_asynchronous_uri_scheme_protocol(page::SCHEME, page::handle)
        .setup(move |app| {
            build_main_window(app)?;
            let appearance = app.state::<appearance::Appearance>().inner().clone();
            appearance.attach(app.handle().clone());
            // Claude Code's own theme follows each change.
            let following = appearance.clone();
            appearance.on_change(move |_| claude_theme::theme_changed(following.clone()));
            app.state::<files::watch::Watches>()
                .on_global_settings(move || {
                    appearance.reload_settings(paths::config_dir().as_deref());
                });
            // Queued until the frontend listens, ahead of hand-overs that arrived while the app was starting.
            let cwd = std::env::current_dir();
            let first = match &cwd {
                Ok(cwd) => cli::dirs_to_open(std::env::args_os(), cwd),
                Err(e) => {
                    crate::diag_warn!("startup", "kodare: cannot read the working directory; command-line folders are ignored: {e}");
                    Vec::new()
                }
            };
            // The Decision Inbox window opens once the main window is up.
            let args: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            if let Ok(cwd) = &cwd {
                cli::forward_inbox(app.handle(), &args, cwd);
                cli::forward_tasks_window(app.handle(), &args, cwd);
                cli::forward_documents_window(app.handle(), &args);
            }
            // Before the (hidden) window is shown, so it opens at the saved geometry.
            let state = app
                .state::<app_state::AppStateStore>()
                .at_setup(paths::config_dir().as_deref());
            // A previous run that did not close properly is logged here and told to the page.
            let previous = app
                .state::<crash::RunState>()
                .start(crash::Marker::system(&cli::dbus_id()));
            if let (Some(p), Some(log)) = (&previous, diagnostics::log()) {
                let _ = log.append("start", &crash::describe_previous(p));
            }
            // The folders open or recent before the terminal gate existed count as known: once, before the frontend
            // saves a folder opened behind the gate.
            if let Some(dir) = paths::config_dir() {
                let roots = state.projects.iter().chain(&state.recent).map(String::as_str);
                if let Err(e) = terminal_gate::seed(&dir, roots) {
                    crate::diag_warn!("startup", "kodare: could not record the known folders: {e}");
                }
                if let Err(e) = terminal_gate::bind_identities(&dir) {
                    crate::diag_warn!("startup", "kodare: could not bind the known folders: {e}");
                }
            }
            if let Some(main) = app.get_webview_window(window::MAIN_WINDOW) {
                window::restore(&main, &state.window);
                // GTK 3 on Wayland uses a launcher's token only when a window is presented.
                if let Some(token) = platform::activation::take_launch_token() {
                    if let Err(e) = platform::activation::present(&main, &token) {
                        crate::diag_warn!("startup", "kodare: could not raise the window: {e}");
                    }
                }
                files::drop::watch_internal_drags(&main);
                crash::watch_page(&main);
            }
            app.state::<cli::OpenRequests>().start(&first);
            side_window::at_start(app.handle());
            usage_control::start(app.handle());
            computer_notice::start(app.handle());
            // Logout, shutdown, SIGTERM: the close path with a deadline instead of an instant end.
            session_end::start(app.handle());
            platform::lifecycle::after_setup(app.handle(), &callbacks);
            Ok(())
        })
        .on_window_event(window::on_window_event)
        .on_page_load(|webview, payload| {
            // A project page in the main frame: back to Kodare's own page at once.
            let dev = nav_guard::dev_url(webview.app_handle());
            if !nav_guard::is_app(payload.url(), dev.as_ref()) {
                let label = webview.label();
                crate::diag_warn!("startup", "kodare: the window {label} left Kodare's page; going back");
                let home = nav_guard::home_of(label, &nav_guard::app_url(webview.app_handle()));
                let _ = webview.navigate(home);
                return;
            }
            // The HTML view's frame gets a white canvas once Kodare's page is in; while it loads, the theme's.
            let look = appearance::current(webview);
            let _ = webview.set_background_color(Some(page::canvas_for(payload.event(), look.palette)));
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            webview.state::<PageGone>().tell(webview.app_handle(), webview.label());
            let _ = webview.set_zoom(webview.state::<appearance::Appearance>().zoom_factor());
        })
        // Kodare's commands answer only Kodare's own page.
        .invoke_handler(nav_guard::app_only(tauri::generate_handler![
            project::commands::project_open,
            project::commands::project_save,
            project::commands::project_close,
            files::watch::watch_listen,
            files::watch::watch_set,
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
            project::gitignore::project_gitignore_share,
            project::gitignore::project_layout_share,
            git::git_status,
            git::git_changes,
            git::git_diff,
            git::git_blame,
            git::git_commit,
            git::git_commit_diff,
            git::git_history,
            worktrees::git_worktrees,
            worktrees::git_worktree_reveal,
            pictures::pictures_list,
            pictures::pictures_keep,
            follow_up::pictures_review,
            pictures::pictures_paste,
            screenshots::screenshot_listen,
            screenshots::screenshot_take,
            pictures::pictures_sweep,
            github::github_inbox,
            github::github_pr,
            github::github_reply,
            github::github_resolve,
            github::github_comment,
            github::github_mark_read,
            github::github_mark_all_read,
            statusline_install::statusline_status,
            usage::usage_read,
            usage_resets::usage_resets,
            computer::computer_read,
            news::claude_news,
            news::claude_news_seen,
            keep_going::user_here,
            followers::followers_listen,
            followers::followers_cancel,
            followers::followers_go_on,
            followers::followers_save,
            followers::followers_save_stop,
            follow_up::usage_control_ignore,
            follow_up::usage_control_cancel,
            statusline_install::statusline_install,
            statusline_install::statusline_uninstall,
            managed::init_prompt::init_prompt_render,
            managed::init_prompt::init_status,
            managed::init_prompt::init_delivered,
            agent_cli::claude_version,
            jira_site::jira_token_set,
            jira_site::jira_token_delete,
            jira_site::jira_token_status,
            jira_site::jira_site_confirm,
            project_trust::project_trust_status,
            project_trust::project_trust_set,
            terminal_gate::terminal_gate_status,
            pty::service::terminal_service_read,
            pty::service::terminal_service_end,
            pty::service::terminal_service_keep,
            terminal_gate::terminal_gate_start,
            agent_cli::ai_tool_status,
            agent_cli::agents_installed,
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
            pty::commands::pty_attach,
            pty::commands::pty_write,
            pty::commands::pty_write_binary,
            pty::commands::pty_give,
            pty::commands::pty_call_off,
            pty::commands::pty_resize,
            pty::commands::pty_kill,
            pty::commands::pty_cwd,
            pty::commands::pty_status,
            pty::commands::pty_ack,
            pty::commands::pty_clear,
            pty::commands::terminal_memory_listen,
            files::commands::fs_list_dir,
            files::commands::fs_read_file,
            files::commands::fs_read_image,
            files::commands::fs_stat,
            files::commands::fs_write_file,
            files::commands::fs_create_file,
            files::commands::fs_create_dir,
            worklog::worklog_ensure,
            worklog::worklog_resume_line,
            aiws::aiws_status,
            managed::block::managed_block_plan,
            managed::sections::kodare_md_plan,
            managed::sections::kodare_md_update_render,
            managed::sections::agent_md_plan,
            managed::sections::agent_md_update_render,
            aiws::aiws_take_ownership,
            aiws::aiws_create,
            aiws::aiws_dismiss_previous,
            aiws::aiws_init_structure,
            aiws::aiws_rule_updates,
            aiws::aiws_rule_update_render,
            decisions::decisions_listen,
            decisions::decisions_list,
            decisions::decisions_archived,
            decisions::decision_show,
            tasks::tasks_listen,
            tasks::tasks_list,
            tasks::task_show,
            tasks::task_update,
            tasks::task_reorder,
            tasks::task_comment,
            follow_up::task_send_back,
            follow_up::task_set_status,
            tasks::task_create,
            tasks::task_archive,
            tasks::task_delete,
            tasks::tasks_archived,
            files::commands::fs_backups,
            files::commands::fs_editorconfig,
            page::page_token,
            page::page_open_external,
            files::commands::fs_backup_read,
            drafts::drafts_write,
            drafts::drafts_list,
            drafts::drafts_delete,
            drafts::drafts_clear,
            crash::run_status,
            crash::run_unsaved_lost,
            files::commands::fs_rename,
            files::commands::fs_trash,
            files::commands::fs_move,
            files::commands::fs_copy,
            files::commands::fs_duplicate,
            files::commands::fs_list_files,
            search::commands::search_start,
            search::commands::search_cancel,
            files::drop::drop_listen,
            files::drop::drop_discard,
            files::drop::fs_import_drop,
            files::reveal::reveal_in_file_manager,
            pty::cd::terminal_cd,
            open_url::open_url,
            diagnostics::diagnostics_log,
            diagnostics::diagnostics_report,
            follow_up::decision_answer,
            decisions::notify::decision_desktop_notify,
            inbox::inbox_open,
            main_window::projects_sync,
            inbox::inbox_listen,
            inbox::inbox_options_set,
            inbox::inbox_close,
            main_window::main_window_listen,
            inbox::inbox_drafts,
            inbox::inbox_open_file,
            tasks_window::tasks_window_open,
            tasks_window::tasks_window_listen,
            tasks_window::tasks_window_options_set,
            tasks_window::tasks_window_close,
            tasks_window::tasks_window_edited,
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
            side_window::side_window_close_heard,
            window_forms::side_window_forms,
            window_forms::side_window_kept,
            window_forms::side_windows_keep,
            window_forms::side_windows_keep_drafts,
        ]))
        .build(tauri::generate_context!())
        .map(|app| {
            app.run(|app, event| {
                // `Drop` does not run when Tauri exits the process, so terminals are ended here.
                if let tauri::RunEvent::Exit = event {
                    // A quit that bypassed the close (macOS): `app.json` is still written.
                    #[cfg(target_os = "macos")]
                    window::flush_at_exit(app);
                    let asked = !app.state::<window::CloseCoordinator>().is_session_ending();
                    app.state::<terminals::Terminals>().close(asked);
                    // A clean exit: the running marker goes.
                    app.state::<crash::RunState>().at_exit();
                }
            })
        });
    if let Err(e) = result {
        // E.g. a second instance whose hand-over to the running one failed.
        crate::diag_warn!("startup", "kodare: {e}");
        std::process::exit(1);
    }
}

/// The system's credential store; in the E2E build run against its fake Jira, one in memory.
fn token_store() -> Box<dyn secrets::Store> {
    #[cfg(feature = "test-support")]
    if test_support::jira_base().is_some() {
        return Box::new(test_support::MemoryStore::default());
    }
    Box::new(secrets::Keyring)
}

/// The main window from its entry in tauri.conf.json (`create: false` there), built in the effective theme: an
/// initialization script sets `<html data-theme>` before the page paints, so there is no flash at start.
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
    let look = appearance::current(app);
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .background_color(look.palette.canvas())
        .theme(Some(look.theme.native()))
        .initialization_script(look.init_script())
        .build()?;
    Ok(())
}
