//! News from Anthropic for the Claude widget: the last entries of Claude Code's changelog and of the
//! Claude articles. Off until the user turns `claude.news` on; off, nothing is asked. What was read
//! is kept in Kodare's state folder, with when each server was asked, so that restarts, windows and
//! projects never add requests.

pub mod feed;
pub mod fetch;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, update_private, Source, Versioned};
use feed::Entry;
use fetch::{Failure, Place};

pub const STATE_FILE: &str = "claude-news.json";
/// Each server is asked at most this often: four times a day.
pub const ASK_EVERY_MS: i64 = 6 * 60 * 60 * 1000;
/// After an attempt that reached no server, as without a network.
pub const TRY_AGAIN_MS: i64 = 30 * 60 * 1000;
/// Shown.
pub const MAX_SHOWN: usize = 5;
/// Kept of each feed.
const MAX_KEPT: usize = 10;
/// Then an entry about a new model has its place by its date.
const MODEL_FIRST_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Feed {
    /// Written before the request, so one that ends Kodare is not repeated at once.
    asked_ms: i64,
    /// The last answer that could be used.
    read_ms: Option<i64>,
    /// Why the last attempt gave nothing.
    failure: Option<String>,
    unreached: bool,
    entries: Vec<Entry>,
}

impl Feed {
    /// Also when the clock has gone back past the last time.
    fn due(&self, now_ms: i64) -> bool {
        let wait = if self.unreached {
            TRY_AGAIN_MS
        } else {
            ASK_EVERY_MS
        };
        !(0..wait).contains(&(now_ms - self.asked_ms))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    version: u32,
    #[serde(default)]
    changelog: Feed,
    #[serde(default)]
    articles: Feed,
    /// The addresses of the entries the user has seen, of those kept.
    #[serde(default)]
    seen: Vec<String>,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            version: Self::VERSION,
            changelog: Feed::default(),
            articles: Feed::default(),
            seen: Vec::new(),
        }
    }
}

impl Versioned for Saved {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Debug, Clone, Copy)]
enum Which {
    Changelog,
    Articles,
}

impl Saved {
    fn feed(&mut self, which: Which) -> &mut Feed {
        match which {
            Which::Changelog => &mut self.changelog,
            Which::Articles => &mut self.articles,
        }
    }

    fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.changelog.entries.iter().chain(&self.articles.entries)
    }

    fn view(&self, now_ms: i64) -> NewsView {
        let mut entries: Vec<&Entry> = self.entries().collect();
        in_order(&mut entries, now_ms);
        let failed: Vec<&Feed> = [&self.changelog, &self.articles]
            .into_iter()
            .filter(|f| f.failure.is_some())
            .collect();
        NewsView {
            items: entries
                .into_iter()
                .take(MAX_SHOWN)
                .map(|e| NewsItem {
                    url: e.url.clone(),
                    title: e.title.clone(),
                    date_ms: e.date_ms,
                    unread: !self.seen.contains(&e.url),
                })
                .collect(),
            failed: failed.first().map(|first| NewsFailure {
                reason: if failed.len() == 2 && failed.iter().all(|f| f.unreached) {
                    "No connection".into()
                } else {
                    first.failure.clone().unwrap_or_default()
                },
                read_ms: failed.iter().filter_map(|f| f.read_ms).min(),
            }),
        }
    }
}

/// Those about a new model first, then the newest; without a date last.
fn in_order(entries: &mut [&Entry], now_ms: i64) {
    entries.sort_by_key(|e| {
        let first = e.new_model && e.date_ms.is_some_and(|d| now_ms - d < MODEL_FIRST_MS);
        std::cmp::Reverse((first, e.date_ms))
    });
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsItem {
    pub url: String,
    pub title: String,
    pub date_ms: Option<i64>,
    pub unread: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsFailure {
    pub reason: String,
    /// When what is shown was read; null when nothing has been.
    pub read_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsView {
    pub items: Vec<NewsItem>,
    /// The last attempt at one of the feeds, or both, gave nothing.
    pub failed: Option<NewsFailure>,
}

pub struct News {
    /// The state folder.
    dir: Option<PathBuf>,
    place: Place,
    file: Mutex<()>,
    /// One asks at a time; the next finds that nothing is due.
    asking: tokio::sync::Mutex<()>,
}

impl News {
    pub fn new(dir: Option<PathBuf>, place: Place) -> Self {
        Self {
            dir,
            place,
            file: Mutex::default(),
            asking: tokio::sync::Mutex::default(),
        }
    }

    fn load(&self) -> Saved {
        let _file = kodare_core::sync::lock(&self.file);
        self.dir
            .as_ref()
            .map(|d| load_app_state(&d.join(STATE_FILE), Source::Config).value)
            .unwrap_or_default()
    }

    fn update(&self, change: impl FnOnce(&mut Saved)) -> AppResult<()> {
        let Some(dir) = &self.dir else {
            return Err(AppError::Unavailable("no state folder".into()));
        };
        update_private::<Saved>(dir, &dir.join(STATE_FILE), &self.file, |saved| {
            let before = saved.clone();
            change(saved);
            *saved != before
        })
    }

    /// Asks the servers that are due while `on` holds; off, it answers nothing.
    pub async fn read(&self, on: impl Fn() -> bool, now_ms: i64) -> NewsView {
        if !on() {
            return NewsView::default();
        }
        let _asking = self.asking.lock().await;
        for which in [Which::Changelog, Which::Articles] {
            if !self.load().feed(which).due(now_ms) || !on() {
                continue;
            }
            // What cannot be recorded would be asked again at every start.
            if self.update(|s| s.feed(which).asked_ms = now_ms).is_ok() {
                let answer = self.ask(which, now_ms).await;
                let _ = self.update(|s| took(s, which, answer, now_ms));
            }
        }
        if on() {
            self.load().view(now_ms)
        } else {
            NewsView::default()
        }
    }

    async fn ask(&self, which: Which, now_ms: i64) -> Result<Vec<Entry>, Failure> {
        let address = match which {
            Which::Changelog => &self.place.changelog,
            Which::Articles => &self.place.articles,
        };
        let body = self.place.get(address).await?;
        // A feed without entries is a mistake too: what was there stays.
        feed::parse(&body, now_ms)
            .filter(|entries| !entries.is_empty())
            .ok_or_else(|| {
                let host = reqwest::Url::parse(address)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_owned))
                    .unwrap_or_default();
                Failure::said(format!("The feed of {host} could not be read"))
            })
    }

    /// Everything that is kept now.
    pub fn seen(&self) -> AppResult<()> {
        self.update(|s| s.seen = s.entries().map(|e| e.url.clone()).collect())
    }
}

fn took(saved: &mut Saved, which: Which, answer: Result<Vec<Entry>, Failure>, now_ms: i64) {
    let feed = saved.feed(which);
    match answer {
        Ok(entries) => {
            let mut kept: Vec<&Entry> = Vec::new();
            for e in &entries {
                if !kept.iter().any(|k| k.url == e.url) {
                    kept.push(e);
                }
            }
            in_order(&mut kept, now_ms);
            feed.entries = kept.into_iter().take(MAX_KEPT).cloned().collect();
            feed.read_ms = Some(now_ms);
            feed.failure = None;
            feed.unreached = false;
        }
        Err(f) => {
            feed.failure = Some(f.reason);
            feed.unreached = f.unreached;
        }
    }
    let urls: Vec<String> = saved.entries().map(|e| e.url.clone()).collect();
    saved.seen.retain(|u| urls.contains(u));
}

fn turned_on() -> bool {
    crate::settings::load(crate::paths::config_dir().as_deref(), None)
        .settings
        .claude
        .news
}

/// `claude_news`: the entries to show; asks the servers when it is time to and the user has turned
/// it on.
#[tauri::command]
pub async fn claude_news(news: State<'_, News>) -> AppResult<NewsView> {
    Ok(news.read(turned_on, kodare_core::time::now_ms()).await)
}

/// `claude_news_seen`: the user has opened the list.
#[tauri::command(async)]
pub fn claude_news_seen(news: State<'_, News>) -> AppResult<()> {
    news.seen()
}
