//! Shared ephemeral virtual workspace & optional QuickJS compute sandbox.
//!
//! Embeds the canonical zero-dependency `packages/sandbox/engine.js` used by
//! Web, iOS, and server-side Creg runtimes so there is a single source of truth
//! across every platform.

use std::collections::BTreeMap;

/// The canonical zero-dependency Creg sandbox JavaScript engine source.
pub const SANDBOX_ENGINE_JS: &str = include_str!("../../../packages/sandbox/engine.js");

/// Hard memory cap per QuickJS sandbox execution (16 MiB).
pub const MAX_SANDBOX_MEMORY_BYTES: usize = 16 * 1024 * 1024;
/// Hard JS call-stack cap (512 KiB).
pub const MAX_SANDBOX_STACK_BYTES: usize = 512 * 1024;
/// Hard wall-clock CPU budget per `sandbox_*` call (200 ms).
pub const MAX_SANDBOX_EXEC_MS: u64 = 200;
/// Cap on a single staged tool output file (2 MiB, matching `engine.js`).
pub const MAX_STAGED_BYTES: usize = 2 * 1024 * 1024;
/// Cap on total virtual workspace size (10 MiB, matching `engine.js`).
pub const MAX_WORKSPACE_BYTES: usize = 10 * 1024 * 1024;

/// `Send`-safe ephemeral virtual `/workspace` file map (no JS runtime is ever
/// held across `.await` points).
#[derive(Debug, Default, Clone)]
pub struct WorkspaceSandbox {
    files: BTreeMap<String, String>,
    staged_counter: usize,
}

impl WorkspaceSandbox {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn files(&self) -> &BTreeMap<String, String> {
        &self.files
    }

    /// Stage a large tool output inside `/workspace/tools/<name>_<n>.json` so
    /// LLM context stays bounded while `sandbox_exec` can analyze the full JSON.
    pub fn stage_tool_output(&mut self, tool_name: &str, raw: &str) -> Option<String> {
        if raw.len() > MAX_STAGED_BYTES {
            return None;
        }
        let current_bytes: usize = self.files.values().map(String::len).sum();
        if current_bytes.saturating_add(raw.len()) > MAX_WORKSPACE_BYTES {
            return None;
        }
        self.staged_counter += 1;
        let safe_name: String = tool_name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let path = format!("/workspace/tools/{safe_name}_{}.json", self.staged_counter);
        self.files.insert(path.clone(), raw.to_owned());
        Some(path)
    }

    #[cfg(feature = "quickjs")]
    pub fn execute_tool(&mut self, name: &str, args: &serde_json::Value) -> String {
        match self.run_in_quickjs(name, args) {
            Ok(v) => serde_json::to_string(&v)
                .unwrap_or_else(|_| r#"{"error":"serialize"}"#.to_owned()),
            Err(err) => serde_json::to_string(&serde_json::json!({ "error": err }))
                .unwrap_or_else(|_| r#"{"error":"sandbox failed"}"#.to_owned()),
        }
    }

    #[cfg(feature = "quickjs")]
    fn run_in_quickjs(
        &mut self,
        name: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use rquickjs::{Context, Function, Object, Runtime};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        let runtime = Runtime::new().map_err(|e| format!("sandbox runtime init: {e}"))?;
        runtime.set_memory_limit(MAX_SANDBOX_MEMORY_BYTES);
        runtime.set_max_stack_size(MAX_SANDBOX_STACK_BYTES);
        let context = Context::full(&runtime).map_err(|e| format!("sandbox context init: {e}"))?;

        let timed_out = Arc::new(AtomicBool::new(false));
        let deadline = Instant::now() + Duration::from_millis(MAX_SANDBOX_EXEC_MS);
        let flag = Arc::clone(&timed_out);
        runtime.set_interrupt_handler(Some(Box::new(move || {
            if Instant::now() >= deadline {
                flag.store(true, Ordering::Relaxed);
                true
            } else {
                false
            }
        })));

        let result: Result<(serde_json::Value, Option<BTreeMap<String, String>>), String> = context
            .with(|ctx| -> rquickjs::Result<(serde_json::Value, Option<BTreeMap<String, String>>)> {
                ctx.eval::<(), _>(SANDBOX_ENGINE_JS)?;
                ctx.eval::<(), _>(
                    "globalThis.__cregSandbox = globalThis.CregSandbox.createSandbox();",
                )?;
                let sb: Object = ctx.globals().get("__cregSandbox")?;

                if !self.files.is_empty() {
                    let write_fn: Function = sb.get("writeFile")?;
                    for (path, content) in &self.files {
                        let _: rquickjs::Value =
                            write_fn.call((path.as_str(), content.as_str(), false))?;
                    }
                }

                let js_val: rquickjs::Value = match name {
                    "sandbox_exec" => {
                        let cmd = args.get("command").and_then(serde_json::Value::as_str).unwrap_or("");
                        let cwd = args.get("cwd").and_then(serde_json::Value::as_str);
                        let f: Function = sb.get("exec")?;
                        match cwd {
                            Some(c) if !c.is_empty() => f.call((cmd, c))?,
                            _ => f.call((cmd,))?,
                        }
                    }
                    "sandbox_read_file" => {
                        let path = args.get("path").and_then(serde_json::Value::as_str).unwrap_or("");
                        let start = args.get("start_line").and_then(serde_json::Value::as_i64);
                        let end = args.get("end_line").and_then(serde_json::Value::as_i64);
                        let f: Function = sb.get("readFile")?;
                        f.call((path, start, end))?
                    }
                    "sandbox_write_file" => {
                        let path = args.get("path").and_then(serde_json::Value::as_str).unwrap_or("");
                        let content = args.get("content").and_then(serde_json::Value::as_str).unwrap_or("");
                        let append = args.get("append").and_then(serde_json::Value::as_bool).unwrap_or(false);
                        let f: Function = sb.get("writeFile")?;
                        f.call((path, content, append))?
                    }
                    "sandbox_list_files" => {
                        let path = args.get("path").and_then(serde_json::Value::as_str).unwrap_or("/workspace");
                        let f: Function = sb.get("listFiles")?;
                        f.call((path,))?
                    }
                    _ => {
                        return Ok((
                            serde_json::json!({ "error": format!("unknown sandbox tool: {name}") }),
                            None,
                        ));
                    }
                };

                let json_obj: Object = ctx.globals().get("JSON")?;
                let stringify: Function = json_obj.get("stringify")?;
                let out_str: String = stringify.call::<_, Option<String>>((js_val,))?.unwrap_or_else(|| "null".to_owned());
                let out_val = serde_json::from_str(&out_str)
                    .unwrap_or_else(|_| serde_json::json!({ "output": out_str }));

                let snapshot_json: String = ctx.eval(
                    "JSON.stringify(globalThis.__cregSandbox.snapshot ? globalThis.__cregSandbox.snapshot() : {})",
                )?;
                let updated_files = serde_json::from_str::<BTreeMap<String, String>>(&snapshot_json).ok();
                Ok((out_val, updated_files))
            })
            .map_err(|e| format!("sandbox {name} failed: {e}"));

        runtime.set_interrupt_handler(None);
        if timed_out.load(Ordering::Relaxed) {
            return Err(format!("sandbox {name} timed out after {MAX_SANDBOX_EXEC_MS}ms"));
        }
        let (out_val, updated_files) = result?;
        if let Some(files) = updated_files {
            if !files.is_empty() {
                self.files = files;
            }
        }
        Ok(out_val)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embeds_canonical_engine_and_stages_outputs() {
        assert!(SANDBOX_ENGINE_JS.contains("CregSandbox"));
        let mut sb = WorkspaceSandbox::new();
        let path = sb
            .stage_tool_output("query_market", r#"{"items":[1,2,3]}"#)
            .expect("staged");
        assert_eq!(path, "/workspace/tools/query_market_1.json");
        assert_eq!(sb.files().get(&path).map(String::as_str), Some(r#"{"items":[1,2,3]}"#));
    }
}
