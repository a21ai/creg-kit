/* CREG Client-Side Sandbox Engine (100% client-only, zero dependencies)
 * Runs identically in:
 *  - Web: isolated Blob Web Worker (web/src/aichat/sandbox.ts)
 *  - iOS: hidden offline WKWebView (ios/Twetch/Sources/Features/AiChat/AiSandboxRuntime.swift)
 *  - Node: direct eval & unit tests (scripts/eval-creg.mjs)
 */
(function (root) {
  "use strict";

  const ROOT_DIR = "/workspace";
  const MAX_OUTPUT_CHARS = 32_768;
  const MAX_FILE_BYTES = 2 * 1024 * 1024;
  const MAX_WORKSPACE_BYTES = 10 * 1024 * 1024;

  function normPath(raw, cwd) {
    const base = cwd || ROOT_DIR;
    const p = !raw || raw === "." ? base : raw.startsWith("/") ? raw : base + "/" + raw;
    const parts = p.split("/");
    const stack = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    const joined = "/" + stack.join("/");
    if (joined === "/" || (!joined.startsWith(ROOT_DIR + "/") && joined !== ROOT_DIR)) {
      return ROOT_DIR + (joined === "/" ? "" : joined);
    }
    return joined;
  }

  function parentDir(p) {
    const idx = p.lastIndexOf("/");
    return idx <= 0 ? ROOT_DIR : p.slice(0, idx);
  }

  function basename(p) {
    const clean = p.endsWith("/") && p.length > 1 ? p.slice(0, -1) : p;
    const idx = clean.lastIndexOf("/");
    return idx < 0 ? clean : clean.slice(idx + 1);
  }

  function extname(p) {
    const b = basename(p);
    const idx = b.lastIndexOf(".");
    return idx <= 0 ? "" : b.slice(idx);
  }

  function formatVal(v) {
    if (typeof v === "string") return v;
    if (v === undefined) return "undefined";
    if (v === null) return "null";
    if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
    try { return JSON.stringify(v, null, 2); } catch { return String(v); }
  }

  function createSandbox() {
    const files = new Map();
    const dirs = new Set([ROOT_DIR]);
    let cwd = ROOT_DIR;
    const env = { HOME: ROOT_DIR, PWD: ROOT_DIR, USER: "creg" };

    function totalBytes() {
      let n = 0;
      for (const v of files.values()) n += v.length;
      return n;
    }

    function ensureDir(dirPath) {
      const target = normPath(dirPath, cwd);
      const parts = target.split("/").filter(Boolean);
      let cur = "";
      for (const part of parts) {
        cur += "/" + part;
        if (cur.startsWith(ROOT_DIR)) dirs.add(cur);
      }
    }

    function writeFile(rawPath, content, append) {
      const p = normPath(rawPath, cwd);
      if (dirs.has(p)) return { ok: false, error: `EISDIR: ${p} is a directory` };
      const str = typeof content === "string" ? content : String(content ?? "");
      const next = append && files.has(p) ? files.get(p) + str : str;
      if (next.length > MAX_FILE_BYTES) {
        return { ok: false, error: `File exceeds ${MAX_FILE_BYTES} byte limit` };
      }
      const prevLen = files.has(p) ? files.get(p).length : 0;
      if (totalBytes() - prevLen + next.length > MAX_WORKSPACE_BYTES) {
        return { ok: false, error: `Workspace exceeds ${MAX_WORKSPACE_BYTES} byte limit` };
      }
      ensureDir(parentDir(p));
      files.set(p, next);
      return { ok: true, path: p, bytes: next.length, lines: next ? next.split("\n").length : 0 };
    }

    function readFile(rawPath, startLine, endLine) {
      const p = normPath(rawPath, cwd);
      if (!files.has(p)) return { ok: false, error: `ENOENT: no such file: ${p}` };
      const raw = files.get(p);
      const allLines = raw.split("\n");
      const totalLines = allLines.length;
      const s = Math.max(1, Number(startLine) || 1);
      const e = Math.min(totalLines, Number(endLine) || totalLines);
      let slice = allLines.slice(s - 1, e).join("\n");
      let truncated = false;
      if (slice.length > MAX_OUTPUT_CHARS) {
        slice = slice.slice(0, MAX_OUTPUT_CHARS) + "\n...[truncated]";
        truncated = true;
      }
      return { ok: true, path: p, content: slice, totalLines, startLine: s, endLine: e, bytes: raw.length, truncated };
    }

    function listFiles(rawPath) {
      const target = normPath(rawPath || ".", cwd);
      if (files.has(target)) {
        return { ok: true, path: target, entries: [{ path: target, type: "file", size: files.get(target).length }] };
      }
      if (!dirs.has(target)) return { ok: false, error: `ENOENT: no such directory: ${target}` };
      const prefix = target === ROOT_DIR ? ROOT_DIR + "/" : target + "/";
      const entries = [];
      for (const d of dirs) {
        if (d !== target && d.startsWith(prefix)) entries.push({ path: d, type: "dir", size: 0 });
      }
      for (const [fp, content] of files.entries()) {
        if (fp.startsWith(prefix)) entries.push({ path: fp, type: "file", size: content.length });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      return { ok: true, path: target, entries };
    }

    function directChildren(dirPath) {
      const target = normPath(dirPath || ".", cwd);
      const prefix = target + "/";
      const seen = new Map();
      for (const d of dirs) {
        if (!d.startsWith(prefix)) continue;
        const rest = d.slice(prefix.length);
        const first = rest.split("/")[0];
        if (first && !seen.has(first)) seen.set(first, { name: first, type: "dir", size: 0 });
      }
      for (const [fp, content] of files.entries()) {
        if (!fp.startsWith(prefix)) continue;
        const rest = fp.slice(prefix.length);
        const idx = rest.indexOf("/");
        if (idx === -1) {
          seen.set(rest, { name: rest, type: "file", size: content.length });
        } else {
          const first = rest.slice(0, idx);
          if (!seen.has(first)) seen.set(first, { name: first, type: "dir", size: 0 });
        }
      }
      return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    function removePath(rawPath, recursive) {
      const p = normPath(rawPath, cwd);
      if (p === ROOT_DIR) return { ok: false, error: "Cannot remove /workspace root" };
      if (files.has(p)) {
        files.delete(p);
        return { ok: true };
      }
      if (dirs.has(p)) {
        const prefix = p + "/";
        const hasChildren = [...files.keys()].some((k) => k.startsWith(prefix)) || [...dirs].some((d) => d.startsWith(prefix));
        if (hasChildren && !recursive) return { ok: false, error: `rm: ${p}: is a directory (use -r)` };
        for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
        for (const d of [...dirs]) if (d === p || d.startsWith(prefix)) dirs.delete(d);
        return { ok: true };
      }
      return { ok: false, error: `rm: ${p}: No such file or directory` };
    }

    // --- Sandboxed JavaScript execution ---
    function runJS(code, scriptArgs, stdinText) {
      let stdout = "";
      let stderr = "";
      const appendOut = (s) => {
        if (stdout.length < MAX_OUTPUT_CHARS) stdout += s;
      };
      const appendErr = (s) => {
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += s;
      };
      const sandboxConsole = {
        log: (...args) => appendOut(args.map(formatVal).join(" ") + "\n"),
        info: (...args) => appendOut(args.map(formatVal).join(" ") + "\n"),
        warn: (...args) => appendErr(args.map(formatVal).join(" ") + "\n"),
        error: (...args) => appendErr(args.map(formatVal).join(" ") + "\n"),
        table: (data) => appendOut(formatVal(data) + "\n"),
      };
      const sandboxFs = {
        readFileSync: (p) => {
          const r = readFile(p);
          if (!r.ok) throw new Error(r.error);
          return files.get(r.path);
        },
        writeFileSync: (p, data) => {
          const r = writeFile(p, typeof data === "string" ? data : String(data ?? ""), false);
          if (!r.ok) throw new Error(r.error);
        },
        appendFileSync: (p, data) => {
          const r = writeFile(p, typeof data === "string" ? data : String(data ?? ""), true);
          if (!r.ok) throw new Error(r.error);
        },
        existsSync: (p) => {
          const np = normPath(p, cwd);
          return files.has(np) || dirs.has(np);
        },
        readdirSync: (p) => directChildren(p || ".").map((e) => e.name),
        mkdirSync: (p) => ensureDir(p),
        rmSync: (p, opts) => {
          const r = removePath(p, Boolean(opts && opts.recursive));
          if (!r.ok && !(opts && opts.force)) throw new Error(r.error);
        },
        statSync: (p) => {
          const np = normPath(p, cwd);
          if (files.has(np)) return { isFile: () => true, isDirectory: () => false, size: files.get(np).length };
          if (dirs.has(np)) return { isFile: () => false, isDirectory: () => true, size: 0 };
          throw new Error(`ENOENT: ${np}`);
        },
      };
      const sandboxPath = {
        join: (...parts) => normPath(parts.join("/"), cwd),
        resolve: (...parts) => normPath(parts.join("/"), cwd),
        basename,
        dirname: parentDir,
        extname,
      };
      const sandboxProcess = {
        cwd: () => cwd,
        argv: ["node", "script.js", ...(scriptArgs || [])],
        env: { ...env },
        stdinText: stdinText || "",
      };
      const sandboxRequire = (mod) => {
        if (mod === "fs" || mod === "node:fs") return sandboxFs;
        if (mod === "path" || mod === "node:path") return sandboxPath;
        if (typeof mod === "string" && (mod.startsWith("./") || mod.startsWith("../") || mod.startsWith("/") || mod.endsWith(".json") || mod.endsWith(".js"))) {
          const resolved = normPath(mod, cwd);
          const candidate = files.has(resolved) ? resolved
            : files.has(resolved + ".json") ? resolved + ".json"
            : files.has(resolved + ".js") ? resolved + ".js"
            : null;
          if (candidate) {
            const raw = files.get(candidate);
            if (candidate.endsWith(".json")) return JSON.parse(raw);
            const modObj = { exports: {} };
            const subFn = new Function("module", "exports", "require", "fs", "path", "console", "process", `"use strict";\n{\n${raw}\n}`);
            subFn(modObj, modObj.exports, sandboxRequire, sandboxFs, sandboxPath, sandboxConsole, sandboxProcess);
            return modObj.exports;
          }
        }
        throw new Error(`Module '${mod}' is not available in client sandbox (supported: fs, path, or local /workspace .json/.js files)`);
      };

      try {
        // Normalize simple ESM imports so both `import fs from 'fs'` and `const fs = require('fs')` work cleanly.
        const normalizedCode = String(code)
          .replace(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+['"](node:)?(fs|path)['"]\s*;?/gm, "const $1 = require('$3');")
          .replace(/^\s*import\s+\{([^}]+)\}\s+from\s+['"](node:)?(fs|path)['"]\s*;?/gm, "const {$1} = require('$3');");
        // Wrap in a block `{ ... }` so `const fs = require('fs')` shadows the injected `fs` parameter cleanly without SyntaxError.
        const wrappedBody = /^\s*return\s*\(/.test(normalizedCode)
          ? `"use strict";\n${normalizedCode}`
          : `"use strict";\n{\n${normalizedCode}\n}`;
        // Shadow browser/network globals so untrusted code cannot access DOM/cookies/network
        const fn = new Function(
          "fs", "path", "console", "process", "require", "STDIN",
          "fetch", "XMLHttpRequest", "WebSocket", "EventSource",
          "window", "document", "localStorage", "sessionStorage", "indexedDB", "navigator", "location", "importScripts",
          wrappedBody
        );
        const result = fn(
          sandboxFs, sandboxPath, sandboxConsole, sandboxProcess, sandboxRequire, stdinText || "",
          undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined
        );
        return { exit_code: 0, stdout, stderr, result };
      } catch (err) {
        appendErr((err && err.stack ? err.message : String(err)) + "\n");
        return { exit_code: 1, stdout, stderr, result: undefined };
      }
    }

    // --- Compact jq evaluator ---
    function evalJq(expr, data) {
      const pipes = [];
      let cur = "";
      let depth = 0;
      let inStr = null;
      for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (inStr) {
          cur += ch;
          if (ch === inStr && expr[i - 1] !== "\\") inStr = null;
          continue;
        }
        if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        if (ch === ")" || ch === "]" || ch === "}") depth--;
        if (ch === "|" && depth === 0) { pipes.push(cur.trim()); cur = ""; continue; }
        cur += ch;
      }
      if (cur.trim()) pipes.push(cur.trim());

      let vals = [data];
      for (const stage of pipes) {
        const next = [];
        for (const v of vals) {
          if (stage === ".") { next.push(v); continue; }
          if (stage === ".[]") {
            if (Array.isArray(v)) next.push(...v);
            else if (v && typeof v === "object") next.push(...Object.values(v));
            continue;
          }
          if (stage === "length") {
            next.push(Array.isArray(v) || typeof v === "string" ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0);
            continue;
          }
          if (stage === "keys") {
            next.push(v && typeof v === "object" ? Object.keys(v).sort() : []);
            continue;
          }
          if (stage === "add") {
            if (Array.isArray(v) && v.length) {
              next.push(typeof v[0] === "number" ? v.reduce((a, b) => a + b, 0) : v.join(""));
            } else next.push(null);
            continue;
          }
          if (stage === "min" && Array.isArray(v)) { next.push(Math.min(...v)); continue; }
          if (stage === "max" && Array.isArray(v)) { next.push(Math.max(...v)); continue; }
          if (stage === "reverse" && Array.isArray(v)) { next.push([...v].reverse()); continue; }
          if (stage === "sort" && Array.isArray(v)) { next.push([...v].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))); continue; }
          const sortByM = stage.match(/^sort_by\(\.([a-zA-Z0-9_]+)\)$/);
          if (sortByM && Array.isArray(v)) {
            const k = sortByM[1];
            next.push([...v].sort((a, b) => (a?.[k] < b?.[k] ? -1 : a?.[k] > b?.[k] ? 1 : 0)));
            continue;
          }
          const mapM = stage.match(/^map\((.+)\)$/);
          if (mapM && Array.isArray(v)) {
            next.push(v.flatMap((item) => evalJq(mapM[1], item)));
            continue;
          }
          // Path lookup like .a.b[0].c
          if (stage.startsWith(".")) {
            let acc = [v];
            const segs = stage.slice(1).match(/\[\]|\[\d+\]|[^.\[\]]+/g) || [];
            for (const seg of segs) {
              const step = [];
              for (const item of acc) {
                if (seg === "[]") {
                  if (Array.isArray(item)) step.push(...item);
                } else if (seg.startsWith("[")) {
                  const idx = Number(seg.slice(1, -1));
                  step.push(Array.isArray(item) ? item[idx] : undefined);
                } else {
                  step.push(item && typeof item === "object" ? item[seg] : undefined);
                }
              }
              acc = step;
            }
            next.push(...acc);
            continue;
          }
          next.push(v);
        }
        vals = next;
      }
      return vals;
    }

    // --- Shell tokenizer & parser ---
    function expandVars(str) {
      return str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => env[a || b] ?? "");
    }

    function tokenize(line) {
      const tokens = [];
      let cur = "";
      let inQuote = null;
      let hasToken = false;
      const pushCur = () => {
        if (hasToken) { tokens.push({ type: "word", value: cur }); cur = ""; hasToken = false; }
      };
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuote) {
          if (ch === "\\" && inQuote === '"' && i + 1 < line.length) {
            cur += line[++i];
          } else if (ch === inQuote) {
            inQuote = null;
          } else {
            cur += ch;
          }
          continue;
        }
        if (ch === "\\" && i + 1 < line.length) { cur += line[++i]; hasToken = true; continue; }
        if (ch === "'" || ch === '"') { inQuote = ch; hasToken = true; continue; }
        if (/\s/.test(ch)) { pushCur(); continue; }
        if (ch === "#") { pushCur(); break; }
        const two = line.slice(i, i + 2);
        if (two === "&&" || two === "||" || two === ">>") {
          pushCur();
          tokens.push({ type: "op", value: two });
          i++;
          continue;
        }
        if (ch === "|" || ch === ";" || ch === ">") {
          pushCur();
          tokens.push({ type: "op", value: ch });
          continue;
        }
        cur += ch;
        hasToken = true;
      }
      pushCur();
      return tokens;
    }

    function runSingleCommand(words, stdin) {
      if (!words.length) return { exit_code: 0, stdout: "", stderr: "" };
      // Handle leading VAR=VAL assignments
      let idx = 0;
      while (idx < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx])) {
        const eq = words[idx].indexOf("=");
        env[words[idx].slice(0, eq)] = words[idx].slice(eq + 1);
        idx++;
      }
      if (idx >= words.length) return { exit_code: 0, stdout: "", stderr: "" };

      const cmd = words[idx];
      const args = words.slice(idx + 1);

      const readInput = (fileArgs) => {
        if (!fileArgs.length) return { ok: true, text: stdin || "" };
        let out = "";
        for (const f of fileArgs) {
          const r = readFile(f);
          if (!r.ok) return { ok: false, error: r.error };
          out += files.get(r.path);
          if (out && !out.endsWith("\n")) out += "\n";
        }
        return { ok: true, text: out };
      };

      switch (cmd) {
        case "pwd":
          return { exit_code: 0, stdout: cwd + "\n", stderr: "" };
        case "cd": {
          const target = normPath(args[0] || ROOT_DIR, cwd);
          if (!dirs.has(target)) return { exit_code: 1, stdout: "", stderr: `cd: ${target}: No such directory\n` };
          cwd = target;
          env.PWD = cwd;
          return { exit_code: 0, stdout: "", stderr: "" };
        }
        case "echo": {
          const noNewline = args[0] === "-n";
          const rest = noNewline ? args.slice(1) : args;
          return { exit_code: 0, stdout: rest.join(" ") + (noNewline ? "" : "\n"), stderr: "" };
        }
        case "ls": {
          const flags = new Set();
          const targets = [];
          for (const a of args) {
            if (a.startsWith("-") && a.length > 1) {
              for (const c of a.slice(1)) flags.add(c);
            } else targets.push(a);
          }
          const target = targets[0] || ".";
          if (flags.has("R")) {
            const res = listFiles(target);
            if (!res.ok) return { exit_code: 1, stdout: "", stderr: res.error + "\n" };
            const lines = res.entries.map((e) => (flags.has("l") ? `${e.type === "dir" ? "d" : "-"} ${String(e.size).padStart(7)} ${e.path}` : e.path));
            return { exit_code: 0, stdout: lines.join("\n") + (lines.length ? "\n" : ""), stderr: "" };
          }
          const np = normPath(target, cwd);
          if (files.has(np)) {
            const sz = files.get(np).length;
            return { exit_code: 0, stdout: flags.has("l") ? `- ${String(sz).padStart(7)} ${basename(np)}\n` : basename(np) + "\n", stderr: "" };
          }
          if (!dirs.has(np)) return { exit_code: 1, stdout: "", stderr: `ls: ${target}: No such file or directory\n` };
          const kids = directChildren(np).filter((e) => flags.has("a") || !e.name.startsWith("."));
          const lines = kids.map((e) => (flags.has("l") ? `${e.type === "dir" ? "d" : "-"} ${String(e.size).padStart(7)} ${e.name}${e.type === "dir" ? "/" : ""}` : `${e.name}${e.type === "dir" ? "/" : ""}`));
          return { exit_code: 0, stdout: lines.join("\n") + (lines.length ? "\n" : ""), stderr: "" };
        }
        case "mkdir": {
          const targets = args.filter((a) => !a.startsWith("-"));
          for (const t of targets) ensureDir(t);
          return { exit_code: 0, stdout: "", stderr: "" };
        }
        case "touch": {
          for (const t of args) {
            const np = normPath(t, cwd);
            if (!files.has(np)) writeFile(np, "", false);
          }
          return { exit_code: 0, stdout: "", stderr: "" };
        }
        case "rm": {
          let rec = false;
          let force = false;
          const targets = [];
          for (const a of args) {
            if (a.startsWith("-")) {
              if (a.includes("r") || a.includes("R")) rec = true;
              if (a.includes("f")) force = true;
            } else targets.push(a);
          }
          for (const t of targets) {
            const r = removePath(t, rec);
            if (!r.ok && !force) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          }
          return { exit_code: 0, stdout: "", stderr: "" };
        }
        case "cp":
        case "mv": {
          if (args.length < 2) return { exit_code: 1, stdout: "", stderr: `${cmd}: missing operand\n` };
          const src = normPath(args[0], cwd);
          const dst = normPath(args[1], cwd);
          if (!files.has(src)) return { exit_code: 1, stdout: "", stderr: `${cmd}: ${args[0]}: No such file\n` };
          const target = dirs.has(dst) ? dst + "/" + basename(src) : dst;
          const w = writeFile(target, files.get(src), false);
          if (!w.ok) return { exit_code: 1, stdout: "", stderr: w.error + "\n" };
          if (cmd === "mv") files.delete(src);
          return { exit_code: 0, stdout: "", stderr: "" };
        }
        case "cat": {
          const r = readInput(args);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          return { exit_code: 0, stdout: r.text, stderr: "" };
        }
        case "head":
        case "tail": {
          let n = 10;
          const fileArgs = [];
          for (let i = 0; i < args.length; i++) {
            if (args[i] === "-n" && i + 1 < args.length) n = Number(args[++i]) || 10;
            else if (/^-\d+$/.test(args[i])) n = Number(args[i].slice(1)) || 10;
            else fileArgs.push(args[i]);
          }
          const r = readInput(fileArgs);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          const lines = r.text.replace(/\n$/, "").split("\n");
          const out = cmd === "head" ? lines.slice(0, n) : lines.slice(-n);
          return { exit_code: 0, stdout: out.join("\n") + (out.length ? "\n" : ""), stderr: "" };
        }
        case "wc": {
          const flags = new Set();
          const fileArgs = [];
          for (const a of args) {
            if (a.startsWith("-")) { for (const c of a.slice(1)) flags.add(c); }
            else fileArgs.push(a);
          }
          const r = readInput(fileArgs);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          const lines = r.text ? r.text.replace(/\n$/, "").split("\n").length : 0;
          const wordsCount = r.text.trim() ? r.text.trim().split(/\s+/).length : 0;
          const chars = r.text.length;
          if (flags.size === 0) return { exit_code: 0, stdout: `${lines} ${wordsCount} ${chars}\n`, stderr: "" };
          const parts = [];
          if (flags.has("l")) parts.push(lines);
          if (flags.has("w")) parts.push(wordsCount);
          if (flags.has("c")) parts.push(chars);
          return { exit_code: 0, stdout: parts.join(" ") + "\n", stderr: "" };
        }
        case "grep": {
          const flags = new Set();
          const pos = [];
          for (const a of args) {
            if (a.startsWith("-") && a.length > 1 && pos.length === 0) {
              for (const c of a.slice(1)) flags.add(c);
            } else pos.push(a);
          }
          if (!pos.length) return { exit_code: 1, stdout: "", stderr: "grep: missing pattern\n" };
          const re = new RegExp(pos[0], flags.has("i") ? "i" : "");
          const r = readInput(pos.slice(1));
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          const lines = r.text.replace(/\n$/, "").split("\n");
          const matched = [];
          lines.forEach((l, i) => {
            const hit = re.test(l);
            if (flags.has("v") ? !hit : hit) matched.push(flags.has("n") ? `${i + 1}:${l}` : l);
          });
          if (flags.has("c")) return { exit_code: 0, stdout: `${matched.length}\n`, stderr: "" };
          return { exit_code: matched.length ? 0 : 1, stdout: matched.join("\n") + (matched.length ? "\n" : ""), stderr: "" };
        }
        case "sort": {
          const flags = new Set();
          let delim = null;
          let keyCol = null;
          const fileArgs = [];
          for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === "-t" && i + 1 < args.length) delim = args[++i];
            else if (a === "-k" && i + 1 < args.length) keyCol = parseInt(args[++i], 10);
            else if (a.startsWith("-")) { for (const c of a.slice(1)) flags.add(c); }
            else fileArgs.push(a);
          }
          const r = readInput(fileArgs);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          let lines = r.text.replace(/\n$/, "").split("\n").filter((l) => l.length > 0);
          const extract = (l) => {
            if (!keyCol) return l;
            const cols = delim ? l.split(delim) : l.trim().split(/\s+/);
            return cols[keyCol - 1] ?? "";
          };
          lines.sort((a, b) => {
            const ka = extract(a);
            const kb = extract(b);
            let cmp = flags.has("n") ? (parseFloat(ka) || 0) - (parseFloat(kb) || 0) : ka.localeCompare(kb);
            return flags.has("r") ? -cmp : cmp;
          });
          if (flags.has("u")) lines = [...new Set(lines)];
          return { exit_code: 0, stdout: lines.join("\n") + (lines.length ? "\n" : ""), stderr: "" };
        }
        case "uniq": {
          const count = args.includes("-c");
          const fileArgs = args.filter((a) => !a.startsWith("-"));
          const r = readInput(fileArgs);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          const lines = r.text.replace(/\n$/, "").split("\n");
          const out = [];
          for (const l of lines) {
            if (out.length && out[out.length - 1].line === l) out[out.length - 1].n++;
            else out.push({ line: l, n: 1 });
          }
          return { exit_code: 0, stdout: out.map((x) => (count ? `${String(x.n).padStart(4)} ${x.line}` : x.line)).join("\n") + "\n", stderr: "" };
        }
        case "find": {
          const target = args[0] && !args[0].startsWith("-") ? args[0] : ".";
          const nameIdx = args.indexOf("-name");
          const pat = nameIdx >= 0 && args[nameIdx + 1] ? new RegExp("^" + args[nameIdx + 1].replace(/\./g, "\\.").replace(/\*/g, ".*") + "$") : null;
          const res = listFiles(target);
          if (!res.ok) return { exit_code: 1, stdout: "", stderr: res.error + "\n" };
          const out = res.entries.filter((e) => !pat || pat.test(basename(e.path))).map((e) => e.path);
          return { exit_code: 0, stdout: out.join("\n") + (out.length ? "\n" : ""), stderr: "" };
        }
        case "jq": {
          let rawOut = false;
          const pos = [];
          for (const a of args) {
            if (a === "-r") rawOut = true;
            else if (!a.startsWith("-")) pos.push(a);
          }
          const expr = pos[0] || ".";
          const r = readInput(pos.slice(1));
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          try {
            const parsed = JSON.parse(r.text);
            const vals = evalJq(expr, parsed);
            const out = vals.map((v) => (rawOut && typeof v === "string" ? v : JSON.stringify(v, null, 2))).join("\n");
            return { exit_code: 0, stdout: out + "\n", stderr: "" };
          } catch (e) {
            return { exit_code: 1, stdout: "", stderr: `jq: ${e.message}\n` };
          }
        }
        case "node":
        case "js": {
          if (args[0] === "-e" || args[0] === "-p") {
            const code = args.slice(1).join(" ");
            const wrapped = args[0] === "-p" ? `console.log((${code}));` : code;
            const res = runJS(wrapped, [], stdin);
            return { exit_code: res.exit_code, stdout: res.stdout, stderr: res.stderr };
          }
          if (cmd === "js" && args.length && !files.has(normPath(args[0], cwd))) {
            const code = args.join(" ");
            const res = runJS(`return (${code});`, [], stdin);
            if (res.exit_code === 0 && !res.stdout && res.result !== undefined) {
              res.stdout = formatVal(res.result) + "\n";
            }
            return { exit_code: res.exit_code, stdout: res.stdout, stderr: res.stderr };
          }
          if (!args.length) return { exit_code: 1, stdout: "", stderr: `${cmd}: pass a script file or -e "code"\n` };
          const r = readFile(args[0]);
          if (!r.ok) return { exit_code: 1, stdout: "", stderr: r.error + "\n" };
          const res = runJS(files.get(r.path), args.slice(1), stdin);
          return { exit_code: res.exit_code, stdout: res.stdout, stderr: res.stderr };
        }
        case "calc":
        case "bc": {
          const expr = args.length ? args.join(" ") : (stdin || "").trim();
          const res = runJS(`return (${expr});`, [], "");
          if (res.exit_code !== 0) return { exit_code: 1, stdout: "", stderr: res.stderr };
          return { exit_code: 0, stdout: formatVal(res.result) + "\n", stderr: "" };
        }
        default:
          return {
            exit_code: 127,
            stdout: "",
            stderr: `sandbox: command not found: ${cmd} (available: node, js, jq, calc, ls, cat, head, tail, grep, sort, uniq, wc, find, echo, mkdir, touch, rm, cp, mv, pwd, cd)\n`,
          };
      }
    }

    function runPipeline(tokens) {
      // Split by pipe |
      const stages = [];
      let cur = [];
      for (const t of tokens) {
        if (t.type === "op" && t.value === "|") { stages.push(cur); cur = []; }
        else cur.push(t);
      }
      stages.push(cur);

      let stdin = "";
      let lastRes = { exit_code: 0, stdout: "", stderr: "" };
      let allStderr = "";
      for (const stage of stages) {
        let redirectFile = null;
        let redirectAppend = false;
        const words = [];
        for (let i = 0; i < stage.length; i++) {
          const tok = stage[i];
          if (tok.type === "op" && (tok.value === ">" || tok.value === ">>")) {
            redirectAppend = tok.value === ">>";
            if (i + 1 < stage.length) redirectFile = stage[++i].value;
          } else {
            words.push(expandVars(tok.value));
          }
        }
        lastRes = runSingleCommand(words, stdin);
        if (lastRes.stderr) allStderr += lastRes.stderr;
        if (redirectFile) {
          const w = writeFile(redirectFile, lastRes.stdout, redirectAppend);
          if (!w.ok) { allStderr += w.error + "\n"; lastRes.exit_code = 1; }
          stdin = "";
          lastRes.stdout = "";
        } else {
          stdin = lastRes.stdout;
        }
      }
      return { exit_code: lastRes.exit_code, stdout: stdin, stderr: allStderr };
    }

    function exec(rawCommand, optCwd) {
      const t0 = Date.now();
      if (optCwd) {
        const np = normPath(optCwd, cwd);
        if (dirs.has(np)) { cwd = np; env.PWD = cwd; }
      }
      const script = String(rawCommand || "").trim();
      if (!script) return { exit_code: 0, stdout: "", stderr: "", cwd, duration_ms: 0, truncated: false };

      // Handle simple heredoc: cat << 'EOF' > file\n...\nEOF
      const heredocM = script.match(/^cat\s+<<\s*['"]?([A-Za-z0-9_]+)['"]?\s*(>>?)\s*(\S+)\s*\n([\s\S]*?)\n\1\s*$/);
      if (heredocM) {
        const [, , op, target, body] = heredocM;
        const w = writeFile(target, body + "\n", op === ">>");
        return {
          exit_code: w.ok ? 0 : 1,
          stdout: "",
          stderr: w.ok ? "" : w.error + "\n",
          cwd,
          duration_ms: Date.now() - t0,
          truncated: false,
        };
      }

      // Support multiline scripts separated by newlines (treated like `;`)
      const lines = script.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
      let totalStdout = "";
      let totalStderr = "";
      let lastCode = 0;

      for (const line of lines) {
        const tokens = tokenize(line);
        if (!tokens.length) continue;
        // Split on ;, &&, ||
        const segments = [];
        let seg = [];
        let nextCond = "always";
        for (const t of tokens) {
          if (t.type === "op" && (t.value === ";" || t.value === "&&" || t.value === "||")) {
            segments.push({ cond: nextCond, tokens: seg });
            seg = [];
            nextCond = t.value === "&&" ? "and" : t.value === "||" ? "or" : "always";
          } else {
            seg.push(t);
          }
        }
        segments.push({ cond: nextCond, tokens: seg });

        for (const s of segments) {
          if (s.cond === "and" && lastCode !== 0) continue;
          if (s.cond === "or" && lastCode === 0) continue;
          const r = runPipeline(s.tokens);
          lastCode = r.exit_code;
          totalStdout += r.stdout;
          totalStderr += r.stderr;
        }
      }

      let truncated = false;
      if (totalStdout.length > MAX_OUTPUT_CHARS) {
        totalStdout = totalStdout.slice(0, MAX_OUTPUT_CHARS) + "\n...[truncated]";
        truncated = true;
      }
      if (totalStderr.length > MAX_OUTPUT_CHARS) {
        totalStderr = totalStderr.slice(0, MAX_OUTPUT_CHARS) + "\n...[truncated]";
        truncated = true;
      }
      return {
        exit_code: lastCode,
        stdout: totalStdout,
        stderr: totalStderr,
        cwd,
        duration_ms: Date.now() - t0,
        truncated,
      };
    }

    function exportState() {
      return {
        cwd,
        dirs: [...dirs],
        files: Object.fromEntries(files.entries()),
      };
    }

    function importState(state) {
      files.clear();
      dirs.clear();
      dirs.add(ROOT_DIR);
      cwd = ROOT_DIR;
      if (!state || typeof state !== "object") return;
      if (Array.isArray(state.dirs)) for (const d of state.dirs) dirs.add(normPath(d, ROOT_DIR));
      if (state.files && typeof state.files === "object") {
        for (const [k, v] of Object.entries(state.files)) writeFile(k, String(v ?? ""), false);
      }
      if (typeof state.cwd === "string" && dirs.has(state.cwd)) {
        cwd = state.cwd;
        env.PWD = cwd;
      }
    }

    return { exec, readFile, writeFile, listFiles, exportState, importState };
  }

  const api = { createSandbox, ROOT_DIR };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.CregSandbox = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
