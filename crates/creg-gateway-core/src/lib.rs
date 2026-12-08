#![forbid(unsafe_code)]
//! Shared Creg LLM gateway primitives consumed by Twetch (`inference/`) and
//! Ordinals Wallet (`ordinals-api` / `ai.ordinalswallet.com`).
//!
//! Deliberately HTTP-framework-agnostic (no `axum`, `hyper`, `reqwest`, or
//! `bitcoin` dependencies) so services pinned to different HTTP stacks can
//! share the exact same model catalog, ZDR rewriter, SSE parser, telemetry,
//! plan/credit accounting, and Watt v0.11.0 event contract.

pub mod catalog;
pub mod events;
pub mod sse;
pub mod telemetry;

pub use catalog::{GatewayConfig, ModelEntry, PlanConfig, Upstream};
pub use events::{CregEvent, CregEventKind, CregRouteAction};
pub use telemetry::GatewayTelemetry;
