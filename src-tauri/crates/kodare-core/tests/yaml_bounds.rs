//! Hostile YAML is rejected with bounded memory (T-DEC-03, AC-M6-02): a counting allocator records the peak of live
//! heap bytes while each document is parsed. One test in this binary, so no other test allocates meanwhile.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use kodare_core::decisions::yaml::{parse_node, YamlErrorCode, MAX_BYTES};

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: forwarded unchanged to the system allocator.
        let p = unsafe { System.alloc(layout) };
        if !p.is_null() {
            let now = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: forwarded unchanged to the system allocator.
        unsafe { System.dealloc(ptr, layout) };
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
    }
}

#[global_allocator]
static ALLOC: Counting = Counting;

/// Parses `doc` and returns the error code, the peak extra heap bytes and the time taken.
fn measure(doc: &[u8]) -> (Option<YamlErrorCode>, usize, Duration) {
    let base = LIVE.load(Ordering::Relaxed);
    PEAK.store(base, Ordering::Relaxed);
    let start = Instant::now();
    let result = parse_node(doc);
    let took = start.elapsed();
    let code = result.as_ref().err().map(|e| e.code);
    drop(result);
    (code, PEAK.load(Ordering::Relaxed) - base, took)
}

const MIB: usize = 1024 * 1024;

#[test]
fn hostile_documents_are_rejected_with_bounded_memory_and_time() {
    let mut laughs = String::from("a0: &a0 [lol, lol, lol, lol, lol, lol, lol, lol, lol]\n");
    for i in 1..=9 {
        let p = i - 1;
        laughs.push_str(&format!(
            "a{i}: &a{i} [*a{p}, *a{p}, *a{p}, *a{p}, *a{p}, *a{p}, *a{p}, *a{p}, *a{p}]\n"
        ));
    }
    // The aliases first, anchors defined once at the top: still rejected at the first anchor.
    let mut wide = String::from("x: &x [");
    wide.push_str(&"lol, ".repeat(10_000));
    wide.push_str("]\ny: [");
    wide.push_str(&"*x, ".repeat(10_000));
    wide.push_str("]\n");

    let too_large = vec![b'a'; MAX_BYTES + 1];
    let deep_flow = format!(
        "{}{}",
        "[".repeat(MAX_BYTES / 2 - 1),
        "]".repeat(MAX_BYTES / 2 - 1)
    );
    let deep_block: String = (0..400).map(|i| format!("{}k:\n", " ".repeat(i))).collect();

    for (name, doc, want) in [
        ("billion laughs", laughs.into_bytes(), YamlErrorCode::Alias),
        ("wide aliases", wide.into_bytes(), YamlErrorCode::Alias),
        ("256 KiB + 1", too_large, YamlErrorCode::TooLarge),
        ("deep flow", deep_flow.into_bytes(), YamlErrorCode::Depth),
        ("deep block", deep_block.into_bytes(), YamlErrorCode::Depth),
    ] {
        assert!(doc.len() <= MAX_BYTES + 1, "{name}");
        let (code, peak, took) = measure(&doc);
        eprintln!("{name}: peak {peak} bytes, {took:?}");
        assert_eq!(code, Some(want), "{name}");
        assert!(peak < 16 * MIB, "{name}: {peak} bytes");
        assert!(took < Duration::from_millis(50), "{name}: {took:?}");
    }

    // A legitimate document at the cap: the tree costs a small multiple of the input.
    let many: String = (0..(MAX_BYTES / 16))
        .map(|i| format!("k{i:06}: v{i:05}\n"))
        .collect();
    assert_eq!(many.len(), MAX_BYTES);
    let (code, peak, _) = measure(many.as_bytes());
    assert_eq!(code, None);
    assert!(peak < 32 * MIB, "{peak} bytes");
}
