//! Lock-free, zero-PII gateway telemetry counters shared by Creg gateways.

use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

#[derive(Default)]
pub struct ModelCounters {
    pub requests: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_latency_ms: u64,
}

#[derive(Default)]
pub struct GatewayTelemetry {
    pub requests_total: AtomicU64,
    pub requests_streamed: AtomicU64,
    pub requests_rate_limited: AtomicU64,
    pub requests_upstream_error: AtomicU64,
    pub events_ingested: AtomicU64,
    pub events_rejected_secret: AtomicU64,
    pub prompt_tokens_total: AtomicU64,
    pub completion_tokens_total: AtomicU64,
    by_model: Mutex<BTreeMap<String, ModelCounters>>,
}

#[derive(Debug, Serialize)]
pub struct ModelSnapshot {
    pub requests: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub avg_latency_ms: u64,
}

#[derive(Debug, Serialize)]
pub struct TelemetrySnapshot {
    pub requests_total: u64,
    pub requests_streamed: u64,
    pub requests_rate_limited: u64,
    pub requests_upstream_error: u64,
    pub events_ingested: u64,
    pub events_rejected_secret: u64,
    pub prompt_tokens_total: u64,
    pub completion_tokens_total: u64,
    pub models: BTreeMap<String, ModelSnapshot>,
}

impl GatewayTelemetry {
    pub fn record_completion(
        &self,
        model: &str,
        prompt_tokens: u64,
        completion_tokens: u64,
        latency_ms: u64,
    ) {
        self.prompt_tokens_total
            .fetch_add(prompt_tokens, Ordering::Relaxed);
        self.completion_tokens_total
            .fetch_add(completion_tokens, Ordering::Relaxed);
        if let Ok(mut map) = self.by_model.lock() {
            let entry = map.entry(model.to_owned()).or_default();
            entry.requests = entry.requests.saturating_add(1);
            entry.prompt_tokens = entry.prompt_tokens.saturating_add(prompt_tokens);
            entry.completion_tokens = entry.completion_tokens.saturating_add(completion_tokens);
            entry.total_latency_ms = entry.total_latency_ms.saturating_add(latency_ms);
        }
    }

    pub fn snapshot(&self) -> TelemetrySnapshot {
        let models = self
            .by_model
            .lock()
            .map(|map| {
                map.iter()
                    .map(|(k, v)| {
                        let avg = if v.requests > 0 {
                            v.total_latency_ms / v.requests
                        } else {
                            0
                        };
                        (
                            k.clone(),
                            ModelSnapshot {
                                requests: v.requests,
                                prompt_tokens: v.prompt_tokens,
                                completion_tokens: v.completion_tokens,
                                avg_latency_ms: avg,
                            },
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();

        TelemetrySnapshot {
            requests_total: self.requests_total.load(Ordering::Relaxed),
            requests_streamed: self.requests_streamed.load(Ordering::Relaxed),
            requests_rate_limited: self.requests_rate_limited.load(Ordering::Relaxed),
            requests_upstream_error: self.requests_upstream_error.load(Ordering::Relaxed),
            events_ingested: self.events_ingested.load(Ordering::Relaxed),
            events_rejected_secret: self.events_rejected_secret.load(Ordering::Relaxed),
            prompt_tokens_total: self.prompt_tokens_total.load(Ordering::Relaxed),
            completion_tokens_total: self.completion_tokens_total.load(Ordering::Relaxed),
            models,
        }
    }
}
