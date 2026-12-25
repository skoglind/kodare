use std::sync::{Mutex, MutexGuard};

/// Goes on after a poisoned lock: a panic in one holder must not take down every later user of the
/// data.
pub fn lock<T: ?Sized>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
