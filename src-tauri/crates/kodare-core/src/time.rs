//! The clock, dates (H. Hinnant's algorithms) and times as text. For a duration use
//! `std::time::Instant`: the wall clock here can be set back.

use std::time::{SystemTime, UNIX_EPOCH};

/// Negative before the epoch.
pub fn nanos(t: SystemTime) -> i128 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    }
}

/// 0 before the epoch.
pub fn ms(t: SystemTime) -> i64 {
    (nanos(t).max(0) / 1_000_000) as i64
}

pub fn now_ms() -> i64 {
    ms(SystemTime::now())
}

/// Days from 1970-01-01.
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `YYYY-MM-DDThh:mm:ss`.
pub fn date_time(secs: i64) -> String {
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// In the local time zone.
pub fn local_date_time(t: SystemTime) -> String {
    let secs = ms(t) / 1000;
    date_time(secs + local_offset(secs))
}

/// Whole seconds (`2026-11-28T14:05:00Z`); a time before the epoch is the epoch.
pub fn rfc3339_utc(t: SystemTime) -> String {
    rfc3339_ms(ms(t))
}

/// Takes whatever a file says: a `SystemTime` made of it can overflow.
pub fn rfc3339_ms(ms: i64) -> String {
    format!("{}Z", date_time(ms.max(0) / 1000))
}

/// Seconds from UTC at Unix time `secs`; 0 when it cannot be read.
#[cfg(unix)]
pub fn local_offset(secs: i64) -> i64 {
    // `time_t` and `c_long` are i64 on the 64-bit targets Kodare builds for.
    let t = secs as libc::time_t;
    // SAFETY: `tm` is plain data, zeroed, and filled by localtime_r, which is thread-safe.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: valid pointers to a `time_t` and a `tm` for the call.
    let filled = unsafe { !libc::localtime_r(&t, &mut tm).is_null() };
    if filled {
        tm.tm_gmtoff as i64
    } else {
        0
    }
}

/// Seconds from UTC at Unix time `secs`; 0 when it cannot be read. By the system's rules for that
/// date.
#[cfg(windows)]
pub fn local_offset(secs: i64) -> i64 {
    use crate::platform::EPOCH_TICKS;
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::{
        FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
    };
    let ticks = secs.saturating_mul(10_000_000).saturating_add(EPOCH_TICKS);
    let ft = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    // SAFETY: plain data, filled by the calls below; every pointer is valid for its call.
    unsafe {
        let mut utc: SYSTEMTIME = std::mem::zeroed();
        let mut local: SYSTEMTIME = std::mem::zeroed();
        let mut back: FILETIME = std::mem::zeroed();
        if FileTimeToSystemTime(&ft, &mut utc) == 0
            || SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) == 0
            || SystemTimeToFileTime(&local, &mut back) == 0
        {
            return 0;
        }
        let local_ticks = (i64::from(back.dwHighDateTime) << 32) | i64::from(back.dwLowDateTime);
        (local_ticks - ticks) / 10_000_000
    }
}

/// `YYYY-MM-DDTHH:MM:SS[.f…](Z|±HH:MM)`, fields in range as in the pattern of the decisions' JSON schemas: the
/// day is not checked against the month.
pub fn is_time(s: &str) -> bool {
    let b = s.as_bytes();
    let num = |i: usize, n: usize| -> Option<u32> {
        let d = b.get(i..i + n)?;
        d.iter()
            .all(u8::is_ascii_digit)
            .then(|| d.iter().fold(0, |a, &c| a * 10 + u32::from(c - b'0')))
    };
    let at = |i: usize, c: u8| b.get(i) == Some(&c);
    let date_time = (|| {
        let (_, mo, d) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
        let (h, mi, sec) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
        let seps = at(4, b'-') && at(7, b'-') && at(10, b'T') && at(13, b':') && at(16, b':');
        Some(
            seps && (1..=12).contains(&mo)
                && (1..=31).contains(&d)
                && h <= 23
                && mi <= 59
                && sec <= 60,
        )
    })();
    if date_time != Some(true) {
        return false;
    }
    let mut i = 19;
    if at(i, b'.') {
        let digits = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        i += 1 + digits;
    }
    match b.get(i) {
        Some(b'Z') => i + 1 == b.len(),
        Some(b'+' | b'-') => {
            i + 6 == b.len()
                && at(i + 3, b':')
                && num(i + 1, 2).is_some_and(|h| h <= 23)
                && num(i + 4, 2).is_some_and(|m| m <= 59)
        }
        _ => false,
    }
}

/// Nanoseconds since the Unix epoch of a time the validator accepts; None for anything else.
pub fn instant(s: &str) -> Option<i128> {
    if !is_time(s) {
        return None;
    }
    let b = s.as_bytes();
    let num = |i: usize, n: usize| -> i64 {
        b[i..i + n]
            .iter()
            .fold(0i64, |a, &c| a * 10 + i64::from(c - b'0'))
    };
    let days = days_from_civil(num(0, 4), num(5, 2), num(8, 2));
    let secs = days * 86_400 + num(11, 2) * 3600 + num(14, 2) * 60 + num(17, 2);
    let mut i = 19;
    let mut nanos: i128 = 0;
    if b[i] == b'.' {
        let digits: Vec<u8> = b[i + 1..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .copied()
            .collect();
        for k in 0..9 {
            nanos = nanos * 10 + i128::from(digits.get(k).map_or(0, |c| c - b'0'));
        }
        i += 1 + digits.len();
    }
    let offset = match b[i] {
        b'Z' => 0,
        sign => {
            let o = num(i + 1, 2) * 3600 + num(i + 4, 2) * 60;
            if sign == b'-' {
                -o
            } else {
                o
            }
        }
    };
    Some(i128::from(secs - offset) * 1_000_000_000 + nanos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_time_is_read_with_its_offset_and_no_other_form_is() {
        let utc = "2026-11-28T12:30:45Z";
        let secs = 1_795_869_045;
        assert_eq!(rfc3339_utc(UNIX_EPOCH + Duration::from_secs(secs)), utc);
        for same in [
            utc,
            "2026-11-28T13:30:45+01:00",
            "2026-11-28T07:00:45-05:30",
        ] {
            assert_eq!(instant(same), Some(i128::from(secs) * 1_000_000_000));
        }
        for bad in [
            "2026-11-28 14:05:00Z",
            "2026-11-28T14:05:00",
            "2026-13-28T14:05:00Z",
            "2026-11-28T24:00:00Z",
            "2026-11-28T14:05:00.Z",
            "2026-11-28T14:05:00+0100",
            "2026-11-28T14:05:00+01:00x",
        ] {
            assert!(!is_time(bad) && instant(bad).is_none(), "{bad}");
        }
    }
}
