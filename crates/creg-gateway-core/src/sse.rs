//! Server-sent events, a line at a time, as they come. Only the usage chunk is
//! read and rewritten; every other byte passes through.
//!
//! Extracted directly from Twetch `inference/src/sse.rs`.

use serde::de::{DeserializeSeed, MapAccess, Visitor};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::borrow::Cow;
use std::fmt;
use std::io::Write;

/// Zero-copy string key visitor for `serde_json`.
struct BorrowedStr<'a>(Cow<'a, str>);

impl<'a> BorrowedStr<'a> {
    #[inline]
    fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for BorrowedStr<'de> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = BorrowedStr<'de>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a string")
            }
            fn visit_borrowed_str<E>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(BorrowedStr(Cow::Borrowed(v)))
            }
            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(BorrowedStr(Cow::Owned(v.to_owned())))
            }
            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(BorrowedStr(Cow::Owned(v)))
            }
        }
        d.deserialize_str(V)
    }
}

/// What an upstream says a request used. `cost` is OpenRouter's, in USD.
#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct Usage {
    #[serde(default)]
    pub prompt_tokens: u64,
    #[serde(default)]
    pub completion_tokens: u64,
    #[serde(default)]
    pub cost: Option<f64>,
    #[serde(default)]
    pub prompt_tokens_details: Option<PromptDetails>,
}

#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct PromptDetails {
    #[serde(default)]
    pub cached_tokens: Option<u64>,
}

impl Usage {
    pub fn cached(&self) -> u64 {
        self.prompt_tokens_details
            .and_then(|d| d.cached_tokens)
            .unwrap_or(0)
    }

    pub fn total_tokens(&self) -> u64 {
        self.prompt_tokens.saturating_add(self.completion_tokens)
    }
}

#[derive(Deserialize)]
struct Seen<'a> {
    #[serde(borrow, default)]
    id: Option<Cow<'a, str>>,
    #[serde(default)]
    usage: Option<Usage>,
}

/// A chunk's generation id and usage.
pub fn seen(json: &[u8]) -> (Option<String>, Option<Usage>) {
    serde_json::from_slice::<Seen>(json)
        .map_or((None, None), |s| (s.id.map(Cow::into_owned), s.usage))
}

/// Read only `usage` from a chunk when generation id is already known (zero allocations).
pub fn seen_usage(json: &[u8]) -> Option<Usage> {
    #[derive(Deserialize)]
    struct OnlyUsage {
        #[serde(default)]
        usage: Option<Usage>,
    }
    serde_json::from_slice::<OnlyUsage>(json)
        .ok()
        .and_then(|s| s.usage)
}

/// Upstream usage fields that are our cost, not the customer's.
const OURS: [&str; 3] = ["cost", "cost_details", "is_byok"];

#[derive(serde::Serialize, Clone, Copy, Debug, Default)]
pub struct Bill {
    pub cost_sats: u64,
    pub cost_usd: f64,
    pub balance_sats: i64,
}

#[inline]
fn write_json_str(out: &mut Vec<u8>, s: &str) {
    if s.bytes().all(|b| b >= 0x20 && b != b'"' && b != b'\\') {
        out.push(b'"');
        out.extend_from_slice(s.as_bytes());
        out.push(b'"');
    } else {
        let _ = serde_json::to_writer(out, s);
    }
}

/// Rewrite a JSON chunk's `usage` block to strip upstream provider cost fields
/// and inject our customer-facing `cost_sats`, `cost_usd`, `balance_sats`, and `request_id`.
pub fn billed(json: &[u8], request_id: &str, bill: &Bill) -> Option<Vec<u8>> {
    struct TopRewrite<'a> {
        out: &'a mut Vec<u8>,
        first: bool,
    }
    impl<'de> DeserializeSeed<'de> for TopRewrite<'_> {
        type Value = Option<&'de RawValue>;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
            struct V<'a> {
                out: &'a mut Vec<u8>,
                first: bool,
            }
            impl<'de> Visitor<'de> for V<'_> {
                type Value = Option<&'de RawValue>;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("a JSON object")
                }
                fn visit_map<A: MapAccess<'de>>(
                    mut self,
                    mut map: A,
                ) -> Result<Self::Value, A::Error> {
                    let mut usage_raw: Option<&'de RawValue> = None;
                    while let Some(key) = map.next_key::<BorrowedStr<'de>>()? {
                        let val = map.next_value::<&'de RawValue>()?;
                        match key.as_str() {
                            "usage" => {
                                usage_raw = (val.get() != "null").then_some(val);
                            }
                            "request_id" => {}
                            k => {
                                if !self.first {
                                    self.out.push(b',');
                                }
                                self.first = false;
                                write_json_str(self.out, k);
                                self.out.push(b':');
                                self.out.extend_from_slice(val.get().as_bytes());
                            }
                        }
                    }
                    Ok(usage_raw)
                }
            }
            d.deserialize_map(V {
                out: self.out,
                first: self.first,
            })
        }
    }

    struct UsageRewrite<'a>(&'a mut Vec<u8>);
    impl<'de> DeserializeSeed<'de> for UsageRewrite<'_> {
        type Value = bool;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<bool, D::Error> {
            struct V<'a>(&'a mut Vec<u8>);
            impl<'de> Visitor<'de> for V<'_> {
                type Value = bool;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("a usage JSON object")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<bool, A::Error> {
                    let mut wrote_any = false;
                    while let Some(key) = map.next_key::<BorrowedStr<'de>>()? {
                        let val = map.next_value::<&'de RawValue>()?;
                        let k = key.as_str();
                        if OURS.contains(&k)
                            || matches!(k, "cost_sats" | "cost_usd" | "balance_sats")
                        {
                            continue;
                        }
                        if wrote_any {
                            self.0.push(b',');
                        }
                        wrote_any = true;
                        write_json_str(self.0, k);
                        self.0.push(b':');
                        self.0.extend_from_slice(val.get().as_bytes());
                    }
                    Ok(wrote_any)
                }
            }
            d.deserialize_map(V(self.0))
        }
    }

    let mut out = Vec::with_capacity(json.len() + request_id.len() + 128);
    out.push(b'{');
    let mut de = serde_json::Deserializer::from_slice(json);
    let usage_raw = TopRewrite {
        out: &mut out,
        first: true,
    }
    .deserialize(&mut de)
    .ok()?;
    de.end().ok()?;
    if out.len() > 1 {
        out.push(b',');
    }
    out.extend_from_slice(b"\"usage\":{");
    let wrote_existing = match usage_raw {
        Some(raw) => {
            let mut ude = serde_json::Deserializer::from_str(raw.get());
            let wrote = UsageRewrite(&mut out).deserialize(&mut ude).ok()?;
            ude.end().ok()?;
            wrote
        }
        None => false,
    };
    if wrote_existing {
        out.push(b',');
    }
    let _ = write!(out, "\"cost_sats\":{},\"cost_usd\":", bill.cost_sats);
    serde_json::to_writer(&mut out, &bill.cost_usd).ok()?;
    let _ = write!(out, ",\"balance_sats\":{}}},\"request_id\":", bill.balance_sats);
    write_json_str(&mut out, request_id);
    out.push(b'}');
    Some(out)
}

/// Splits a byte stream into `\n`-delimited lines, holding any unfinished tail.
#[derive(Default)]
pub struct Lines {
    held: Vec<u8>,
}

impl Lines {
    #[inline]
    pub fn has_held(&self) -> bool {
        !self.held.is_empty()
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.held.extend_from_slice(bytes);
        let mut lines = Vec::new();
        let mut start = 0;
        while let Some(rel) = self.held[start..].iter().position(|&b| b == b'\n') {
            let end = start + rel + 1;
            lines.push(self.held[start..end].to_vec());
            start = end;
        }
        if start > 0 {
            self.held.drain(..start);
        }
        lines
    }

    pub fn flush(&mut self) -> Option<Vec<u8>> {
        if self.held.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut self.held))
        }
    }
}

/// Extract the JSON payload from a `data: ...` SSE line (excluding `[DONE]`).
pub fn data_payload(line: &[u8]) -> Option<&[u8]> {
    let trimmed = line
        .strip_suffix(b"\r\n")
        .or_else(|| line.strip_suffix(b"\n"))
        .unwrap_or(line);
    let rest = trimmed.strip_prefix(b"data:")?;
    let rest = rest.strip_prefix(b" ").unwrap_or(rest);
    if rest.is_empty() || rest == b"[DONE]" {
        return None;
    }
    Some(rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_usage_and_strips_upstream_cost() {
        let raw = br#"{"id":"gen-1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":50,"cost":0.0001,"is_byok":false}}"#;
        let out = billed(
            raw,
            "req-42",
            &Bill {
                cost_sats: 0,
                cost_usd: 0.0,
                balance_sats: 1000,
            },
        )
        .expect("rewritten");
        let parsed: serde_json::Value = serde_json::from_slice(&out).expect("valid json");
        assert!(parsed["usage"].get("cost").is_none());
        assert!(parsed["usage"].get("is_byok").is_none());
        assert_eq!(parsed["usage"]["prompt_tokens"], 100);
        assert_eq!(parsed["usage"]["completion_tokens"], 50);
        assert_eq!(parsed["usage"]["cost_sats"], 0);
        assert_eq!(parsed["request_id"], "req-42");
    }
}
