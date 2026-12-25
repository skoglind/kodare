//! The news against a local server that answers as the two feeds do: no test asks the real ones.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use kodare_lib::news::fetch::Place;
use kodare_lib::news::{News, NewsView};

use crate::support::http::{routing_server, server_at, Answer, Log};

const CHANGELOG: &str = include_str!("../fixtures/news/changelog.xml");
const ARTICLES: &str = include_str!("../fixtures/news/articles.xml");
/// 2026-12-23.
const NOW: i64 = 1_798_040_000_000;

fn place(url: &str) -> Place {
    Place::local_for_tests(url, Duration::from_secs(10))
}

fn feeds(path: &str) -> Answer {
    let body = match path {
        "/changelog" => CHANGELOG,
        "/articles" => ARTICLES,
        _ => return Answer::Reply(404, "", String::new()),
    };
    Answer::Reply(200, "", body.into())
}

fn read(news: &News, now: i64) -> NewsView {
    tauri::async_runtime::block_on(news.read(|| true, now))
}

fn asked(log: &Log) -> Vec<String> {
    log.lock().unwrap().iter().map(|s| s.path.clone()).collect()
}

#[test]
fn off_it_asks_nobody_and_writes_nothing() {
    let (url, log) = routing_server(|_, path| feeds(path));
    let dir = tempfile::tempdir().unwrap();
    let news = News::new(Some(dir.path().into()), place(&url));
    let view = tauri::async_runtime::block_on(news.read(|| false, NOW));
    assert_eq!(view, NewsView::default());
    assert!(asked(&log).is_empty());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);

    // Turned off between the two feeds: the second is not asked, and nothing is shown.
    let on = Arc::new(AtomicBool::new(true));
    let off = Arc::clone(&on);
    let (url, log) = routing_server(move |_, path| {
        off.store(false, Ordering::SeqCst);
        feeds(path)
    });
    let news = News::new(Some(dir.path().into()), place(&url));
    let view = tauri::async_runtime::block_on(news.read(|| on.load(Ordering::SeqCst), NOW));
    assert_eq!(view, NewsView::default());
    assert_eq!(asked(&log), ["/changelog"]);
}

#[test]
fn a_redirect_is_followed_within_the_feeds_sites_only() {
    let (elsewhere, other) = routing_server(|_, path| feeds(path));
    let to = format!("Location: {elsewhere}/changelog\r\n");
    let to: &'static str = Box::leak(to.into_boxed_str());
    let (url, _log) = server_at(|_| {
        move |_: &str, path: &str| match path {
            "/changelog" => Answer::Reply(302, to, String::new()),
            "/articles" => Answer::Reply(301, "Location: /moved\r\n", String::new()),
            "/moved" => Answer::Reply(200, "", ARTICLES.into()),
            _ => Answer::Reply(404, "", String::new()),
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let news = News::new(Some(dir.path().into()), place(&url));
    let view = read(&news, NOW);
    assert_eq!(view.items.len(), 2);
    assert_eq!(
        view.failed.unwrap().reason,
        "127.0.0.1 redirected to another place"
    );
    assert!(asked(&other).is_empty(), "the other site was never asked");
}
