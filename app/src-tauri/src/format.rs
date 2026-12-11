//! Number and time text for the tray menu; mirrors `app/src/lib/format.ts`.

pub fn compact(value: f64) -> String {
    if !value.is_finite() {
        return "—".to_owned();
    }
    let abs = value.abs();
    let sign = if value < 0.0 { "-" } else { "" };
    if abs < 1e4 {
        return format!("{sign}{}", grouped(abs.round() as u64));
    }
    const UNITS: [(f64, &str); 4] = [(1e3, "K"), (1e6, "M"), (1e9, "B"), (1e12, "T")];
    let mut index = if abs >= 1e12 {
        3
    } else if abs >= 1e9 {
        2
    } else if abs >= 1e6 {
        1
    } else {
        0
    };
    loop {
        let (divisor, suffix) = UNITS[index];
        let scaled = abs / divisor;
        let digits = if scaled >= 100.0 {
            0
        } else if scaled >= 10.0 {
            1
        } else {
            2
        };
        // JS toFixed rounds exact ties up for positive input; Rust's
        // formatting uses ties-to-even. A binary float is an exact decimal
        // tie at this precision iff scaling by 2^digits leaves a half.
        let text = if (scaled * (1_u32 << digits) as f64).fract() == 0.5 {
            let decimal = 10_u32.pow(digits as u32) as f64;
            let rounded = (scaled * decimal).round() / decimal;
            format!("{rounded:.digits$}")
        } else {
            format!("{scaled:.digits$}")
        };
        if text.parse::<f64>().unwrap_or(0.0) >= 1000.0 && index < UNITS.len() - 1 {
            index += 1;
            continue;
        }
        let trimmed = if text.contains('.') {
            text.trim_end_matches('0').trim_end_matches('.')
        } else {
            &text
        };
        return format!("{sign}{trimmed}{suffix}");
    }
}

fn grouped(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

pub fn relative(now_ms: i64, then_ms: Option<i64>) -> String {
    let Some(then) = then_ms else {
        return crate::i18n::current().never().to_owned();
    };
    let seconds = (now_ms - then).max(0) / 1000;
    match seconds {
        0..60 => crate::i18n::current().just_now().to_owned(),
        60..3600 => crate::i18n::current().minutes_ago(seconds / 60),
        3600..86_400 => crate::i18n::current().hours_ago(seconds / 3600),
        _ => crate::i18n::current().days_ago(seconds / 86_400),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_matches_the_dashboard() {
        assert_eq!(compact(0.0), "0");
        assert_eq!(compact(9_999.0), "9,999");
        assert_eq!(compact(10_000.0), "10K");
        assert_eq!(compact(190_000.0), "190K");
        assert_eq!(compact(100_500.0), "101K");
        assert_eq!(compact(10_250.0), "10.3K");
        assert_eq!(compact(1_125_000.0), "1.13M");
        assert_eq!(compact(f64::NAN), "—");
        assert_eq!(compact(1_234_567.0), "1.23M");
        assert_eq!(compact(999_999.0), "1M");
        assert_eq!(compact(12_300_000_000.0), "12.3B");
        assert_eq!(compact(-25_000.0), "-25K");
    }

    #[test]
    fn relative_time_is_coarse() {
        let now = 10_000_000;
        assert_eq!(relative(now, None), "从未");
        assert_eq!(relative(now, Some(now - 5_000)), "刚刚");
        assert_eq!(relative(now, Some(now + 5_000)), "刚刚");
        assert_eq!(relative(now, Some(now - 125_000)), "2 分钟前");
        assert_eq!(relative(now, Some(now - 7_200_000)), "2 小时前");
        assert_eq!(relative(now, Some(now - 3 * 86_400_000)), "3 天前");
    }
}
