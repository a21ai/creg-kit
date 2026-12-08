# `creg-kit`

Shared Bitter-Lesson Creg agent engine, virtual compute sandbox, sanitizer, gateway core, and themeable React UI consumed by **Twetch** and **Ordinals Wallet** (zero code duplication).

## Packages (TypeScript — zero runtime dependencies)
- **`@a21/creg-sandbox`** (`packages/sandbox`): Canonical zero-dep `engine.js` virtual POSIX/JS/`jq` `/workspace` sandbox + isolated Blob Web Worker host + automatic `>10 KB` tool-output staging.
- **`@a21/creg-core`** (`packages/core`): OpenAI SSE stream parser, bounded multi-round tool loop (`MAX_TOOL_ROUNDS = 24`), progressive pack loader, `SelectionRegistry`, IndexedDB + `TWA1` E2E WebCrypto helpers, Web Speech dictation, and Watt `v0.11.0` telemetry hooks.
- **`@a21/creg-ui`** (`packages/ui`): React 18/19 router-agnostic, CSS-variable-themed (`--chat-*`) chat workspace (`CregWorkspace`, `CregThread`, `ThreadList`, `CregMarkdown`, `ToolCallPills`, `ReasoningBlock`, `ModelPickerPopover`).

## Crates (Rust — HTTP-framework-agnostic, zero `axum`/`bitcoin` deps)
- **`creg-sanitize`** (`crates/creg-sanitize`): Deterministic BIP-39 12+ word mnemonic, WIF/`xprv`/`nsec1`, secret prefix, and DSML/tool-markup scrubber.
- **`creg-gateway-core`** (`crates/creg-gateway-core`): Model catalog, OpenRouter/Watt ZDR payload rewriter, zero-alloc SSE usage parser/rewriter, subscription plan config (`OW Purple` / `Twetch Green`), lock-free telemetry, and Watt `v0.11.0` `CregEvent` schema.
- **`creg-sandbox`** (`crates/creg-sandbox`): Embeds `packages/sandbox/engine.js` via `include_str!` with optional `quickjs` feature (`rquickjs` 16 MiB / 200ms bounded execution).
