//! Fetches two authenticated batches from Alpaca and validates six quotes.

use chrono::{DateTime, NaiveDate, Timelike, Utc};
use chrono_tz::America::New_York;
use futures_util::future::join;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;
use vesta_display::Quote;

const BITCOIN: &str = "BTC/USD";
const STOCKS: [&str; 5] = ["SPCX", "GLD", "GOOG", "META", "VTI"];
const DAY: i64 = 86400;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    ProviderUnavailable,
    RateLimited,
    ProviderAuthFailed,
    ProviderRejected,
    InvalidResponse,
    InvalidQuote,
    MissingSymbol,
    MissingPreviousClose,
    IncompleteSnapshot,
}
use Failure::{
    IncompleteSnapshot, InvalidQuote, InvalidResponse, MissingPreviousClose, MissingSymbol,
    ProviderAuthFailed, ProviderRejected, ProviderUnavailable, RateLimited,
};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Batch {
    Stocks,
    Crypto,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct RequestStatus {
    pub batch: Batch,
    pub status: Option<u16>,
}

pub struct Reply {
    pub status: u16,
    /// Read only when the status is a success; `None` if it couldn't be, or was too long
    pub body: Option<Vec<u8>>,
}

/// Sends an authenticated request without following redirects.
pub trait Provider {
    async fn get(&self, url: &Url) -> Option<Reply>;
}

pub struct Outcome {
    pub quotes: Result<(Vec<Quote>, i64), Failure>,
    pub requests: Vec<RequestStatus>,
}

fn object(value: &Value) -> Result<&Map<String, Value>, Failure> {
    value.as_object().ok_or(InvalidResponse)
}

fn field<'a>(map: &'a Map<String, Value>, name: &str) -> &'a Value {
    map.get(name).unwrap_or(&Value::Null)
}

fn price(value: &Value) -> Result<f64, Failure> {
    value
        .as_f64()
        .filter(|price| price.is_finite() && *price > 0.0)
        .ok_or(InvalidQuote)
}

fn timestamp(value: &Value) -> Result<i64, Failure> {
    let at = value
        .as_str()
        .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
        .ok_or(InvalidQuote)?;
    Some(at.timestamp())
        .filter(|at| *at > 0)
        .ok_or(InvalidQuote)
}

fn utc(at: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(at, 0).unwrap_or_default()
}

fn new_york_date(at: i64) -> NaiveDate {
    utc(at).with_timezone(&New_York).date_naive()
}

/// Current-session bars must be recent; prior sessions can survive weekends.
fn stock_max_age(at: i64, now: i64) -> i64 {
    let time = utc(now).with_timezone(&New_York);
    let in_session = ((9, 30)..(16, 0)).contains(&(time.hour(), time.minute()));
    if new_york_date(at) == new_york_date(now) && in_session {
        3600
    } else {
        7 * DAY
    }
}

fn require_fresh(at: i64, now: i64, max_age: i64) -> Result<(), Failure> {
    if at > now + 60 || now - at > max_age {
        Err(InvalidQuote)
    } else {
        Ok(())
    }
}

fn quote(label: &str, price: f64, previous_close: f64) -> Result<Quote, Failure> {
    let change_percent = (price - previous_close) / previous_close * 100.0;
    if !change_percent.is_finite() {
        return Err(InvalidQuote);
    }
    Ok(Quote {
        label: label.into(),
        price,
        change_percent,
    })
}

pub fn normalize_stocks(input: &Value, fetched_at: i64) -> Result<Vec<Quote>, Failure> {
    let snapshots = object(input)?;
    STOCKS
        .iter()
        .map(|symbol| {
            let snapshot = snapshots
                .get(*symbol)
                .filter(|snapshot| !snapshot.is_null())
                .ok_or(MissingSymbol)?;
            let snapshot = object(snapshot)?;
            let (bar, previous) = (
                object(field(snapshot, "minuteBar"))?,
                object(field(snapshot, "prevDailyBar"))?,
            );
            let (at, previous_at) = (
                timestamp(field(bar, "t"))?,
                timestamp(field(previous, "t"))?,
            );
            require_fresh(at, fetched_at, stock_max_age(at, fetched_at))?;
            if previous_at >= at || new_york_date(previous_at) >= new_york_date(at) {
                return Err(MissingPreviousClose);
            }
            quote(
                symbol,
                price(field(bar, "c"))?,
                price(field(previous, "c"))?,
            )
        })
        .collect()
}

pub fn normalize_bitcoin(input: &Value, fetched_at: i64) -> Result<Quote, Failure> {
    let data = object(input)?;
    if !field(data, "next_page_token").is_null() {
        return Err(IncompleteSnapshot);
    }
    let raw = field(object(field(data, "bars"))?, BITCOIN)
        .as_array()
        .ok_or(IncompleteSnapshot)?;
    if raw.is_empty() || raw.len() > 1000 {
        return Err(IncompleteSnapshot);
    }
    let bars = raw
        .iter()
        .map(|bar| {
            let bar = object(bar)?;
            Ok((timestamp(field(bar, "t"))?, price(field(bar, "c"))?))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    if bars.iter().any(|(at, _)| *at > fetched_at + 60) || !bars.is_sorted_by(|a, b| a.0 < b.0) {
        return Err(InvalidQuote);
    }
    let (latest_at, latest) = bars[bars.len() - 1];
    require_fresh(latest_at, fetched_at, 3600)?;
    // At UTC midnight, delayed bars may still belong to the preceding day.
    let day_start = latest_at.div_euclid(DAY) * DAY;
    let (_, previous) = bars
        .iter()
        .find(|(at, _)| *at == day_start - 300)
        .ok_or(MissingPreviousClose)?;
    quote("BTC", latest, *previous)
}

async fn fetch_batch(
    provider: &impl Provider,
    batch: Batch,
    url: &Url,
) -> (RequestStatus, Result<Value, Failure>) {
    let reply = provider.get(url).await;
    let status = reply.as_ref().map(|reply| reply.status);
    let data = match reply {
        None => Err(ProviderUnavailable),
        Some(Reply {
            status: 200..=299,
            body,
        }) => body
            .and_then(|body| serde_json::from_slice(&body).ok())
            .ok_or(InvalidResponse),
        Some(Reply { status: 429, .. }) => Err(RateLimited),
        Some(Reply {
            status: 401 | 403, ..
        }) => Err(ProviderAuthFailed),
        Some(Reply { status: 500.., .. }) => Err(ProviderUnavailable),
        Some(_) => Err(ProviderRejected),
    };
    (RequestStatus { batch, status }, data)
}

fn urls(now: i64) -> (Url, Url) {
    let iso = |at: i64| utc(at).format("%Y-%m-%dT%H:%M:%S.000Z").to_string();
    let url = |path: &str, query: &[(&str, &str)]| {
        Url::parse_with_params(&format!("https://data.alpaca.markets{path}"), query)
            .expect("a valid URL")
    };
    let stocks = url(
        "/v2/stocks/snapshots",
        &[
            ("symbols", &STOCKS.join(",")),
            ("feed", "iex"),
            ("currency", "USD"),
        ],
    );
    // Two prior UTC days cover the previous close even when delayed bars cross midnight.
    let day_start = now.div_euclid(DAY) * DAY;
    let bitcoin = url(
        "/v1beta3/crypto/us/bars",
        &[
            ("symbols", BITCOIN),
            ("timeframe", "5Min"),
            ("start", &iso(day_start - 2 * DAY)),
            ("end", &iso(now - 1200)),
            ("limit", "1000"),
            ("sort", "asc"),
        ],
    );
    (stocks, bitcoin)
}

pub async fn fetch_quotes(provider: &impl Provider, clock: impl Fn() -> i64) -> Outcome {
    let (stocks, bitcoin) = urls(clock());
    let ((stocks_status, stocks), (crypto_status, bitcoin)) = join(
        fetch_batch(provider, Batch::Stocks, &stocks),
        fetch_batch(provider, Batch::Crypto, &bitcoin),
    )
    .await;
    let quotes = match (stocks, bitcoin) {
        (Err(RateLimited), _) | (_, Err(RateLimited)) => Err(RateLimited),
        (Err(error), _) | (_, Err(error)) => Err(error),
        (Ok(stocks), Ok(bitcoin)) => {
            let fetched_at = clock();
            normalize_bitcoin(&bitcoin, fetched_at).and_then(|bitcoin| {
                let mut quotes = vec![bitcoin];
                quotes.extend(normalize_stocks(&stocks, fetched_at)?);
                Ok((quotes, fetched_at))
            })
        }
    };
    Outcome {
        quotes,
        requests: vec![stocks_status, crypto_status],
    }
}
