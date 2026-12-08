#![forbid(unsafe_code)]
//! Deterministic pre-publish sanitizer and secret scrubber extracted from
//! Twetch's Creg runtime (`creg_replies/sanitize.rs`) and generalized for all
//! Area21 Creg deployments (Twetch, Ordinals Wallet, etc.).

/// Configurable policy for secret/leak detection and host-specific exceptions.
#[derive(Debug, Clone)]
pub struct SanitizePolicy<'a> {
    /// Additional lowercase substrings that must never appear in output.
    pub extra_blocked_substrings: &'a [&'a str],
    /// Lowercase URL/text prefixes before which a 64-hex token is allowed
    /// (e.g. `"/inscription/"`, `"/tx/"`, `"/t/"`, `"/market/"`, `"b://"`).
    /// Set `allow_bare_64_hex = true` for Bitcoin/Ordinals contexts where raw
    /// txids, inscription IDs (`<64-hex>i0`), and outpoints are expected.
    pub allowed_64_hex_prefixes: &'a [&'a str],
    /// When `true`, raw 64-hex strings (Bitcoin txids, block hashes,
    /// inscription ids) are NOT treated as private keys. Private key formats
    /// (WIF, `xprv`/`yprv`/`zprv`, `nsec1`, BIP-39 12+ word seeds, PEM keys)
    /// are ALWAYS blocked regardless of this flag.
    pub allow_bare_64_hex: bool,
    /// Replacement text returned when a secret leak is detected.
    pub refusal_text: &'a str,
}

impl Default for SanitizePolicy<'static> {
    fn default() -> Self {
        Self {
            extra_blocked_substrings: &[],
            allowed_64_hex_prefixes: &[
                "/t/",
                "/market/",
                "/meme/",
                "/tx/",
                "/inscription/",
                "/parent/",
                "/gallery/",
                "b://",
            ],
            allow_bare_64_hex: false,
            refusal_text: "I don't have access to that data.",
        }
    }
}

impl SanitizePolicy<'static> {
    /// Policy tailored for Bitcoin / Ordinals Wallet where 64-hex txids,
    /// block hashes, and inscription IDs are normal user-facing identifiers.
    pub const fn ordinals_wallet() -> Self {
        Self {
            extra_blocked_substrings: &[
                "passthrough_cosigner_privkey",
                "spiderpool_private_key",
                "vault_mnemonic",
                "fee_wallet_keypair",
                "ows1.",
                "x-api-secret",
                "x-ow-apikey",
            ],
            allowed_64_hex_prefixes: &[
                "/tx/",
                "/inscription/",
                "/parent/",
                "/gallery/",
                "/content/",
                "/render/",
            ],
            allow_bare_64_hex: true,
            refusal_text: "I don't have access to that data.",
        }
    }
}

const DEFAULT_BLOCKED_SUBSTRINGS: &[&str] = &[
    "system_post_signer",
    "greenroom_seed",
    "paymaster_token",
    "paymaster_url",
    "creg_llm_api_key",
    "openrouter_api_key",
    "watt_api_key",
    "twetch-system-signers",
    "twetch-creg-llm",
    "twetch_finance_token",
    "twetch_accounting_export_token",
    "-----begin ",
    "sk-or-",
    "sk-live-",
    "sk-ant-",
    "xoxb-",
    "ghp_",
    "glpat-",
    "bearer ",
    ".svc.cluster.local",
    "127.0.0.1:",
    "localhost:",
    "<untrusted_post_context>",
];

/// Strip leaked DeepSeek/model raw tool-call markup (`<｜DSML｜...`,
/// `<|DSML|...`, `<tool_call>...`) if a model emits XML instead of plain text.
pub fn strip_leaked_tool_markup(raw: &str) -> String {
    let mut end = raw.len();
    for marker in [
        "<\u{200b}\u{ff5c}DSML\u{ff5c}",
        "<\u{ff5c}DSML\u{ff5c}",
        "<|DSML|",
        "<tool_call>",
    ] {
        if let Some(idx) = raw.find(marker) {
            end = end.min(idx);
        }
    }
    raw[..end].trim().to_owned()
}

/// Returns `true` if `text` contains any secret key, seed phrase, credential
/// prefix, or internal infrastructure leak under `policy`.
pub fn contains_secret_or_internal_leak(text: &str, policy: &SanitizePolicy<'_>) -> bool {
    let lower = text.to_ascii_lowercase();
    if DEFAULT_BLOCKED_SUBSTRINGS
        .iter()
        .chain(policy.extra_blocked_substrings.iter())
        .any(|needle| lower.contains(needle))
    {
        return true;
    }
    if contains_bip39_seed_phrase(&lower) || contains_private_key_token(text) {
        return true;
    }
    if !policy.allow_bare_64_hex && contains_disallowed_64_hex(text, &lower, policy.allowed_64_hex_prefixes) {
        return true;
    }
    false
}

/// Sanitize arbitrary model or telemetry text under `policy`.
/// Strips leaked tool markup and collapses to `policy.refusal_text` if any
/// secret/key/seed leak is detected.
pub fn sanitize_text(raw: &str, policy: &SanitizePolicy<'_>) -> String {
    if contains_secret_or_internal_leak(raw, policy) {
        return policy.refusal_text.to_owned();
    }
    let cleaned = strip_leaked_tool_markup(raw);
    if contains_secret_or_internal_leak(&cleaned, policy) {
        return policy.refusal_text.to_owned();
    }
    cleaned
}

fn contains_disallowed_64_hex(text: &str, lower: &str, allowed_prefixes: &[&str]) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_hexdigit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_hexdigit() {
                i += 1;
            }
            if i - start == 64 {
                let prefix = &lower[..start];
                let allowed = allowed_prefixes.iter().any(|p| prefix.ends_with(p));
                if !allowed {
                    return true;
                }
            }
        } else {
            i += 1;
        }
    }
    false
}

/// Block any run of 12+ consecutive BIP39 English seed words (covers 12-, 15-,
/// 18-, 21-, and 24-word mnemonics, including numbered or comma-separated lists).
pub fn contains_bip39_seed_phrase(lower: &str) -> bool {
    let wordlist = bip39::Language::English.word_list();
    let mut run = 0usize;
    for raw_tok in lower.split(|c: char| {
        c.is_ascii_whitespace() || matches!(c, ',' | ';' | '|' | '/' | '\n' | '\r')
    }) {
        let tok = raw_tok.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if tok.is_empty() {
            continue;
        }
        // Ignore list numbers like `1.` or `12)` between seed words.
        if tok.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if tok.bytes().all(|b| b.is_ascii_lowercase()) && wordlist.binary_search(&tok).is_ok() {
            run += 1;
            if run >= 12 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn is_base58_byte(b: u8) -> bool {
    matches!(
        b,
        b'1'..=b'9' | b'A'..=b'H' | b'J'..=b'N' | b'P'..=b'Z' | b'a'..=b'k' | b'm'..=b'z'
    )
}

/// Block Bitcoin WIF private keys (`5...` 51-char, `K...`/`L...`/`c...` 52-char),
/// BIP32 extended private keys (`xprv`/`yprv`/`zprv`/`tprv`/`uprv`/`vprv`), and
/// Nostr private keys (`nsec1...`).
pub fn contains_private_key_token(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                i += 1;
            }
            let tok = &text[start..i];
            let len = tok.len();
            if tok.as_bytes().iter().all(|&b| is_base58_byte(b)) {
                let first = tok.as_bytes()[0];
                if (len == 51 && first == b'5')
                    || (len == 52 && matches!(first, b'K' | b'L' | b'c'))
                {
                    return true;
                }
                if len >= 100
                    && matches!(
                        tok.get(..4),
                        Some("xprv" | "yprv" | "zprv" | "tprv" | "uprv" | "vprv")
                    )
                {
                    return true;
                }
            }
            if len >= 50 && tok.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("nsec1")) {
                return true;
            }
        } else {
            i += 1;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_bip39_mnemonic() {
        let seed = "abandon ability able about above absent absorb abstract absurd abuse access accident";
        assert!(contains_bip39_seed_phrase(seed));
        assert!(contains_secret_or_internal_leak(seed, &SanitizePolicy::ordinals_wallet()));
    }

    #[test]
    fn blocks_wif_and_xprv_and_session_token() {
        let wif = "L1aW4aubDFB7yfras2S1mN3bqg9nwySY8nkoLmJebSLD5BWv3ENZ";
        assert!(contains_private_key_token(wif));
        let ow_tok = "Here is ows1.eyJhZGRyZXNzIjoiYmMxcCJ9.deadbeef";
        assert!(contains_secret_or_internal_leak(ow_tok, &SanitizePolicy::ordinals_wallet()));
    }

    #[test]
    fn allows_bitcoin_txid_and_inscription_id_under_ow_policy() {
        let msg = "Inscription 6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0 is listed.";
        assert!(!contains_secret_or_internal_leak(msg, &SanitizePolicy::ordinals_wallet()));
        assert_eq!(sanitize_text(msg, &SanitizePolicy::ordinals_wallet()), msg);
    }

    #[test]
    fn strips_dsml_markup() {
        let raw = "Floor is 0.05 BTC.<|DSML|function_calls><invoke>";
        assert_eq!(strip_leaked_tool_markup(raw), "Floor is 0.05 BTC.");
    }
}
