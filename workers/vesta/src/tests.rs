use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    pin::pin,
    task::{Context, Poll, Waker},
};

use serde_json::{Value, json};
use vesta_display::{CachedDisplay, DISPLAY_KEY};
use worker::Url;

use crate::{
    alpaca::{
        Batch, Failure, Provider, Reply, RequestStatus, fetch_quotes, normalize_bitcoin,
        normalize_stocks,
    },
    prices::{Displays, Refresh, RefreshState, Status, Storage, StoreError, refresh_once},
};

/// Runs a future whose every step is ready at once, as all of these are.
fn block_on<T>(future: impl Future<Output = T>) -> T {
    let mut context = Context::from_waker(Waker::noop());
    match pin!(future).poll(&mut context) {
        Poll::Ready(value) => value,
        Poll::Pending => panic!("a test future had to wait"),
    }
}

/// 2026-10-08T18:47:00Z, a Thursday afternoon in New York
const AT: i64 = 1_791_485_220;

fn crypto() -> Value {
    json!({ "bars": { "BTC/USD": [
        { "t": "2026-10-07T23:55:00Z", "c": 80000 },
        { "t": "2026-10-08T18:25:00Z", "c": 84000 },
    ] }, "next_page_token": null })
}

fn stocks() -> Value {
    let snapshot = json!({
        "minuteBar": { "t": "2026-10-08T18:45:00Z", "c": 110 },
        "prevDailyBar": { "t": "2026-10-07T04:00:00Z", "c": 100 },
    });
    ["SPCX", "GLD", "GOOG", "META", "VTI"]
        .iter()
        .map(|symbol| ((*symbol).to_owned(), snapshot.clone()))
        .collect()
}

struct Fake {
    status: u16,
    stocks: Value,
    requested: RefCell<Vec<Url>>,
}

fn provider(status: u16) -> Fake {
    Fake {
        status,
        stocks: stocks(),
        requested: RefCell::default(),
    }
}

impl Provider for Fake {
    async fn get(&self, url: &Url) -> Option<Reply> {
        self.requested.borrow_mut().push(url.clone());
        let body = if url.path().contains("/stocks/") {
            self.stocks.clone()
        } else {
            crypto()
        };
        Some(Reply {
            status: self.status,
            body: Some(body.to_string().into_bytes()),
        })
    }
}

#[derive(Default)]
struct Memory {
    data: RefCell<HashMap<String, Value>>,
    writes: Cell<u32>,
    fail_write: Option<u32>,
}

impl Storage for Memory {
    async fn get(&self, key: &str) -> Result<Option<Value>, StoreError> {
        Ok(self.data.borrow().get(key).cloned())
    }

    async fn put(&self, key: &str, state: &RefreshState) -> Result<(), StoreError> {
        self.writes.set(self.writes.get() + 1);
        if self.fail_write == Some(self.writes.get()) {
            return Err(StoreError);
        }
        self.data
            .borrow_mut()
            .insert(key.into(), serde_json::to_value(state).unwrap());
        Ok(())
    }
}

#[derive(Default)]
struct Published {
    values: RefCell<Vec<Value>>,
    unavailable: bool,
}

impl Displays for Published {
    async fn put(&self, key: &str, value: String) -> Result<(), StoreError> {
        assert_eq!(key, DISPLAY_KEY);
        if self.unavailable {
            return Err(StoreError);
        }
        self.values
            .borrow_mut()
            .push(serde_json::from_str(&value).unwrap());
        Ok(())
    }
}

fn refresh(state: &Memory, displays: &Published, provider: &Fake, at: i64) -> Refresh {
    block_on(refresh_once(state, displays, provider, at, || at))
}

#[test]
fn six_quotes_come_from_two_requests_to_a_fixed_origin() {
    let provider = provider(200);
    let outcome = block_on(fetch_quotes(&provider, || AT));
    let requested = provider.requested.borrow();
    let query = |i: usize| {
        requested[i]
            .query_pairs()
            .into_owned()
            .collect::<HashMap<_, _>>()
    };
    assert_eq!(requested.len(), 2);
    assert!(
        requested
            .iter()
            .all(|url| url.origin().ascii_serialization() == "https://data.alpaca.markets")
    );
    assert_eq!(query(0)["symbols"], "SPCX,GLD,GOOG,META,VTI");
    assert_eq!(query(1)["symbols"], "BTC/USD");
    assert_eq!(query(1)["start"], "2026-10-06T00:00:00.000Z");
    assert_eq!(query(1)["end"], "2026-10-08T18:27:00.000Z");
    let status = |batch| RequestStatus {
        batch,
        status: Some(200),
    };
    assert_eq!(
        outcome.requests,
        [status(Batch::Stocks), status(Batch::Crypto)]
    );
    let (quotes, _) = outcome.quotes.unwrap();
    assert_eq!(quotes.len(), 6);
    assert_eq!(
        (quotes[0].label.as_str(), quotes[0].price),
        ("BTC", 84000.0)
    );
}

#[test]
fn delayed_bitcoin_bars_use_the_sampled_utc_day_across_midnight() {
    let bars = json!({ "bars": { "BTC/USD": [
        { "t": "2026-10-07T23:55:00Z", "c": 80000 },
        { "t": "2026-10-08T23:55:00Z", "c": 84000 },
    ] } });
    let midnight = AT + 5 * 3600 + 30 * 60; // 2026-10-09T00:17:00Z
    assert_eq!(
        normalize_bitcoin(&bars, midnight).unwrap().change_percent,
        5.0
    );
}

#[test]
fn incomplete_batches_cannot_publish_a_partial_board() {
    assert_eq!(
        normalize_stocks(&json!({}), AT),
        Err(Failure::MissingSymbol)
    );
    let mut more = crypto();
    more["next_page_token"] = "more".into();
    assert_eq!(
        normalize_bitcoin(&more, AT),
        Err(Failure::IncompleteSnapshot)
    );
    let mut latest_only = crypto();
    latest_only["bars"]["BTC/USD"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    assert_eq!(
        normalize_bitcoin(&latest_only, AT),
        Err(Failure::MissingPreviousClose)
    );
}

#[test]
fn freshness_checks_reject_old_bars() {
    assert_eq!(
        normalize_bitcoin(&crypto(), AT + 3600),
        Err(Failure::InvalidQuote)
    );
    assert_eq!(
        normalize_stocks(&stocks(), AT + 8 * 86400),
        Err(Failure::InvalidQuote)
    );
    assert_eq!(
        normalize_stocks(&stocks(), AT + 3600),
        Err(Failure::InvalidQuote)
    );
    // After the 4 pm close, the day's last bar still counts
    assert!(normalize_stocks(&stocks(), AT + 2 * 3600).is_ok());
}

#[test]
fn duplicate_deliveries_do_not_call_the_provider_twice() {
    let (state, displays, provider) = (Memory::default(), Published::default(), provider(200));
    let first = refresh(&state, &displays, &provider, AT);
    assert_eq!(first.result, Status::Updated);
    assert_eq!(
        refresh(&state, &displays, &provider, AT).result,
        Status::Cooldown
    );
    assert_eq!(provider.requested.borrow().len(), 2);
    let values = displays.values.borrow();
    assert_eq!(*values, [serde_json::to_value(first.publication).unwrap()]);
    let mut keys: Vec<_> = values[0].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["board", "fetchedAt", "mode", "version"]);
}

#[test]
fn a_429_publishes_only_a_demo_marker_and_waits_before_the_next_request() {
    let (state, displays, provider) = (Memory::default(), Published::default(), provider(429));
    assert_eq!(
        refresh(&state, &displays, &provider, AT).result,
        Status::Provider(Failure::RateLimited)
    );
    assert_eq!(
        *displays.values.borrow(),
        [json!({ "mode": "demo", "version": 2, "fetchedAt": AT })]
    );
    assert_eq!(
        refresh(&state, &displays, &provider, AT + 1800).result,
        Status::Cooldown
    );
    assert_eq!(provider.requested.borrow().len(), 2);
}

#[test]
fn failures_preserve_the_published_display() {
    for (status, failure) in [
        (401, Failure::ProviderAuthFailed),
        (302, Failure::ProviderRejected),
        (503, Failure::ProviderUnavailable),
    ] {
        let displays = Published::default();
        let outcome = refresh(&Memory::default(), &displays, &provider(status), AT);
        assert_eq!(outcome.result, Status::Provider(failure));
        assert_eq!(outcome.requests.len(), 2);
        assert!(displays.values.borrow().is_empty() && outcome.publication.is_none());
    }
    let mut provider = provider(200);
    provider.stocks.as_object_mut().unwrap().remove("META");
    let displays = Published::default();
    let outcome = refresh(&Memory::default(), &displays, &provider, AT);
    assert_eq!(outcome.result, Status::Provider(Failure::MissingSymbol));
    assert!(displays.values.borrow().is_empty());
}

#[test]
fn a_failed_publication_does_not_report_a_display() {
    let displays = Published {
        unavailable: true,
        ..Published::default()
    };
    let outcome = refresh(&Memory::default(), &displays, &provider(200), AT);
    assert_eq!(outcome.result, Status::RefreshFailed);
    assert!(outcome.publication.is_none());
    assert_eq!(outcome.requests.len(), 2);
}

#[test]
fn a_display_is_recorded_even_if_saving_the_next_cooldown_fails() {
    let state = Memory {
        fail_write: Some(2),
        ..Memory::default()
    };
    let outcome = refresh(&state, &Published::default(), &provider(200), AT);
    assert_eq!(outcome.result, Status::RefreshFailed);
    assert!(matches!(
        outcome.publication,
        Some(CachedDisplay::Market(_))
    ));
}

#[test]
fn expired_triggers_and_damaged_state_stop_before_any_request() {
    let provider = provider(200);
    let late = block_on(refresh_once(
        &Memory::default(),
        &Published::default(),
        &provider,
        AT - 1800,
        || AT,
    ));
    assert_eq!(late.result, Status::ExpiredTrigger);
    let state = Memory::default();
    state
        .data
        .borrow_mut()
        .insert("refresh-state:alpaca:v1".into(), json!({ "failures": 0.5 }));
    assert_eq!(
        refresh(&state, &Published::default(), &provider, AT).result,
        Status::InvalidRefreshState
    );
    assert!(provider.requested.borrow().is_empty());
}
