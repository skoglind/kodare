//! The github.com repositories a project's Git remotes name, SSH host aliases resolved.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::proc::{self, Spec};

/// Absolute `PATH` entries only.
pub fn find_ssh() -> Option<PathBuf> {
    proc::find_on_path("ssh")
}

/// `owner/name` with GitHub's characters only.
pub fn valid_repo(repo: &str) -> bool {
    crate::settings::valid_github_repo(repo)
}

/// The `HostName` the user's SSH configuration gives a host, if any.
pub type SshHostname<'a> = &'a dyn Fn(&str) -> Option<String>;

fn github_host(host: &str) -> bool {
    matches!(
        host.to_ascii_lowercase().as_str(),
        "github.com" | "www.github.com" | "ssh.github.com"
    )
}

/// `owner/name` of `https://`, `http://`, `git://`, `ssh://` (a user, password or port is ignored) or
/// `[user@]github.com:owner/name`, also through an alias of the user's SSH configuration (`Host github-work` /
/// `HostName github.com`); `.git` and a trailing `/` are optional. None for another host, GitHub Enterprise included.
/// `ssh_hostname` is asked only for a [`plain_host`] and a path that is a repository.
pub fn github_repo_via(url: &str, ssh_hostname: SshHostname) -> Option<String> {
    let url = url.trim();
    let (authority, path, ssh) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let scheme = scheme.to_ascii_lowercase();
            if !matches!(
                scheme.as_str(),
                "https" | "http" | "ssh" | "git" | "git+ssh" | "ssh+git"
            ) {
                return None;
            }
            let (authority, path) = rest.split_once('/')?;
            let host = authority.rsplit('@').next()?;
            (
                host.split(':').next()?,
                path,
                matches!(scheme.as_str(), "ssh" | "git+ssh" | "ssh+git"),
            )
        }
        None => {
            // scp form: no slash before the colon.
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') {
                return None;
            }
            (authority.rsplit('@').next()?, path, true)
        }
    };
    let path = path.trim_start_matches('/').trim_end_matches('/');
    let repo = path.strip_suffix(".git").unwrap_or(path);
    if !valid_repo(repo) {
        return None;
    }
    let on_github = github_host(authority)
        || (ssh
            && plain_host(authority)
            && ssh_hostname(authority).is_some_and(|h| github_host(&h)));
    on_github.then(|| repo.to_owned())
}

/// What may be handed to `ssh -G`: not starting with `-`, so never an option.
pub fn plain_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// The `hostname` line of `ssh -G`.
pub fn parse_ssh_hostname(out: &str) -> Option<String> {
    out.lines()
        .find_map(|l| l.strip_prefix("hostname "))
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .map(str::to_owned)
}

/// `ssh -G` only reads the configuration.
const SSH_TIMEOUT: Duration = Duration::from_secs(3);

/// `ssh -G -- <host>` connects to nothing; `Match exec` lines of the user's own configuration run,
/// as for any `ssh`. None when `host` is no [`plain_host`].
pub fn ssh_hostname_using(ssh: &Path, host: &str) -> Option<String> {
    if !plain_host(host) {
        return None;
    }
    let args = proc::args(&["-G"], &[host.as_ref()]);
    let spec = Spec::new(ssh, args, Path::new("/"), SSH_TIMEOUT, 256 * 1024);
    let out = proc::run(&spec).ok()?;
    out.success()
        .then(|| parse_ssh_hostname(&String::from_utf8_lossy(&out.stdout)))
        .flatten()
}

/// `ssh -G` runs for one read of a project's remotes.
const MAX_SSH_LOOKUPS: usize = 8;

/// At most [`MAX_SSH_LOOKUPS`] runs, each host once, for the life of the returned function.
pub(crate) fn ssh_lookup() -> impl Fn(&str) -> Option<String> {
    use std::cell::RefCell;
    use std::collections::HashMap;
    let ssh = find_ssh();
    let seen: RefCell<HashMap<String, Option<String>>> = RefCell::default();
    move |host: &str| {
        let ssh = ssh.as_deref()?;
        if let Some(known) = seen.borrow().get(host) {
            return known.clone();
        }
        if seen.borrow().len() >= MAX_SSH_LOOKUPS {
            return None;
        }
        let name = ssh_hostname_using(ssh, host);
        seen.borrow_mut().insert(host.to_owned(), name.clone());
        name
    }
}

/// Each one costs a notifications request per read.
pub const MAX_REPOS: usize = 10;

/// `origin`'s first, then the others in Git's order, each once (GitHub's names are
/// case-insensitive).
pub fn project_repos_via(remotes: &[(String, String)], ssh_hostname: SshHostname) -> Vec<String> {
    let mut ordered: Vec<&(String, String)> = remotes.iter().collect();
    ordered.sort_by_key(|(name, _)| name != "origin");
    let mut repos: Vec<String> = Vec::new();
    for (_, url) in ordered {
        if let Some(repo) = github_repo_via(url, ssh_hostname) {
            if !repos.iter().any(|r| r.eq_ignore_ascii_case(&repo)) {
                repos.push(repo);
            }
        }
    }
    repos.truncate(MAX_REPOS);
    repos
}

/// With SSH host aliases resolved.
pub fn remote_matches_via(urls: &[String], repo: &str, ssh_hostname: SshHostname) -> bool {
    urls.iter()
        .filter_map(|u| github_repo_via(u, ssh_hostname))
        .any(|r| r.eq_ignore_ascii_case(repo))
}
