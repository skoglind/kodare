//! The icon and its menu as the desktop asks for them: `org.kde.StatusNotifierItem` and `com.canonical.dbusmenu`. GNOME shows
//! them only with an extension.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use kodare_core::sync::lock;
use zbus::wire::StructureBuilder;
use zbus::{fdo, Connection, ObjectPath, OwnedVariant, Variant};

use super::face::{Action, Face, Item};
use super::icon::{pixmaps, Pixmap};
use crate::platform::session_bus;
use crate::service::doing::Doing;

const ITEM: &str = "/StatusNotifierItem";
const MENU: &str = "/MenuBar";
const WATCHER: &str = "org.kde.StatusNotifierWatcher";

/// What was chosen, and the desktop's token that lets a window come to the front.
type Act = Arc<dyn Fn(Action, Option<String>) + Send + Sync>;

struct Shown {
    face: Face,
    menu: Vec<Numbered>,
    /// The highest that was ever given.
    last: i32,
    revision: u32,
    /// For the next choice.
    token: Option<String>,
}

type State = Arc<Mutex<Shown>>;

pub struct Icon {
    bus: Connection,
    state: State,
    /// The watcher that knows of it.
    known_to: Option<String>,
}

impl Icon {
    /// On the user's session bus. `id`: the build's name.
    pub fn new(id: &str, face: Face, act: Act) -> zbus::Result<Icon> {
        let mut last = 0;
        let state = Arc::new(Mutex::new(Shown {
            menu: numbered(&face.menu, &[], &mut last),
            last,
            face,
            revision: 1,
            token: None,
        }));
        let item = StatusItem {
            id: id.to_owned(),
            state: state.clone(),
            act: act.clone(),
        };
        let menu = Menu {
            state: state.clone(),
            act,
        };
        let bus = session_bus::within(session_bus::ANSWER_WITHIN)
            .serve_at(ITEM, item)
            .serve_at(MENU, menu);
        let bus = zbus::block_on(bus.build())?;
        Ok(Icon {
            bus,
            state,
            known_to: None,
        })
    }

    /// Makes itself known, again when the desktop's panel has started anew. False: this desktop shows no such icons now.
    pub fn is_shown(&mut self) -> bool {
        let owner = self.owner().ok();
        if owner.is_some() && owner != self.known_to {
            let known = zbus::block_on(self.bus.call_method(
                Some(WATCHER),
                "/StatusNotifierWatcher",
                Some(WATCHER),
                "RegisterStatusNotifierItem",
                &ITEM,
            ));
            if known.is_err() {
                return false;
            }
        }
        self.known_to = owner;
        self.known_to.is_some()
    }

    fn owner(&self) -> zbus::Result<String> {
        zbus::block_on(async {
            let bus = fdo::DBusProxy::new(&self.bus).await?;
            Ok(bus.get_name_owner(WATCHER.try_into()?).await?.to_string())
        })
    }

    pub fn show(&self, face: Face) {
        let (revision, status) = {
            let mut shown = lock(&self.state);
            if shown.face == face {
                return;
            }
            let shown = &mut *shown;
            shown.menu = numbered(&face.menu, &shown.menu, &mut shown.last);
            shown.face = face;
            shown.revision += 1;
            (shown.revision, status(&shown.face))
        };
        let item = "org.kde.StatusNotifierItem";
        let menu = "com.canonical.dbusmenu";
        let all = None::<&str>;
        let bus = &self.bus;
        zbus::block_on(async {
            for signal in ["NewIcon", "NewToolTip"] {
                let _ = bus.emit_signal(all, ITEM, item, signal, &()).await;
            }
            let _ = bus.emit_signal(all, ITEM, item, "NewStatus", &status).await;
            let _ = bus
                .emit_signal(all, MENU, menu, "LayoutUpdated", &(revision, 0i32))
                .await;
        });
    }
}

fn status(face: &Face) -> &'static str {
    match face.doing {
        Doing::Asks => "NeedsAttention",
        _ => "Active",
    }
}

struct StatusItem {
    id: String,
    state: State,
    act: Act,
}

#[zbus::interface(name = "org.kde.StatusNotifierItem")]
impl StatusItem {
    #[zbus(property)]
    fn category(&self) -> &str {
        "ApplicationStatus"
    }

    #[zbus(property)]
    fn id(&self) -> &str {
        &self.id
    }

    #[zbus(property)]
    fn title(&self) -> &str {
        "Kodare"
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        status(&lock(&self.state).face)
    }

    /// Empty: the picture is sent.
    #[zbus(property)]
    fn icon_name(&self) -> &str {
        ""
    }

    #[zbus(property)]
    fn icon_pixmap(&self) -> Vec<Pixmap> {
        pixmaps(lock(&self.state).face.doing)
    }

    #[zbus(property)]
    fn attention_icon_name(&self) -> &str {
        ""
    }

    #[zbus(property)]
    fn attention_icon_pixmap(&self) -> Vec<Pixmap> {
        self.icon_pixmap()
    }

    /// The text may hold markup.
    #[zbus(property)]
    fn tool_tip(&self) -> (String, Vec<Pixmap>, String, String) {
        let lines = lock(&self.state).face.lines.clone();
        let text = match lines.is_empty() {
            true => "Nothing runs in the terminals".into(),
            false => lines.join("\n"),
        };
        let plain = text
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('\n', "<br>");
        (String::new(), Vec::new(), "Kodare".into(), plain)
    }

    /// A plain click opens the menu, where the panel goes by this.
    #[zbus(property)]
    fn item_is_menu(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn menu(&self) -> ObjectPath<'_> {
        ObjectPath::from_static_str_unchecked(MENU)
    }

    /// A click, in a panel that does not open the menu.
    fn activate(&self, _x: i32, _y: i32) {
        let token = lock(&self.state).token.take();
        (self.act)(Action::Open(super::face::Window::Main, None), token);
    }

    fn secondary_activate(&self, _x: i32, _y: i32) {}

    fn context_menu(&self, _x: i32, _y: i32) {}

    fn scroll(&self, _delta: i32, _orientation: &str) {}

    /// Comes before a click or a choice, on Wayland.
    fn provide_xdg_activation_token(&self, token: String) {
        lock(&self.state).token = Some(token);
    }
}

struct Menu {
    state: State,
    act: Act,
}

type Properties = HashMap<String, OwnedVariant>;
/// An entry with what is below it.
type Node = (i32, Properties, Vec<OwnedVariant>);

fn owned<'a>(value: impl Into<Variant<'a>>) -> OwnedVariant {
    // Fails only for a file descriptor.
    OwnedVariant::try_from(value.into()).unwrap_or_else(|_| OwnedVariant::from(false))
}

fn properties(item: &Item) -> Properties {
    let pair = |name: &str, value| (name.to_owned(), value);
    // An underscore would mark a key.
    let label = |text: &str| pair("label", owned(text.replace('_', "__")));
    match item {
        Item::Line => [pair("type", owned("separator"))].into(),
        Item::Entry(text, action) => [label(text), pair("enabled", owned(action.is_some()))].into(),
        Item::Menu(text, _) => [label(text), pair("children-display", owned("submenu"))].into(),
    }
}

struct Numbered {
    id: i32,
    /// 0: the menu itself.
    parent: i32,
    item: Item,
}

/// Whether a panel may take one for the other: it keeps an entry's kind, and what a new one with its number leaves out.
fn alike(one: &Item, other: &Item) -> bool {
    match (one, other) {
        (Item::Line, Item::Line) => true,
        (Item::Entry(a, _), Item::Entry(b, _)) | (Item::Menu(a, _), Item::Menu(b, _)) => a == b,
        _ => false,
    }
}

/// The entries in order. One that was there `before` keeps its number, any other gets one that was never used: a click in
/// a menu that is open while it changes reaches what is read there, or nothing.
fn numbered(menu: &[Item], before: &[Numbered], last: &mut i32) -> Vec<Numbered> {
    fn add(
        items: &[Item],
        parent: i32,
        before: &[Numbered],
        last: &mut i32,
        all: &mut Vec<Numbered>,
    ) {
        for item in items {
            let known = before.iter().find(|b| {
                b.parent == parent && alike(&b.item, item) && all.iter().all(|n| n.id != b.id)
            });
            let id = known.map_or_else(
                || {
                    *last += 1;
                    *last
                },
                |b| b.id,
            );
            all.push(Numbered {
                id,
                parent,
                item: item.clone(),
            });
            if let Item::Menu(_, below) = item {
                add(below, id, before, last, all);
            }
        }
    }
    let mut all = Vec::new();
    add(menu, 0, before, last, &mut all);
    all
}

fn node(all: &[Numbered], id: i32, depth: i32) -> Node {
    let own = all.iter().find(|n| n.id == id).map_or_else(
        || [("children-display".to_owned(), owned("submenu"))].into(),
        |n| properties(&n.item),
    );
    let below = all.iter().filter(|n| n.parent == id && depth != 0);
    let children = below.map(|child| {
        let (id, properties, children) = node(all, child.id, depth - 1);
        let built = StructureBuilder::new()
            .add_field(id)
            .add_field(properties)
            .add_field(children)
            .build();
        built.map_or_else(|_| owned(false), owned)
    });
    (id, own, children.collect())
}

#[zbus::interface(name = "com.canonical.dbusmenu")]
impl Menu {
    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }

    #[zbus(property)]
    fn text_direction(&self) -> &str {
        "ltr"
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        "normal"
    }

    #[zbus(property)]
    fn icon_theme_path(&self) -> Vec<String> {
        Vec::new()
    }

    /// `depth` -1: all of it.
    fn get_layout(&self, parent: i32, depth: i32, _names: Vec<String>) -> (u32, Node) {
        let shown = lock(&self.state);
        (shown.revision, node(&shown.menu, parent, depth))
    }

    fn get_group_properties(&self, ids: Vec<i32>, _names: Vec<String>) -> Vec<(i32, Properties)> {
        let shown = lock(&self.state);
        let asked = shown
            .menu
            .iter()
            .filter(|n| ids.is_empty() || ids.contains(&n.id));
        asked.map(|n| (n.id, properties(&n.item))).collect()
    }

    fn get_property(&self, id: i32, name: String) -> fdo::Result<OwnedVariant> {
        let shown = lock(&self.state);
        let found = shown.menu.iter().find(|n| n.id == id);
        found
            .and_then(|n| properties(&n.item).remove(&name))
            .ok_or_else(|| fdo::Error::InvalidArgs(format!("{id} has no {name}")))
    }

    fn event(&self, id: i32, kind: &str, _data: Variant<'_>, _at: u32) {
        if kind != "clicked" {
            return;
        }
        let (action, token) = {
            let mut shown = lock(&self.state);
            let action = shown.menu.iter().find_map(|n| match &n.item {
                Item::Entry(_, action) if n.id == id => action.clone(),
                _ => None,
            });
            (action, shown.token.take())
        };
        if let Some(action) = action {
            (self.act)(action, token);
        }
    }

    fn event_group(&self, events: Vec<(i32, String, OwnedVariant, u32)>) -> Vec<i32> {
        for (id, kind, data, at) in events {
            self.event(id, &kind, data.into(), at);
        }
        Vec::new()
    }

    fn about_to_show(&self, _id: i32) -> bool {
        false
    }

    fn about_to_show_group(&self, _ids: Vec<i32>) -> (Vec<i32>, Vec<i32>) {
        (Vec::new(), Vec::new())
    }
}
