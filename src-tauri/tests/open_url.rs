//! Links opened from a Markdown preview (REQ-SEC-06, AC-M3-21): only http, https and mailto.

use kodare_lib::open_url::checked_url;

#[test]
fn only_web_and_mail_links_open() {
    for ok in [
        "https://example.com/a?b=c#d",
        "HTTP://EXAMPLE.COM",
        "mailto:a@b.c",
    ] {
        assert_eq!(checked_url(ok).unwrap(), ok);
    }
    for bad in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "data:text/html,x",
        "smb://host/share",
        "https://a b",
        "https://a\nb",
        "https://a\u{1b}b",
        "",
    ] {
        assert_eq!(checked_url(bad).unwrap_err().kind(), "Invalid", "{bad:?}");
    }
    assert!(checked_url(&format!("https://x/{}", "a".repeat(9000))).is_err());
}

#[test]
fn mail_links_set_only_header_fields() {
    for ok in [
        "mailto:a@b.c?subject=Hi&body=x",
        "mailto:a@b.c?CC=d@e.f&bcc=g@h.i",
        "mailto:a@b.c?",
    ] {
        assert!(checked_url(ok).is_ok(), "{ok}");
    }
    for bad in [
        "mailto:a@b.c?attach=/home/u/.ssh/id_rsa",
        "mailto:a@b.c?subject=x&Attachment=/etc/passwd",
        "mailto:a@b.c?%61ttach=/etc/passwd",
        "mailto:a@b.c?x-unknown=1",
        "mailto:a@b.c?%e2%82%ac=1",
    ] {
        assert!(checked_url(bad).is_err(), "{bad}");
    }
}
