//! The few date sums the price checks need, on seconds since 1970.

pub const DAY: i64 = 86400;
const HOUR: i64 = 3600;

/// Days from 1970 to a date, counting years from March so that leap days
/// come last (Howard Hinnant's `days_from_civil`).
fn days(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    365 * year + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + day_of_year
        - 719_468
}

/// The year, month and day a number of days after 1970.
fn civil(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// Reads a UTC time such as `2026-10-08T18:45:00Z`, dropping any fraction.
pub fn parse(time: &str) -> Option<i64> {
    let (date, time) = time.strip_suffix('Z')?.split_once('T')?;
    let numbers = |text: &str, separator| {
        let mut parts = text.split(separator).map(|part: &str| {
            let digits = !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
            digits.then(|| part.parse::<i64>().ok()).flatten()
        });
        let numbers = (parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(numbers)
    };
    let (year, month, day) = numbers(date, '-')?;
    let (hour, minute, second) = numbers(time.split('.').next()?, ':')?;
    let start = days(year, month, day);
    // A date that doesn't exist, like February 30, comes back as another one
    let real = (1..=12).contains(&month) && civil(start) == (year, month, day);
    let in_day = hour < 24 && minute < 60 && second < 60;
    (real && in_day).then_some(start * DAY + hour * HOUR + minute * 60 + second)
}

/// `2026-10-08T18:45:00.000Z`
pub fn iso(at: i64) -> String {
    let (year, month, day) = civil(at.div_euclid(DAY));
    let second = at.rem_euclid(DAY);
    let (hour, minute, second) = (second / HOUR, second / 60 % 60, second % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.000Z")
}

/// The day (counted from 1970) and minute of the day in New York, which is on
/// daylight time from 2 am on March's second Sunday to November's first.
pub fn new_york(at: i64) -> (i64, i64) {
    let (year, ..) = civil(at.div_euclid(DAY));
    let sunday_from = |month, day| {
        let start = days(year, month, day);
        start + (3 - start).rem_euclid(7) // 1970 began on a Thursday
    };
    let starts = sunday_from(3, 8) * DAY + 7 * HOUR;
    let ends = sunday_from(11, 1) * DAY + 6 * HOUR;
    let offset = if (starts..ends).contains(&at) { 4 } else { 5 };
    let local = at - offset * HOUR;
    (local.div_euclid(DAY), local.rem_euclid(DAY) / 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_survive_a_round_trip() {
        for at in (0..4_102_444_800).step_by(8_999_993) {
            assert_eq!(parse(&iso(at)), Some(at));
        }
        assert_eq!(parse("2026-10-08T18:47:00.123456789Z"), Some(1_791_485_220));
    }

    #[test]
    fn impossible_or_other_formats_are_refused() {
        for time in [
            "",
            "2026-02-30T00:00:00Z",
            "2026-13-01T00:00:00Z",
            "2026-10-08T24:00:00Z",
            "2026-10-08",
            "2026-10-08T18:47:00",
            "2026-10-08T-1:47:00Z",
            "2026-10-08T18:47:00:00Z",
        ] {
            assert_eq!(parse(time), None, "{time}");
        }
    }

    #[test]
    fn new_york_changes_its_clocks() {
        let minute = |time| new_york(parse(time).unwrap()).1;
        assert_eq!(minute("2026-03-08T06:59:00Z"), 60 + 59);
        assert_eq!(minute("2026-03-08T07:00:00Z"), 3 * 60);
        assert_eq!(minute("2026-11-01T05:59:00Z"), 60 + 59);
        assert_eq!(minute("2026-11-01T06:00:00Z"), 60);
        assert_eq!(
            new_york(parse("2026-01-01T04:00:00Z").unwrap()).0,
            days(2025, 12, 31)
        );
    }
}
