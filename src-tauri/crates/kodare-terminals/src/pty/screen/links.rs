//! The addresses of the links on the screen (OSC 8). A cell holds only a number, so that all the text a program can
//! make the model keep is counted here.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

use alacritty_terminal::term::cell::Hyperlink;

/// Text kept, in bytes. Beyond it the oldest links go: their cells keep their text.
const KEPT: usize = 4 << 20;
/// What a link costs besides its text, about.
const OVERHEAD: usize = 256;

#[derive(PartialEq, Eq, Hash)]
struct Link {
    id: String,
    address: String,
}

impl Link {
    fn cost(&self) -> usize {
        OVERHEAD + self.id.len() + self.address.len()
    }
}

#[derive(Default)]
pub struct Links {
    /// By number, from `oldest`.
    kept: VecDeque<(Arc<Link>, Hyperlink)>,
    numbers: HashMap<Arc<Link>, usize>,
    oldest: usize,
    cost: usize,
}

impl Links {
    /// The mark for the cells of a link. The same link opened again has the same mark.
    pub fn open(&mut self, id: &str, address: &str) -> Hyperlink {
        let link = Arc::new(Link {
            id: id.to_owned(),
            address: address.to_owned(),
        });
        if let Some(number) = self.numbers.get(&link) {
            return self.kept[number - self.oldest].1.clone();
        }
        let number = self.oldest + self.kept.len();
        let mark = Hyperlink::new(Some(number), String::new());
        self.cost += link.cost();
        self.numbers.insert(link.clone(), number);
        self.kept.push_back((link, mark.clone()));
        while self.cost > KEPT {
            let Some((gone, _)) = self.kept.pop_front() else {
                break;
            };
            self.cost -= gone.cost();
            self.numbers.remove(&gone);
            self.oldest += 1;
        }
        mark
    }

    /// A mark's id, empty when the program gave none, and address.
    pub fn get(&self, mark: &Hyperlink) -> Option<(&str, &str)> {
        let number: usize = mark.id().parse().ok()?;
        let (link, _) = self.kept.get(number.checked_sub(self.oldest)?)?;
        Some((&link.id, &link.address))
    }
}
