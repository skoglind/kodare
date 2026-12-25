//! The request for a feed: the same for everyone. It says "Kodare" and nothing more, without
//! version, cookies or referrer.

use std::time::Duration;

/// The feeds' addresses, and the only sites a redirect may lead to.
pub const CHANGELOG: &str = "https://code.claude.com/docs/en/changelog/rss.xml";
pub const ARTICLES: &str = "https://claude.com/resources/articles/rss.xml";
pub const USER_AGENT: &str = "Kodare";
/// Of the whole request.
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 3;
/// The largest feed is 70 KB (2026-12-23). No compression is asked for, so this is what is received.
pub const MAX_BODY: usize = 2 * 1024 * 1024;

/// Where the feeds are.
#[derive(Debug, Clone)]
pub struct Place {
    pub changelog: String,
    pub articles: String,
    https_only: bool,
    timeout: Duration,
}

impl Default for Place {
    fn default() -> Self {
        Self {
            changelog: CHANGELOG.into(),
            articles: ARTICLES.into(),
            https_only: true,
            timeout: TIMEOUT,
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct Failure {
    /// For the user, without a full stop.
    pub reason: String,
    /// No request left: no server was asked.
    pub unreached: bool,
}

impl Failure {
    pub fn said(reason: String) -> Self {
        Self {
            reason,
            unreached: false,
        }
    }
}

impl Place {
    /// `/changelog` and `/articles` of a test's own server, `http://127.0.0.1:<port>` only. Only with
    /// the `test-support` feature: never in a release.
    #[cfg(feature = "test-support")]
    pub fn local_for_tests(base: &str, timeout: Duration) -> Self {
        assert!(base.starts_with("http://127.0.0.1:"), "only a local server");
        Self {
            changelog: format!("{base}/changelog"),
            articles: format!("{base}/articles"),
            https_only: false,
            timeout,
        }
    }

    pub async fn get(&self, address: &str) -> Result<Vec<u8>, Failure> {
        let url = reqwest::Url::parse(address)
            .map_err(|_| Failure::said("The feed's address is not usable".into()))?;
        let host = url.host_str().unwrap_or_default().to_owned();
        let origins: Vec<_> = [&self.changelog, &self.articles]
            .into_iter()
            .filter_map(|a| Some(reqwest::Url::parse(a).ok()?.origin()))
            .collect();
        let redirects = reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() > MAX_REDIRECTS
                || !origins.contains(&attempt.url().origin())
            {
                attempt.stop()
            } else {
                attempt.follow()
            }
        });
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .referer(false)
            .https_only(self.https_only)
            .redirect(redirects)
            .timeout(self.timeout)
            .build()
            .map_err(|e| Failure {
                reason: e.to_string(),
                unreached: true,
            })?;
        // reqwest's own text holds the address.
        let failed = |e: reqwest::Error| Failure {
            reason: if e.is_timeout() {
                format!("{host} did not answer in time")
            } else {
                format!("{host} could not be reached")
            },
            unreached: e.is_connect(),
        };
        let mut answer = http.get(url).send().await.map_err(failed)?;
        let status = answer.status();
        if status.is_redirection() {
            return Err(Failure::said(format!("{host} redirected to another place")));
        }
        if status != reqwest::StatusCode::OK {
            return Err(Failure::said(format!(
                "{host} answered {}",
                status.as_u16()
            )));
        }
        let too_large = || Failure::said(format!("The feed of {host} is too large"));
        if answer.content_length().is_some_and(|n| n > MAX_BODY as u64) {
            return Err(too_large());
        }
        let mut body = Vec::new();
        while let Some(chunk) = answer.chunk().await.map_err(failed)? {
            if body.len() + chunk.len() > MAX_BODY {
                return Err(too_large());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}
