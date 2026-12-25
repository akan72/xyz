//! Enforces the cooldown between requests, and publishes a board or demo marker.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use vesta_display::{
    CachedDisplay, DISPLAY_KEY, DemoDisplay, MarketDisplay, VERSION, format_board,
};

use crate::alpaca::{Failure, Provider, RequestStatus, fetch_quotes};

pub const INTERVAL_SECONDS: i64 = 30 * 60;
/// Keep the deployed coordinator's cooldown when changing the display contract.
const STATE_KEY: &str = "refresh-state:alpaca:v1";
const MAX_FAILURES: i64 = 10;

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshState {
    failures: i64,
    next_attempt_at: i64,
    last_slot: i64,
}

/// A read or write that failed. Never carries the upstream's message, which
/// could hold a URL or credential.
#[derive(Debug)]
pub struct StoreError;

pub trait Storage {
    async fn get(&self, key: &str) -> Result<Option<Value>, StoreError>;
    async fn put(&self, key: &str, state: &RefreshState) -> Result<(), StoreError>;
}

pub trait Displays {
    async fn put(&self, key: &str, value: String) -> Result<(), StoreError>;
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Updated,
    ExpiredTrigger,
    Cooldown,
    InvalidRefreshState,
    RefreshFailed,
    #[serde(untagged)]
    Provider(Failure),
}

#[derive(Debug)]
pub struct Refresh {
    pub result: Status,
    pub requests: Vec<RequestStatus>,
    pub publication: Option<CachedDisplay>,
}

pub async fn refresh_once(
    storage: &impl Storage,
    displays: &impl Displays,
    provider: &impl Provider,
    scheduled_at: i64,
    clock: impl Fn() -> i64,
) -> Refresh {
    let mut refresh = Refresh {
        result: Status::RefreshFailed,
        requests: Vec::new(),
        publication: None,
    };
    if let Ok(result) = attempt(
        storage,
        displays,
        provider,
        scheduled_at,
        clock,
        &mut refresh,
    )
    .await
    {
        refresh.result = result;
    }
    refresh
}

async fn attempt(
    storage: &impl Storage,
    displays: &impl Displays,
    provider: &impl Provider,
    scheduled_at: i64,
    clock: impl Fn() -> i64,
    refresh: &mut Refresh,
) -> Result<Status, StoreError> {
    let now = clock();
    let slot = scheduled_at.div_euclid(INTERVAL_SECONDS);
    if scheduled_at <= 0 || scheduled_at > now + 60 || now - scheduled_at >= INTERVAL_SECONDS {
        return Ok(Status::ExpiredTrigger);
    }
    let state = match storage.get(STATE_KEY).await? {
        None => RefreshState {
            failures: 0,
            next_attempt_at: 0,
            last_slot: -1,
        },
        Some(state) => match serde_json::from_value::<RefreshState>(state) {
            Ok(state)
                if (0..=MAX_FAILURES).contains(&state.failures)
                    && state.next_attempt_at >= 0
                    && state.last_slot >= -1 =>
            {
                state
            }
            _ => return Ok(Status::InvalidRefreshState),
        },
    };
    if slot <= state.last_slot || now < state.next_attempt_at {
        return Ok(Status::Cooldown);
    }

    // Persist before network access so an interrupted request cannot cause a retry storm.
    let failures = (state.failures + 1).min(MAX_FAILURES);
    let wait = (3600 << (failures - 1)).min(8 * 3600);
    storage
        .put(
            STATE_KEY,
            &RefreshState {
                failures,
                next_attempt_at: now + wait,
                last_slot: slot,
            },
        )
        .await?;

    let outcome = fetch_quotes(provider, &clock).await;
    refresh.requests = outcome.requests;
    let (display, result) = match outcome.quotes {
        Ok((quotes, fetched_at)) => {
            let board = format_board(&quotes).ok_or(StoreError)?;
            let fetched_at = fetched_at.unsigned_abs();
            (
                CachedDisplay::Market(MarketDisplay {
                    version: VERSION,
                    fetched_at,
                    board,
                }),
                Status::Updated,
            )
        }
        Err(Failure::RateLimited) => {
            let fetched_at = clock().unsigned_abs();
            (
                CachedDisplay::Demo(DemoDisplay {
                    version: VERSION,
                    fetched_at,
                }),
                Status::Provider(Failure::RateLimited),
            )
        }
        Err(error) => return Ok(Status::Provider(error)),
    };
    displays
        .put(
            DISPLAY_KEY,
            serde_json::to_string(&display).map_err(|_| StoreError)?,
        )
        .await?;
    refresh.publication = Some(display);
    if result == Status::Updated {
        let next_attempt_at = scheduled_at + INTERVAL_SECONDS;
        storage
            .put(
                STATE_KEY,
                &RefreshState {
                    failures: 0,
                    next_attempt_at,
                    last_slot: slot,
                },
            )
            .await?;
    }
    Ok(result)
}
