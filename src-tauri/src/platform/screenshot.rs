//! A picture of the whole screen from the XDG desktop portal, which asks the user when the desktop wants that.

use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use kodare_terminals::platform::session_bus::next;
use zbus::{Connection, MessageStream, OwnedObjectPath, OwnedVariant, Proxy, Variant};

use super::portal::{PORTAL_PATH, PORTAL_SERVICE};

const SCREENSHOT: &str = "org.freedesktop.portal.Screenshot";
const REQUEST: &str = "org.freedesktop.portal.Request";

type Results = std::collections::HashMap<String, OwnedVariant>;

/// The file the desktop saved. Ok(None): the user said no. Blocks, at most `within`; not on the main thread.
pub fn take(within: Duration) -> Result<Option<PathBuf>, String> {
    let bus = zbus::block_on(Connection::session()).map_err(|e| e.to_string())?;
    let (told, answer) = mpsc::channel();
    let asking = bus.clone();
    std::thread::spawn(move || {
        let _ = told.send(ask(&asking).map_err(|e| e.to_string()));
    });
    let answer = answer.recv_timeout(within);
    // Ends a wait that is still under way.
    let _ = zbus::block_on(bus.close());
    let (code, uri) = answer.map_err(|_| "the desktop did not answer in time")??;
    match code {
        0 => tauri::Url::parse(&uri)
            .ok()
            .filter(|url| url.scheme() == "file")
            .and_then(|url| url.to_file_path().ok())
            .map(Some)
            .ok_or_else(|| "the desktop gave no file".into()),
        1 => Ok(None),
        // Also a no from an earlier time, which the desktop keeps and does not ask about again.
        _ => Err("the desktop did not allow it, or could not take it. If you have said no to it, allow it in the desktop's settings".into()),
    }
}

fn ask(bus: &Connection) -> zbus::Result<(u32, String)> {
    let token = format!("kodare_{}", uuid::Uuid::new_v4().simple());
    let options = std::collections::HashMap::from([
        ("handle_token", Variant::from(token.as_str())),
        ("interactive", Variant::from(false)),
    ]);
    let (mut answers, request) = zbus::block_on(async {
        // Before the call: the answer may come before the call's own.
        let rule = zbus::MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .sender(PORTAL_SERVICE)
            .interface(REQUEST)
            .member("Response")
            .build()?;
        let answers = MessageStream::for_match_rule(rule, bus, None).await?;
        let portal = Proxy::new(bus, PORTAL_SERVICE, PORTAL_PATH, SCREENSHOT).await?;
        let request: OwnedObjectPath = portal.call("Screenshot", &("", options)).await?;
        zbus::Result::Ok((answers, request))
    })?;
    while let Some(message) = next(&mut answers) {
        let message = message?;
        if message.header().path().map(|p| p.as_str()) != Some(request.as_str()) {
            continue;
        }
        let (code, results): (u32, Results) = message.body().deserialize()?;
        let uri = results
            .get("uri")
            .and_then(|v| v.downcast_ref::<String>().ok());
        return Ok((code, uri.unwrap_or_default()));
    }
    Err(zbus::Error::Failure("the session bus has ended".into()))
}
