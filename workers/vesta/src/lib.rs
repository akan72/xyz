//! The Worker that refreshes the Vesta board's prices: a cron trigger, and the
//! Durable Object that makes sure only one refresh runs at a time.

mod alpaca;
mod dates;
mod prices;
#[cfg(test)]
mod tests;

use std::{cell::RefCell, rc::Rc, time::Duration};

use futures_util::{
    FutureExt, StreamExt,
    future::{Either, LocalBoxFuture, Shared, select},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use vesta_display::CachedDisplay;
use worker::{
    AbortController, Context, Delay, DurableObject, Env, Fetch, Headers, KvStore, Request,
    RequestInit, RequestRedirect, Response, Result, ScheduleContext, ScheduledEvent, State, Url,
    console_error, console_log, console_warn, durable_object, event,
};

use alpaca::{Provider, Reply, RequestStatus};
use prices::{Displays, RefreshState, Status, Storage, StoreError, refresh_once};

const HISTORY_KEY: &str = "vesta:runs:alpaca:v2";
const HISTORY_LENGTH: usize = 32;
const COORDINATOR: &str = "six-instruments-alpaca";
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Trigger {
    Cron,
    Manual,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Market,
    Demo,
}

/// Small private run records, not copies of complete quote or board payloads.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunRecord {
    trigger: Trigger,
    scheduled_at: i64,
    completed_at: i64,
    result: Status,
    requests: Vec<RequestStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    published_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<Mode>,
}

fn now() -> i64 {
    i64::try_from(worker::Date::now().as_millis() / 1000).unwrap_or(i64::MAX)
}

type Run = Shared<LocalBoxFuture<'static, String>>;

#[durable_object]
pub struct VestaRefresh {
    state: State,
    env: Env,
    current_run: Rc<RefCell<Option<Run>>>,
}

impl DurableObject for VestaRefresh {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            current_run: Rc::default(),
        }
    }

    /// `/<trigger>/<scheduled time>`, from `refresh` or entry.ts. Only this
    /// Worker's binding can reach it.
    async fn fetch(&self, req: Request) -> Result<Response> {
        let url = req.url()?;
        let request = url.path()[1..].split_once('/').and_then(|(trigger, at)| {
            let trigger = serde_json::from_value(trigger.into()).ok()?;
            Some((trigger, at.parse().ok()?))
        });
        match request {
            Some((trigger, scheduled_at)) => {
                Response::ok(self.refresh(scheduled_at, trigger).await)
            }
            None => Response::error("Not found", 404),
        }
    }
}

impl VestaRefresh {
    async fn refresh(&self, scheduled_at: i64, trigger: Trigger) -> String {
        let secret = |name| {
            self.env
                .secret(name)
                .map(|value| value.to_string())
                .unwrap_or_default()
        };
        if !self
            .env
            .var("VESTA_REFRESH_ENABLED")
            .is_ok_and(|value| value.to_string() == "true")
        {
            return "disabled".into();
        }
        let Ok(displays) = self.env.kv("VESTA_PRICES") else {
            return "not_configured".into();
        };
        let alpaca = Alpaca {
            key_id: secret("APCA-API-KEY-ID"),
            secret_key: secret("APCA-API-SECRET-KEY"),
        };
        if alpaca.key_id.is_empty() || alpaca.secret_key.is_empty() {
            return "missing_credentials".into();
        }

        // Concurrent deliveries share a run; durable state handles later duplicates.
        let current = self.current_run.borrow().clone();
        let run = current.unwrap_or_else(|| {
            let (storage, current_run) = (Durable(self.state.storage()), self.current_run.clone());
            let run = async move {
                let result = record_run(&storage, &displays, &alpaca, scheduled_at, trigger).await;
                current_run.take();
                result
            };
            let run = run.boxed_local().shared();
            *self.current_run.borrow_mut() = Some(run.clone());
            run
        });
        run.await
    }
}

async fn record_run(
    storage: &Durable,
    displays: &KvStore,
    alpaca: &Alpaca,
    scheduled_at: i64,
    trigger: Trigger,
) -> String {
    let outcome = refresh_once(storage, displays, alpaca, scheduled_at, now).await;
    let (published_at, mode) = match outcome.publication {
        Some(CachedDisplay::Market(display)) => (Some(display.fetched_at), Some(Mode::Market)),
        Some(CachedDisplay::Demo(display)) => (Some(display.fetched_at), Some(Mode::Demo)),
        None => (None, None),
    };
    let result = serde_json::to_value(outcome.result).ok();
    let requests = outcome.requests;
    let record = RunRecord {
        trigger,
        scheduled_at,
        completed_at: now(),
        result: outcome.result,
        requests,
        published_at,
        mode,
    };
    log(&record);
    if save_history(storage, displays, record).await.is_err() {
        console_warn!(
            "{}",
            json!({ "service": "vesta-refresh", "result": "history_write_failed" })
        );
    }
    result
        .as_ref()
        .and_then(Value::as_str)
        .unwrap_or("refresh_failed")
        .to_owned()
}

fn log(record: &RunRecord) {
    let mut line = json!({ "service": "vesta-refresh" });
    if let (Some(line), Ok(Value::Object(record))) =
        (line.as_object_mut(), serde_json::to_value(record))
    {
        line.extend(record);
    }
    console_log!("{line}");
}

async fn save_history(storage: &Durable, displays: &KvStore, record: RunRecord) -> Result<()> {
    let mut history: Vec<RunRecord> = storage.0.get(HISTORY_KEY).await?.unwrap_or_default();
    history.push(record);
    history.drain(..history.len().saturating_sub(HISTORY_LENGTH));
    storage.save(HISTORY_KEY, &history).await?;
    displays
        .put(HISTORY_KEY, serde_json::to_string(&history)?)?
        .execute()
        .await?;
    Ok(())
}

struct Durable(worker::Storage);

impl Durable {
    /// Stores plain objects, as the TypeScript version of this Worker did.
    async fn save(&self, key: &str, value: &impl Serialize) -> Result<()> {
        let value = value.serialize(&serde_wasm_bindgen::Serializer::json_compatible())?;
        self.0.put_raw(key, value).await
    }
}

impl Storage for Durable {
    async fn get(&self, key: &str) -> Result<Option<Value>, StoreError> {
        self.0.get(key).await.map_err(|_| StoreError)
    }

    async fn put(&self, key: &str, state: &RefreshState) -> Result<(), StoreError> {
        self.save(key, state).await.map_err(|_| StoreError)
    }
}

impl Displays for KvStore {
    async fn put(&self, key: &str, value: String) -> Result<(), StoreError> {
        let put = KvStore::put(self, key, value).map_err(|_| StoreError)?;
        put.execute().await.map_err(|_| StoreError)
    }
}

struct Alpaca {
    key_id: String,
    secret_key: String,
}

impl Alpaca {
    async fn send(
        &self,
        url: &Url,
        signal: &worker::AbortSignal,
        status: &RefCell<Option<u16>>,
    ) -> Result<Vec<u8>> {
        let headers = Headers::new();
        headers.set("Accept", "application/json")?;
        headers.set("APCA-API-KEY-ID", &self.key_id)?;
        headers.set("APCA-API-SECRET-KEY", &self.secret_key)?;
        let mut init = RequestInit::new();
        init.with_headers(headers)
            .with_redirect(RequestRedirect::Manual);
        let request = Request::new_with_init(url.as_str(), &init)?;
        let mut response = Fetch::Request(request).send_with_signal(signal).await?;
        status.replace(Some(response.status_code()));
        let mut body = Vec::new();
        if (200..300).contains(&response.status_code()) {
            let mut chunks = response.stream()?;
            while let Some(chunk) = chunks.next().await {
                body.extend(chunk?);
                if body.len() > MAX_RESPONSE_BYTES {
                    return Err("response too long".into());
                }
            }
        }
        Ok(body)
    }
}

impl Provider for Alpaca {
    async fn get(&self, url: &Url) -> Option<Reply> {
        let (controller, status) = (AbortController::default(), RefCell::new(None));
        let signal = controller.signal();
        let send = std::pin::pin!(self.send(url, &signal, &status));
        let body = match select(send, Delay::from(REQUEST_TIMEOUT)).await {
            Either::Left((body, _)) => body,
            Either::Right(((), send)) => {
                controller.abort();
                send.await
            }
        };
        let status = status.take()?;
        Some(Reply {
            status,
            body: body.ok(),
        })
    }
}

#[event(start)]
fn start() {
    std::panic::set_hook(Box::new(|panic| console_error!("{panic}")));
}

#[event(scheduled)]
async fn scheduled(event: ScheduledEvent, env: Env, _: ScheduleContext) {
    #[allow(clippy::cast_possible_truncation)] // milliseconds since 1970 fit
    let scheduled_at = (event.schedule() / 1000.0).floor() as i64;
    let refresh = async {
        let coordinator = env
            .durable_object("VESTA_REFRESH")?
            .get_by_name(COORDINATOR)?;
        coordinator
            .fetch_with_str(&format!("https://vesta-refresh/cron/{scheduled_at}"))
            .await
    };
    if refresh.await.is_err() {
        console_warn!(
            "{}",
            json!({ "service": "vesta-refresh", "result": "refresh_failed" })
        );
    }
}

#[event(fetch)]
async fn fetch(_: Request, _: Env, _: Context) -> Result<Response> {
    Response::error("Not found", 404)
}
