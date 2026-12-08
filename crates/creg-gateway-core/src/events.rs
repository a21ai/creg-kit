//! Raw chronological Bitter-Lesson event schema aligned with Watt `v0.11.0`
//! (`lilypad/src/lib.rs`).
//!
//! Logging these structured, secret-scrubbed events from Day 1 lets any Creg
//! surface (Ordinals Wallet, Twetch, etc.) drop straight into a Watt `v0.11.0`
//! `#[derive(watt::Event)]` tape + `Act` routing head with zero schema rework.

use creg_sanitize::{contains_secret_or_internal_leak, SanitizePolicy};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CregEventKind {
    ChatPrompt,
    ChatReply,
    ToolCalled,
    ActionCardShown,
    PsbtBuilt,
    PsbtSigned,
    TxBroadcast,
    ActionCancelled,
    ChatFeedbackHelpful,
    ChatDataError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CregRouteAction {
    FastDirect,
    PreloadMarketPack,
    PreloadUtxoPack,
    PreloadSandbox,
    PreloadVision,
}

/// One chronological Creg interaction / market / UTXO event.
/// Contains ZERO private keys, mnemonics, or raw user message secrets.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CregEvent {
    /// Domain namespace (`"ow"` or `"twetch"`).
    pub surface: String,
    /// Stable anonymized entity key (e.g. truncated sha256 of wallet address or `"guest"`).
    pub entity_id: String,
    /// Group key for Watt outcome correlation (e.g. `"creg:<thread_id>"`).
    pub subject: String,
    /// Unix timestamp in milliseconds.
    pub ts_ms: u64,
    pub kind: CregEventKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<CregRouteAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub propensity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_sats: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl CregEvent {
    /// Validate that no secret, mnemonic, WIF, or internal token leaked into
    /// any free-form string field before appending to a Watt tape.
    pub fn is_safe(&self, policy: &SanitizePolicy<'_>) -> bool {
        let fields = [
            Some(self.surface.as_str()),
            Some(self.entity_id.as_str()),
            Some(self.subject.as_str()),
            self.model.as_deref(),
            self.tool_name.as_deref(),
            self.action_kind.as_deref(),
            self.note.as_deref(),
        ];
        !fields
            .into_iter()
            .flatten()
            .any(|s| contains_secret_or_internal_leak(s, policy))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_event_with_leaked_seed() {
        let ev = CregEvent {
            surface: "ow".to_owned(),
            entity_id: "addr_hash".to_owned(),
            subject: "creg:t1".to_owned(),
            ts_ms: 1_700_000_000_000,
            kind: CregEventKind::ChatDataError,
            model: Some("deepseek/deepseek-v4.1-flash-1017".to_owned()),
            tool_name: None,
            action_kind: None,
            route: None,
            propensity: None,
            latency_ms: Some(120),
            value_sats: None,
            ok: Some(false),
            note: Some(
                "abandon ability able about above absent absorb abstract absurd abuse access accident"
                    .to_owned(),
            ),
        };
        assert!(!ev.is_safe(&SanitizePolicy::ordinals_wallet()));
    }
}
