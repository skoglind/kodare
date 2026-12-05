//! Renames one file inside a .deb or an .rpm that the Tauri bundler wrote (TASK-000125).
//!
//! The bundler installs the desktop entry as `<productName>.desktop` (`Kodare.desktop`) and has no setting for the
//! name, while the windows' app id is `app.kodare.Kodare` (TASK-000043): KWin looks the app id up as a desktop file
//! name, so the title bar showed a generic icon. `build/release.sh` runs this on the packages it built, so they install
//! `/usr/share/applications/app.kodare.Kodare.desktop` instead; an upgrade from a package that had `Kodare.desktop`
//! removes the old file (the new package no longer owns it).
//!
//! Only what the bundler writes is handled; anything else is refused rather than dropped:
//!
//! - a .deb: `debian-binary`, `control.tar.gz` and `data.tar.gz` (gzip). The data entry is renamed with its header
//!   (mode, owner, mtime) unchanged, and its line in `control.tar.gz`'s `md5sums` (the content, so the sum, is the
//!   same). Every other member is copied byte for byte.
//! - an .rpm: regular files only (no directories, links, ghosts, config or doc files, capabilities), no scriptlets or
//!   triggers. It is rebuilt with the same name, epoch, version, release, arch, licence, summary, description, URL,
//!   vendor, packager, group, build time, dependencies and payload compression, and the same files with the same
//!   content, permissions, owner and mtime — the one path changed. [`rename_in_rpm`] reads the result back and checks
//!   all of that. The result is unsigned (the release workflow signs the RPM afterwards, `build/rpm-repo.sh sign`).

use std::io::{self, Read, Write};

use rpm::{
    CompressionType, CompressionWithLevel, Dependency, FileFlags, FileOptions, FileType, Package,
    PackageBuilder, PackageMetadata,
};

/// An error with what went wrong, for the command line.
pub type Result<T> = std::result::Result<T, String>;

fn ctx<E: std::fmt::Display>(what: &str) -> impl FnOnce(E) -> String + '_ {
    move |e| format!("{what}: {e}")
}

/// A path inside a package as given on the command line (`/usr/share/…`), without its leading `/`.
fn relative(path: &str) -> Result<&str> {
    let rel = path
        .strip_prefix('/')
        .ok_or_else(|| format!("{path}: not an absolute path"))?;
    if rel.is_empty()
        || rel
            .split('/')
            .any(|c| c.is_empty() || c == "." || c == "..")
    {
        return Err(format!("{path}: not a plain path"));
    }
    Ok(rel)
}

/// The .deb `input` with the file `from` renamed to `to` (absolute paths, `/usr/share/applications/Kodare.desktop`).
pub fn rename_in_deb(input: &[u8], from: &str, to: &str) -> Result<Vec<u8>> {
    let (from, to) = (relative(from)?, relative(to)?);
    let mut archive = ar::Archive::new(input);
    let mut out = ar::Builder::new(Vec::new());
    let (mut data_done, mut control_done) = (false, false);
    while let Some(entry) = archive.next_entry() {
        let mut entry = entry.map_err(ctx("the .deb's ar archive"))?;
        let header = entry.header().clone();
        let name = String::from_utf8_lossy(header.identifier()).into_owned();
        let mut body = Vec::new();
        entry
            .read_to_end(&mut body)
            .map_err(ctx("the .deb's ar archive"))?;
        let body = match name.as_str() {
            "debian-binary" => body,
            "control.tar.gz" => {
                control_done = true;
                rewrite_tar_gz(&body, |path, content| {
                    let md5sums = path.trim_start_matches("./") == "md5sums";
                    let content = md5sums
                        .then(|| rename_md5sums(content, from, to))
                        .transpose()?;
                    Ok((path.to_owned(), content))
                })
                .map_err(ctx("control.tar.gz"))?
            }
            "data.tar.gz" => {
                data_done = true;
                let mut renamed = 0;
                let mut clash = false;
                let out = rewrite_tar_gz(&body, |path, _| {
                    let plain = path.trim_start_matches("./");
                    if plain == to {
                        clash = true;
                    }
                    if plain != from {
                        return Ok((path.to_owned(), None));
                    }
                    renamed += 1;
                    // The same form as the original (the bundler writes no leading "./").
                    Ok((format!("{}{to}", &path[..path.len() - plain.len()]), None))
                })
                .map_err(ctx("data.tar.gz"))?;
                if clash {
                    return Err(format!("the .deb already has /{to}"));
                }
                if renamed != 1 {
                    return Err(format!("the .deb has no /{from}"));
                }
                out
            }
            other => {
                return Err(format!(
                    "the .deb has a member this tool does not know: {other}"
                ))
            }
        };
        let mut header = ar::Header::new(header.identifier().to_vec(), body.len() as u64);
        let original = entry.header();
        header.set_mtime(original.mtime());
        header.set_uid(original.uid());
        header.set_gid(original.gid());
        header.set_mode(original.mode());
        out.append(&header, body.as_slice())
            .map_err(ctx("writing the .deb"))?;
    }
    if !(data_done && control_done) {
        return Err("the .deb has no control.tar.gz or data.tar.gz".into());
    }
    out.into_inner().map_err(ctx("writing the .deb"))
}

/// `md5sums` with the line of `from` naming `to` (both relative, as the file lists them).
fn rename_md5sums(content: &[u8], from: &str, to: &str) -> Result<Vec<u8>> {
    let text = std::str::from_utf8(content).map_err(ctx("md5sums"))?;
    let mut found = 0;
    let mut out = String::with_capacity(text.len() + to.len());
    for line in text.lines() {
        match line.split_once("  ") {
            Some((sum, path)) if path.trim_start_matches("./") == from => {
                found += 1;
                out.push_str(&format!("{sum}  {to}\n"));
            }
            Some((_, path)) if path.trim_start_matches("./") == to => {
                return Err(format!("md5sums already lists {to}"))
            }
            _ => {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    if found != 1 {
        return Err(format!("md5sums does not list {from}"));
    }
    Ok(out.into_bytes())
}

/// A .tar.gz with each entry passed through `change(path, content)`: its new path, and new content or None to keep
/// it. Headers (mode, owner, mtime, type) are kept; the size follows the content.
fn rewrite_tar_gz(
    input: &[u8],
    mut change: impl FnMut(&str, &[u8]) -> Result<(String, Option<Vec<u8>>)>,
) -> Result<Vec<u8>> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(input));
    let mut out = tar::Builder::new(flate2::write::GzEncoder::new(
        Vec::new(),
        flate2::Compression::default(),
    ));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?;
        let path = path
            .to_str()
            .ok_or_else(|| format!("a non-UTF-8 path: {}", path.display()))?
            .to_owned();
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) {
            return Err(format!("{path}: neither a file nor a folder"));
        }
        let mut content = Vec::new();
        entry.read_to_end(&mut content).map_err(|e| e.to_string())?;
        let (new_path, new_content) = change(&path, &content)?;
        let content = new_content.unwrap_or(content);
        let mut header = entry.header().clone();
        header.set_size(content.len() as u64);
        out.append_data(&mut header, &new_path, content.as_slice())
            .map_err(|e| e.to_string())?;
    }
    let gz = out.into_inner().map_err(|e| e.to_string())?;
    gz.finish().map_err(|e| e.to_string())
}

/// A file of an .rpm, as [`rename_in_rpm`] compares the package before and after.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpmFile {
    pub path: String,
    pub permissions: u16,
    pub user: String,
    pub group: String,
    pub mtime: u32,
    pub content: Vec<u8>,
}

/// What an .rpm says about itself, as [`rename_in_rpm`] compares the package before and after.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpmSummary {
    pub nevra: String,
    pub license: String,
    pub summary: String,
    pub description: Option<String>,
    pub url: Option<String>,
    pub vendor: Option<String>,
    pub packager: Option<String>,
    pub group: Option<String>,
    pub build_time: u64,
    pub compression: String,
    pub requires: Vec<String>,
    pub provides: Vec<String>,
    pub recommends: Vec<String>,
    pub suggests: Vec<String>,
    pub conflicts: Vec<String>,
    pub obsoletes: Vec<String>,
    pub files: Vec<RpmFile>,
}

fn optional(r: std::result::Result<&str, rpm::Error>) -> Result<Option<String>> {
    match r {
        Ok(s) => Ok(Some(s.to_owned())),
        Err(rpm::Error::TagNotFound(_)) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn dep_list(deps: std::result::Result<Vec<Dependency>, rpm::Error>) -> Result<Vec<String>> {
    let mut list: Vec<String> = deps
        .map_err(|e| e.to_string())?
        .iter()
        .map(|d| format!("{} {:?} {}", d.name, d.flags, d.version))
        .collect();
    list.sort();
    Ok(list)
}

/// Reads an .rpm's metadata and files (and refuses what this tool does not rebuild).
pub fn summarize_rpm(pkg: &Package) -> Result<RpmSummary> {
    let m = &pkg.metadata;
    refuse_unsupported(m)?;
    let mut files = Vec::new();
    for file in pkg.files().map_err(ctx("the payload"))? {
        let file = file.map_err(ctx("the payload"))?;
        let meta = &file.metadata;
        let path = meta.path();
        let path = path
            .to_str()
            .ok_or_else(|| format!("a non-UTF-8 path: {}", path.display()))?
            .to_owned();
        if meta.mode().file_type() != FileType::Regular {
            return Err(format!("{path}: not a regular file"));
        }
        if meta.flags() != FileFlags::empty() || meta.caps().is_some_and(|c| !c.is_empty()) {
            return Err(format!("{path}: has file flags or capabilities"));
        }
        files.push(RpmFile {
            permissions: meta.mode().permissions(),
            user: meta.user().to_owned(),
            group: meta.group().to_owned(),
            mtime: meta.modified_at().into(),
            content: file
                .content()
                .ok_or_else(|| format!("{path}: no content in the payload"))?
                .to_vec(),
            path,
        });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(RpmSummary {
        nevra: m.get_nevra().map_err(|e| e.to_string())?.to_string(),
        license: m.get_license().map_err(|e| e.to_string())?.to_owned(),
        summary: m.get_summary().map_err(|e| e.to_string())?.to_owned(),
        description: optional(m.get_description())?,
        url: optional(m.get_url())?,
        vendor: optional(m.get_vendor())?,
        packager: optional(m.get_packager())?,
        group: optional(m.get_group())?,
        build_time: m.get_build_time().map_err(|e| e.to_string())?,
        compression: m
            .get_payload_compressor()
            .map_err(|e| e.to_string())?
            .to_string(),
        requires: dep_list(m.get_requires())?,
        provides: dep_list(m.get_provides())?,
        recommends: dep_list(m.get_recommends())?,
        suggests: dep_list(m.get_suggests())?,
        conflicts: dep_list(m.get_conflicts())?,
        obsoletes: dep_list(m.get_obsoletes())?,
        files,
    })
}

fn refuse_unsupported(m: &PackageMetadata) -> Result<()> {
    let scripts = [
        m.get_pre_install_script(),
        m.get_post_install_script(),
        m.get_pre_uninstall_script(),
        m.get_post_uninstall_script(),
        m.get_pre_trans_script(),
        m.get_post_trans_script(),
        m.get_verify_script(),
    ];
    for s in scripts {
        match s {
            Err(rpm::Error::TagNotFound(_)) => {}
            Ok(_) => return Err("the .rpm has a scriptlet (not rebuilt by this tool)".into()),
            Err(e) => return Err(e.to_string()),
        }
    }
    let triggers = m.get_triggers().map_err(|e| e.to_string())?.len()
        + m.get_file_triggers().map_err(|e| e.to_string())?.len()
        + m.get_trans_file_triggers()
            .map_err(|e| e.to_string())?
            .len();
    if triggers > 0 {
        return Err("the .rpm has triggers (not rebuilt by this tool)".into());
    }
    if !m.get_enhances().map_err(|e| e.to_string())?.is_empty()
        || !m.get_supplements().map_err(|e| e.to_string())?.is_empty()
    {
        return Err("the .rpm has Enhances or Supplements (not rebuilt by this tool)".into());
    }
    if !m
        .get_changelog_entries()
        .map_err(|e| e.to_string())?
        .is_empty()
    {
        return Err("the .rpm has a changelog (not rebuilt by this tool)".into());
    }
    Ok(())
}

/// The dependencies the builder adds by itself (rpmlib features, the package's own name), left out when copying.
fn automatic(dep: &Dependency, name: &str) -> bool {
    dep.name.starts_with("rpmlib(") || dep.name == name || dep.name.starts_with(&format!("{name}("))
}

/// The .rpm `pkg` rebuilt with the file `from` named `to` (absolute paths), checked against the original.
pub fn rename_in_rpm(pkg: &Package, from: &str, to: &str) -> Result<Package> {
    relative(from)?;
    relative(to)?;
    let before = summarize_rpm(pkg)?;
    if !before.files.iter().any(|f| f.path == from) {
        return Err(format!("the .rpm has no {from}"));
    }
    if before.files.iter().any(|f| f.path == to) {
        return Err(format!("the .rpm already has {to}"));
    }
    let m = &pkg.metadata;
    let name = m.get_name().map_err(|e| e.to_string())?;
    let compression = match m.get_payload_compressor().map_err(|e| e.to_string())? {
        // The bundler's default (tauri.conf.json sets no compression): gzip at level 6.
        CompressionType::Gzip => CompressionWithLevel::Gzip(6),
        CompressionType::None => CompressionWithLevel::None,
        other => return Err(format!("payload compression {other} is not supported here")),
    };
    let config = rpm::BuildConfig::default()
        .compression(compression)
        .source_date(u32::try_from(before.build_time).map_err(ctx("the build time"))?);
    let mut b = PackageBuilder::new(
        name,
        m.get_version().map_err(|e| e.to_string())?,
        &before.license,
        m.get_arch().map_err(|e| e.to_string())?,
        &before.summary,
    );
    b.using_config(config)
        .release(m.get_release().map_err(|e| e.to_string())?);
    match m.get_epoch() {
        Ok(e) => {
            b.epoch(e);
        }
        Err(rpm::Error::TagNotFound(_)) => {}
        Err(e) => return Err(e.to_string()),
    }
    if let Some(d) = &before.description {
        b.description(d);
    }
    if let Some(u) = &before.url {
        b.url(u);
    }
    if let Some(v) = &before.vendor {
        b.vendor(v);
    }
    if let Some(p) = &before.packager {
        b.packager(p);
    }
    if let Some(g) = &before.group {
        b.group(g);
    }
    if let Ok(host) = m.get_build_host() {
        b.build_host(host);
    }
    for d in m.get_requires().map_err(|e| e.to_string())? {
        if !automatic(&d, name) {
            b.requires(d);
        }
    }
    for d in m.get_provides().map_err(|e| e.to_string())? {
        if !automatic(&d, name) {
            b.provides(d);
        }
    }
    for d in m.get_recommends().map_err(|e| e.to_string())? {
        b.recommends(d);
    }
    for d in m.get_suggests().map_err(|e| e.to_string())? {
        b.suggests(d);
    }
    for d in m.get_conflicts().map_err(|e| e.to_string())? {
        b.conflicts(d);
    }
    for d in m.get_obsoletes().map_err(|e| e.to_string())? {
        b.obsoletes(d);
    }
    for f in &before.files {
        let path = if f.path == from { to } else { &f.path };
        let options = FileOptions::new(path)
            .permissions(f.permissions)
            .user(&f.user)
            .group(&f.group)
            .modified_at(f.mtime.into());
        b.with_file_contents(f.content.clone(), options)
            .map_err(ctx(path))?;
    }
    let out = b.build().map_err(ctx("building the .rpm"))?;

    // Read it back: everything as before, the one path changed.
    let written = {
        let mut bytes = Vec::new();
        out.write(&mut bytes).map_err(ctx("writing the .rpm"))?;
        Package::parse(&mut io::Cursor::new(bytes)).map_err(ctx("reading the new .rpm back"))?
    };
    let after = summarize_rpm(&written)?;
    let mut expected = before.clone();
    for f in &mut expected.files {
        if f.path == from {
            f.path = to.to_owned();
        }
    }
    expected.files.sort_by(|a, b| a.path.cmp(&b.path));
    if after != expected {
        return Err(format!(
            "the rebuilt .rpm differs from the original beyond the rename:\nbefore: {expected:#?}\nafter: {after:#?}"
        ));
    }
    Ok(written)
}

/// Renames `from` to `to` in the package file at `path` (an .rpm or a .deb, by its name), replacing the file.
pub fn rename_in_file(path: &std::path::Path, from: &str, to: &str) -> Result<()> {
    let name = path.to_string_lossy();
    let bytes = std::fs::read(path).map_err(ctx(&name))?;
    let out = if name.ends_with(".deb") {
        rename_in_deb(&bytes, from, to)?
    } else if name.ends_with(".rpm") {
        let pkg = Package::parse(&mut io::Cursor::new(bytes)).map_err(ctx(&name))?;
        let mut out = Vec::new();
        rename_in_rpm(&pkg, from, to)?
            .write(&mut out)
            .map_err(ctx(&name))?;
        out
    } else {
        return Err(format!("{name}: neither an .rpm nor a .deb"));
    };
    let tmp = path.with_extension("repack.tmp");
    let write = || -> io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&out)?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{name}: {e}")
    })
}
