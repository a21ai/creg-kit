#!/usr/bin/env node
// Generates packages/sandbox/src/engine-source.ts directly from packages/sandbox/engine.js
// so Next.js Turbopack, Vite, Vitest, and Node all import the exact same canonical engine
// without bundler-specific `?raw` loader hacks.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = resolve(root, "packages/sandbox/engine.js");
const outPath = resolve(root, "packages/sandbox/src/engine-source.ts");

const engineJs = readFileSync(srcPath, "utf8");
const out = [
  "// AUTO-GENERATED from packages/sandbox/engine.js — do not edit by hand.",
  "// Run `node scripts/sync-sandbox-source.mjs` after modifying engine.js.",
  `export const SANDBOX_ENGINE_SOURCE: string = ${JSON.stringify(engineJs)};`,
  "",
].join("\n");

writeFileSync(outPath, out, "utf8");
console.log(`Synced ${outPath} (${engineJs.length} bytes)`);
