//! The Vesta board as the price Worker (`workers/vesta`) publishes it to KV
//! and the site's Worker (`src/vesta.rs`) reads it.

use serde::{Deserialize, Serialize};

/// The site's private cache contains a display, not provider response data.
pub const DISPLAY_KEY: &str = "vesta:display:v2";
pub const VERSION: u8 = 2;

const ROWS: usize = 6;
const COLUMNS: usize = 22;
const GREEN: u8 = 66;
const RED: u8 = 63;
const WHITE: u8 = 70;

/// Rows of character codes; the last column is a color.
pub type Board = Vec<Vec<u8>>;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketDisplay {
    pub version: u8,
    pub fetched_at: u64,
    pub board: Board,
}

/// Selects the sample the Vesta CLI generated, without duplicating its prices.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoDisplay {
    pub version: u8,
    pub fetched_at: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum CachedDisplay {
    Market(MarketDisplay),
    Demo(DemoDisplay),
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub label: String,
    pub price: f64,
    pub change_percent: f64,
}

#[must_use]
pub fn valid_board(board: &[Vec<u8>]) -> bool {
    board.len() == ROWS
        && board.iter().all(|row| {
            row.len() == COLUMNS
                && matches!(row[COLUMNS - 1], RED | GREEN | WHITE)
                && row[..COLUMNS - 1]
                    .iter()
                    .all(|code| matches!(code, 0..=36 | 40 | 44 | 46 | 54..=56))
        })
}

fn code(c: char) -> Option<u8> {
    Some(match c {
        ' ' => 0,
        'A'..='Z' => c as u8 - b'A' + 1,
        '1'..='9' => c as u8 - b'1' + 27,
        '0' => 36,
        '$' => 40,
        '-' => 44,
        '+' => 46,
        '%' => 54,
        ',' => 55,
        '.' => 56,
        _ => return None,
    })
}

/// The board for six quotes, or `None` if any of them can't be shown safely.
///
/// Mirrors the Vesta CLI, whose fixtures the tests check. Rust and Python both
/// round a float's exact value, half to even.
#[must_use]
pub fn format_board(quotes: &[Quote]) -> Option<Board> {
    if quotes.len() != ROWS {
        return None;
    }
    quotes.iter().map(format_row).collect()
}

fn format_row(quote: &Quote) -> Option<Vec<u8>> {
    let Quote {
        label,
        price,
        change_percent,
    } = quote;
    let labelled = (1..=6).contains(&label.len())
        && label
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    if !labelled || !price.is_finite() || *price <= 0.0 || !change_percent.is_finite() {
        return None;
    }
    let mut change = format!("{change_percent:+.1}%");
    if change == "-0.0%" {
        change = "+0.0%".into();
    }
    let mut amount = if *price >= 100.0 {
        format!("{price:.0}")
    } else {
        format!("{price:.2}")
    };
    if *price >= 1000.0 {
        for i in (1..amount.len())
            .rev()
            .filter(|i| (amount.len() - i) % 3 == 0)
            .collect::<Vec<_>>()
        {
            amount.insert(i, ',');
        }
    }
    let amount = format!("${amount}");
    if amount.len() > 8 || change.len() > 6 {
        return None;
    }
    let mut row = format!("{label:<6} {amount:>8}{change:>6} ")
        .chars()
        .map(code)
        .collect::<Option<Vec<_>>>()?;
    row[COLUMNS - 1] = match change.as_str() {
        "+0.0%" => WHITE,
        up if up.starts_with('+') => GREEN,
        _ => RED,
    };
    Some(row)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Fixture {
        name: String,
        quotes: Vec<Quote>,
        board: Board,
    }

    fn fixtures() -> Vec<Fixture> {
        serde_json::from_str(include_str!("../../scripts/fixtures/vesta-board.json")).unwrap()
    }

    #[test]
    fn boards_match_the_vesta_cli() {
        for fixture in fixtures() {
            let board = format_board(&fixture.quotes).unwrap();
            assert_eq!(board, fixture.board, "{}", fixture.name);
            assert!(valid_board(&board), "{}", fixture.name);
        }
    }

    #[test]
    fn unsafe_quotes_and_overflow_make_no_board() {
        let with = |change: fn(&mut Quote)| {
            let mut quotes = fixtures().remove(0).quotes;
            quotes.iter_mut().for_each(change);
            format_board(&quotes)
        };
        assert_eq!(with(|q| q.change_percent = f64::NAN), None);
        assert_eq!(with(|q| q.price = 1_000_000.0), None);
        assert_eq!(with(|q| q.label = "toolong".into()), None);
        assert_eq!(format_board(&fixtures()[0].quotes[1..]), None);
    }

    #[test]
    fn ties_round_to_even_and_tiny_losses_are_flat() {
        let row = |price, change_percent| {
            format_row(&Quote {
                label: "A".into(),
                price,
                change_percent,
            })
            .unwrap()
        };
        assert_eq!(row(100.5, 0.25), row(100.0, 0.2));
        assert_eq!(row(5.0, -0.04), row(5.0, 0.0));
        assert_eq!(row(5.0, -10.0)[COLUMNS - 1], RED);
    }
}
