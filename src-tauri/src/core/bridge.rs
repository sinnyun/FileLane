use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, RwLock};

use cordis::Service;
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::sync::broadcast;

use crate::shared::protocol::IpcPushEnvelope;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

pub type CommandHandler =
    Arc<dyn Fn(serde_json::Value) -> BoxFuture<Result<serde_json::Value, String>> + Send + Sync>;

/// Dynamic IPC command registry published as a core `cordis-rs` service.
///
/// Plugins register handlers during `apply` and attach the returned disposer
/// closure to their fiber via `ctx.effect_sync(dispose)?` so commands are
/// cleanly unregistered on hot-disable or disposal.
#[derive(Clone, Default)]
pub struct BridgeRegistry {
    handlers: Arc<RwLock<HashMap<String, CommandHandler>>>,
}

impl BridgeRegistry {
    pub fn new() -> Self {
        Self {
            handlers: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    /// Register a raw JSON command handler and return a one-shot disposer
    /// closure that removes this registration when called.
    ///
    /// Dropping the returned closure without calling it keeps the command
    /// registered (useful for host-lifetime commands).
    pub fn register(
        &self,
        command: impl Into<String>,
        handler: CommandHandler,
    ) -> impl FnOnce() + Send + 'static {
        let name = command.into();
        let handlers = Arc::clone(&self.handlers);
        if let Ok(mut map) = handlers.write() {
            map.insert(name.clone(), handler);
        } else {
            tracing::error!(command = %name, "bridge registry write lock poisoned during register");
        }
        move || {
            if let Ok(mut map) = handlers.write() {
                map.remove(&name);
            }
        }
    }

    /// Register a typed async command handler with JSON deserialization and
    /// serialization handled automatically.
    pub fn register_typed<Req, Res, F, Fut>(
        &self,
        command: impl Into<String>,
        handler: F,
    ) -> impl FnOnce() + Send + 'static
    where
        Req: DeserializeOwned + Send + 'static,
        Res: Serialize + Send + 'static,
        F: Fn(Req) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Res, String>> + Send + 'static,
    {
        let cmd_name = command.into();
        let log_name = cmd_name.clone();
        let handler = Arc::new(handler);
        let wrapped: CommandHandler = Arc::new(move |payload: serde_json::Value| {
            let handler = Arc::clone(&handler);
            let cmd = log_name.clone();
            Box::pin(async move {
                let req: Req = serde_json::from_value(payload)
                    .map_err(|err| format!("Invalid payload for command '{cmd}': {err}"))?;
                let res = handler(req).await?;
                serde_json::to_value(res)
                    .map_err(|err| format!("Failed to serialize response for '{cmd}': {err}"))
            })
        });
        self.register(cmd_name, wrapped)
    }

    /// Invoke a registered command asynchronously.
    /// The read lock is released before awaiting the handler future so
    /// re-entrant registrations/disposals cannot deadlock.
    pub async fn invoke(
        &self,
        command: &str,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let handler = {
            let map = self
                .handlers
                .read()
                .map_err(|_| "Bridge registry read lock poisoned".to_string())?;
            map.get(command).cloned()
        };

        match handler {
            Some(h) => h(payload).await,
            None => Err(format!("Command '{command}' is not registered")),
        }
    }

    /// Return a sorted list of all currently registered command names.
    pub fn registered_commands(&self) -> Vec<String> {
        let mut names = self
            .handlers
            .read()
            .map(|map| map.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        names.sort();
        names
    }
}

impl Service for BridgeRegistry {
    const NAME: &'static str = "bridge_registry";
}

/// Optional host sink that forwards pushed envelopes to the desktop frontend
/// (e.g., Tauri `app.emit("ipc:push", envelope)`).
pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: serde_json::Value);
}

const DEFAULT_BUS_CAPACITY: usize = 1024;

/// Broadcast event bus published as a core `cordis-rs` service.
#[derive(Clone)]
pub struct EventBus {
    sender: broadcast::Sender<IpcPushEnvelope>,
    sink: Arc<RwLock<Option<Arc<dyn EventSink>>>>,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

impl EventBus {
    pub fn new() -> Self {
        let (sender, _) = broadcast::channel(DEFAULT_BUS_CAPACITY);
        Self {
            sender,
            sink: Arc::new(RwLock::new(None)),
        }
    }

    /// Attach or replace the external event sink (used by Tauri host runtime).
    pub fn set_sink(&self, sink: Arc<dyn EventSink>) {
        if let Ok(mut guard) = self.sink.write() {
            *guard = Some(sink);
        }
    }

    /// Emit a raw JSON event to all in-process subscribers and the optional sink.
    pub fn emit_json(&self, event: &str, payload: serde_json::Value) {
        let envelope = IpcPushEnvelope {
            event: event.to_string(),
            payload: payload.clone(),
        };
        let _ = self.sender.send(envelope);

        let sink = self.sink.read().ok().and_then(|g| g.clone());
        if let Some(sink) = sink {
            sink.emit(event, payload);
        }
    }

    /// Serialize `payload` and emit it as a named event.
    pub fn emit<T: Serialize>(&self, event: &str, payload: &T) {
        match serde_json::to_value(payload) {
            Ok(value) => self.emit_json(event, value),
            Err(err) => {
                tracing::error!(event = %event, error = %err, "failed to serialize event payload");
            }
        }
    }

    /// Subscribe to pushed event envelopes (primarily used by tests and listeners).
    pub fn subscribe(&self) -> broadcast::Receiver<IpcPushEnvelope> {
        self.sender.subscribe()
    }
}

impl Service for EventBus {
    const NAME: &'static str = "event_bus";
}
