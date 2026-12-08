//! Model catalog, ZDR upstream payload preparation, and subscription/credit
//! plan definitions (e.g. "OW Purple" on Ordinals Wallet, "Twetch Green" on Twetch).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Upstream {
    Openrouter,
    Watt,
}

impl Default for Upstream {
    fn default() -> Self {
        Self::Openrouter
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub upstream: Upstream,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default)]
    pub default: bool,
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub allow_safety_retention: bool,
    /// Optional context length hint for client context meters.
    #[serde(default = "default_context_length")]
    pub context_length: u64,
    /// Optional approximate input price per 1M tokens in USD (display only).
    #[serde(default)]
    pub prompt_usd_per_m: f64,
    /// Optional approximate output price per 1M tokens in USD (display only).
    #[serde(default)]
    pub completion_usd_per_m: f64,
    /// True if included in the subscription free-tier allowance (e.g. OW Purple / Twetch Green).
    #[serde(default)]
    pub plan_included: bool,
}

const fn default_context_length() -> u64 {
    128_000
}

/// Subscription plan metadata shared by OW Purple & Twetch Green.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanConfig {
    /// Display name (e.g. `"OW Purple"` or `"Twetch Green"`).
    pub name: String,
    /// Brand accent hex (e.g. `"#9E77ED"` for OW Purple).
    pub accent: String,
    /// Included monthly model ID (e.g. `"deepseek/deepseek-v4.1-flash-1017"`).
    pub included_model: String,
    /// Monthly included display token budget (e.g. `10_000_000`).
    pub monthly_display_tokens: u64,
    /// Monthly subscription price in USD (payable on-chain in BTC/BSV — no Lightning).
    pub monthly_price_usd: f64,
    /// Free starter tokens for signed-in wallets without a subscription.
    pub free_wallet_daily_tokens: u64,
    /// Free starter tokens for anonymous guest sessions (IP-rate-limited).
    pub free_guest_daily_tokens: u64,
    /// Minimum on-chain credit top-up in USD.
    pub min_topup_usd: f64,
    /// Included product perks shown in the subscription card/modal.
    #[serde(default)]
    pub perks: Vec<String>,
}

impl PlanConfig {
    pub fn ow_purple_default() -> Self {
        Self {
            name: "OW Purple".to_owned(),
            accent: "#9E77ED".to_owned(),
            included_model: "deepseek/deepseek-v4.1-flash-1017".to_owned(),
            monthly_display_tokens: 10_000_000,
            monthly_price_usd: 15.0,
            free_wallet_daily_tokens: 250_000,
            free_guest_daily_tokens: 50_000,
            min_topup_usd: 5.0,
            perks: vec![
                "10M monthly Creg tokens on DeepSeek V4.1 Flash".to_owned(),
                "0% OW tool fee on UTXO split, consolidate & unfreeze".to_owned(),
                "Priority Rebar/SpiderPool snipe-protected market buys".to_owned(),
                "Pay-as-you-go on-chain BTC credits for frontier models (Claude, GPT, Gemini)".to_owned(),
            ],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GatewayConfig {
    pub plan: PlanConfig,
    pub models: Vec<ModelEntry>,
    #[serde(default = "default_openrouter_base")]
    pub openrouter_base_url: String,
    #[serde(default = "default_watt_base")]
    pub watt_base_url: String,
    #[serde(default = "default_site_url")]
    pub site_url: String,
    #[serde(default = "default_site_title")]
    pub site_title: String,
}

fn default_openrouter_base() -> String {
    "https://openrouter.ai/api/v1".to_owned()
}
fn default_watt_base() -> String {
    "https://api.watt.a21.ai/v1".to_owned()
}
fn default_site_url() -> String {
    "https://ordinalswallet.com".to_owned()
}
fn default_site_title() -> String {
    "Creg on Ordinals Wallet".to_owned()
}

impl GatewayConfig {
    /// Default Ordinals Wallet Creg catalog aligned with Twetch's `inference/config.json`.
    pub fn ordinals_wallet_default() -> Self {
        Self {
            plan: PlanConfig::ow_purple_default(),
            openrouter_base_url: default_openrouter_base(),
            watt_base_url: default_watt_base(),
            site_url: default_site_url(),
            site_title: default_site_title(),
            models: vec![
                ModelEntry {
                    id: "deepseek/deepseek-v4.1-flash-1017".to_owned(),
                    name: "DeepSeek V4.1 Flash".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: true,
                    vision: false,
                    allow_safety_retention: false,
                    context_length: 163_840,
                    prompt_usd_per_m: 0.14,
                    completion_usd_per_m: 0.28,
                    plan_included: true,
                },
                ModelEntry {
                    id: "anthropic/claude-sonnet-5.5".to_owned(),
                    name: "Claude Sonnet 5.5".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: false,
                    context_length: 200_000,
                    prompt_usd_per_m: 3.0,
                    completion_usd_per_m: 15.0,
                    plan_included: false,
                },
                ModelEntry {
                    id: "anthropic/claude-opus-5.5".to_owned(),
                    name: "Claude Opus 5.5".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: false,
                    context_length: 200_000,
                    prompt_usd_per_m: 15.0,
                    completion_usd_per_m: 75.0,
                    plan_included: false,
                },
                ModelEntry {
                    id: "openai/gpt-6.2-astra".to_owned(),
                    name: "GPT-6.2 Astra".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: false,
                    context_length: 256_000,
                    prompt_usd_per_m: 2.5,
                    completion_usd_per_m: 10.0,
                    plan_included: false,
                },
                ModelEntry {
                    id: "google/gemini-4-neon".to_owned(),
                    name: "Gemini 4 Neon".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: true,
                    context_length: 1_000_000,
                    prompt_usd_per_m: 1.25,
                    completion_usd_per_m: 5.0,
                    plan_included: false,
                },
                ModelEntry {
                    id: "x-ai/grok-4.7".to_owned(),
                    name: "Grok 4.7".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: false,
                    context_length: 256_000,
                    prompt_usd_per_m: 3.0,
                    completion_usd_per_m: 15.0,
                    plan_included: false,
                },
                ModelEntry {
                    id: "z-ai/glm-5.3-flash".to_owned(),
                    name: "GLM 5.3 Flash".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: false,
                    allow_safety_retention: false,
                    context_length: 131_072,
                    prompt_usd_per_m: 0.10,
                    completion_usd_per_m: 0.30,
                    plan_included: true,
                },
                ModelEntry {
                    id: "qwen/qwen3.8-flash".to_owned(),
                    name: "Qwen 3.8 Flash".to_owned(),
                    upstream: Upstream::Openrouter,
                    reasoning: true,
                    default: false,
                    vision: true,
                    allow_safety_retention: false,
                    context_length: 262_144,
                    prompt_usd_per_m: 0.12,
                    completion_usd_per_m: 0.36,
                    plan_included: true,
                },
            ],
        }
    }

    pub fn resolve_model(&self, requested: Option<&str>) -> Option<&ModelEntry> {
        if let Some(req) = requested.filter(|s| !s.is_empty()) {
            let bare = req.strip_suffix(":nitro").unwrap_or(req);
            if let Some(m) = self.models.iter().find(|m| m.id == bare) {
                return Some(m);
            }
            return None;
        }
        self.models
            .iter()
            .find(|m| m.default)
            .or_else(|| self.models.first())
    }
}

/// Sanitize and augment an incoming OpenAI-compatible chat request body for
/// zero-data-retention upstream routing (OpenRouter / Watt).
///
/// - Enforces allowlisted model id (preserving optional `:nitro` suffix).
/// - Forces `provider: { data_collection: "deny", zdr: true }` for OpenRouter
///   unless `model.allow_safety_retention` is set (where `data_collection: "deny"`
///   is still enforced).
/// - Forces `stream_options.include_usage = true` when `stream == true`.
/// - Strips caller-supplied `provider` or `user` overrides that could weaken ZDR.
pub fn prepare_upstream_body(
    mut body: Value,
    model: &ModelEntry,
    nitro: bool,
) -> Result<(Value, bool), &'static str> {
    let Some(obj) = body.as_object_mut() else {
        return Err("request body must be a JSON object");
    };
    if !obj.get("messages").is_some_and(Value::is_array) {
        return Err("messages array is required");
    }

    let wire_model = if nitro && model.upstream == Upstream::Openrouter {
        format!("{}:nitro", model.id)
    } else {
        model.id.clone()
    };
    obj.insert("model".to_owned(), Value::String(wire_model));

    // Never allow client to smuggle upstream provider routing overrides.
    obj.remove("provider");
    obj.remove("user");
    obj.remove("nitro");

    let stream = obj.get("stream").and_then(Value::as_bool).unwrap_or(false);
    if stream {
        let stream_opts = obj
            .entry("stream_options".to_owned())
            .or_insert_with(|| json!({}));
        if let Some(so) = stream_opts.as_object_mut() {
            so.insert("include_usage".to_owned(), Value::Bool(true));
        }
    }

    if model.upstream == Upstream::Openrouter {
        let provider = if model.allow_safety_retention {
            json!({ "data_collection": "deny" })
        } else {
            json!({ "data_collection": "deny", "zdr": true })
        };
        obj.insert("provider".to_owned(), provider);
    }

    Ok((body, stream))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_zdr_and_strips_client_provider_override() {
        let cfg = GatewayConfig::ordinals_wallet_default();
        let m = cfg.resolve_model(None).expect("default model");
        let req = json!({
            "model": "deepseek/deepseek-v4.1-flash-1017",
            "stream": true,
            "provider": { "data_collection": "allow" },
            "messages": [{ "role": "user", "content": "hi" }]
        });
        let (out, stream) = prepare_upstream_body(req, m, false).expect("valid");
        assert!(stream);
        assert_eq!(out["provider"]["zdr"], true);
        assert_eq!(out["provider"]["data_collection"], "deny");
        assert_eq!(out["stream_options"]["include_usage"], true);
    }

    #[test]
    fn rejects_unknown_model() {
        let cfg = GatewayConfig::ordinals_wallet_default();
        assert!(cfg.resolve_model(Some("evil/unlisted-model")).is_none());
    }
}
