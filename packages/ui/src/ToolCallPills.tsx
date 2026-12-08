import React, { useMemo, useState } from "react";
import type { ToolCallRecord } from "../../core/src/index";

interface GroupedCall {
  key: string;
  summary: string;
  status: ToolCallRecord["status"];
  items: ToolCallRecord[];
  details: string[];
  durationMs: number;
  stagedPath?: string;
}

function formatMs(ms: number): string {
  if (ms <= 0) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function groupWorklogCalls(calls: ToolCallRecord[]): GroupedCall[] {
  const out: GroupedCall[] = [];
  for (const c of calls) {
    const prev = out[out.length - 1];
    // Collapse consecutive finished calls sharing the same summary (e.g. 10x valuation lookups)
    if (
      prev &&
      prev.status === "done" &&
      c.status === "done" &&
      prev.summary === c.summary
    ) {
      prev.items.push(c);
      if (c.detail && !prev.details.includes(c.detail)) {
        prev.details.push(c.detail);
      }
      prev.durationMs += c.durationMs ?? 0;
      if (c.stagedPath && !prev.stagedPath) prev.stagedPath = c.stagedPath;
    } else {
      out.push({
        key: c.id,
        summary: c.summary,
        status: c.status,
        items: [c],
        details: c.detail ? [c.detail] : [],
        durationMs: c.durationMs ?? 0,
        stagedPath: c.stagedPath,
      });
    }
  }
  return out;
}

function summarizeDetails(details: string[]): string {
  if (details.length === 0) return "";
  if (details.length === 1) return details[0];
  const head = details.slice(0, 3).join(", ");
  return details.length > 3 ? `${head} +${details.length - 3}` : head;
}

function buildTraceMarkdown(opts: {
  calls: ToolCallRecord[];
  brand?: string;
  prompt?: string;
  model?: string;
  requestId?: string | null;
  error?: string;
}): string {
  const lines: string[] = [];
  lines.push(`## ${opts.brand || "Creg"} Trace`);
  if (opts.model) lines.push(`- **Model**: \`${opts.model}\``);
  if (opts.requestId) lines.push(`- **Request ID**: \`${opts.requestId}\``);
  if (opts.prompt) lines.push(`- **Prompt**: ${opts.prompt.slice(0, 300)}`);
  lines.push(`- **Steps**: ${opts.calls.length}`);
  if (opts.error) lines.push(`- **Error**: ${opts.error}`);
  lines.push("");
  opts.calls.forEach((c, idx) => {
    const ms = c.durationMs ? ` (${formatMs(c.durationMs)})` : "";
    const status = c.status === "error" ? "ERR" : c.status === "running" ? "RUN" : "OK";
    const detail = c.detail ? ` — ${c.detail}` : "";
    lines.push(`${idx + 1}. [${status}] \`${c.name}\`${detail}${ms}`);
    if (c.args && Object.keys(c.args).length > 0) {
      lines.push(`   - args: \`${JSON.stringify(c.args).slice(0, 400)}\``);
    }
    if (c.stagedPath) {
      lines.push(`   - staged: \`${c.stagedPath}\``);
    }
    if (c.error) {
      lines.push(`   - error: ${c.error.slice(0, 300)}`);
    } else if (c.resultPreview) {
      lines.push(`   - output: \`${c.resultPreview.replace(/\s+/g, " ").slice(0, 260)}\``);
    }
  });
  return lines.join("\n");
}

export interface ToolCallPillsProps {
  calls: ToolCallRecord[];
  brand?: string;
  prompt?: string;
  model?: string;
  requestId?: string | null;
  error?: string;
}

export function ToolCallPills({
  calls,
  brand = "Creg",
  prompt,
  model,
  requestId,
  error,
}: ToolCallPillsProps) {
  const [open, setOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const grouped = useMemo(() => groupWorklogCalls(calls), [calls]);
  if (calls.length === 0) return null;

  const running = calls.find((c) => c.status === "running");
  const errorCount = calls.filter((c) => c.status === "error").length;
  const topSummaries = [...new Set(calls.map((c) => c.summary))].slice(0, 2).join(" · ");
  const totalMs = calls.reduce((acc, c) => acc + (c.durationMs ?? 0), 0);

  const copyTrace = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(
        buildTraceMarkdown({ calls, brand, prompt, model, requestId, error }),
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="creg-worklog">
      <div className="creg-worklog-bar">
        <button
          type="button"
          className="creg-worklog-head"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <span aria-hidden>{running ? "⚡" : errorCount > 0 ? "!" : "✓"}</span>
          <span className={running ? "creg-shimmer" : "creg-worklog-title"}>
            {running ? running.summary : topSummaries}
          </span>
          <span className="creg-worklog-count">
            {calls.length} {calls.length === 1 ? "step" : "steps"}
            {totalMs > 0 && !running ? ` · ${formatMs(totalMs)}` : ""}
          </span>
          <span aria-hidden>{open ? "▾" : "▸"}</span>
        </button>
        <button
          type="button"
          className="creg-worklog-copy"
          onClick={(e) => void copyTrace(e)}
          title="Copy structured trace to clipboard"
          aria-label="Copy trace"
        >
          {copied ? "Copied" : "Copy trace"}
        </button>
      </div>

      {open && (
        <div className="creg-worklog-list">
          {grouped.map((g) => {
            const isExpanded = expandedKey === g.key;
            const detailSummary = summarizeDetails(g.details);
            const hasInspectable = g.items.some(
              (it) => it.args || it.resultPreview || it.error || it.stagedPath || g.items.length > 1,
            );
            return (
              <div key={g.key} className="creg-worklog-group">
                <button
                  type="button"
                  className="creg-worklog-item"
                  data-status={g.status}
                  onClick={() =>
                    hasInspectable && setExpandedKey((cur) => (cur === g.key ? null : g.key))
                  }
                  style={{ cursor: hasInspectable ? "pointer" : "default" }}
                >
                  <span aria-hidden>
                    {g.status === "running" ? "◌" : g.status === "error" ? "✕" : "✓"}
                  </span>
                  <span className="creg-worklog-summary">
                    {g.summary}
                    {g.items.length > 1 && (
                      <span className="creg-worklog-mult">×{g.items.length}</span>
                    )}
                  </span>
                  {detailSummary && (
                    <span className="creg-worklog-detail" title={g.details.join(", ")}>
                      {detailSummary}
                    </span>
                  )}
                  {g.stagedPath && (
                    <span className="creg-worklog-detail" title="Staged to sandbox">
                      → {g.stagedPath}
                    </span>
                  )}
                  {g.durationMs > 0 && (
                    <span className="creg-worklog-ms">{formatMs(g.durationMs)}</span>
                  )}
                </button>

                {isExpanded && (
                  <div className="creg-worklog-inspect">
                    {g.items.map((it) => (
                      <div key={it.id} className="creg-worklog-sub">
                        <div className="creg-worklog-sub-head">
                          <code>{it.name}</code>
                          {it.detail && <span>{it.detail}</span>}
                          {it.durationMs ? (
                            <span className="creg-worklog-ms">{formatMs(it.durationMs)}</span>
                          ) : null}
                        </div>
                        {it.args && Object.keys(it.args).length > 0 && (
                          <pre className="creg-worklog-pre">
                            {JSON.stringify(it.args, null, 2)}
                          </pre>
                        )}
                        {it.stagedPath && (
                          <div className="creg-worklog-meta">Staged: {it.stagedPath}</div>
                        )}
                        {it.error && (
                          <pre className="creg-worklog-pre creg-worklog-pre--err">
                            {it.error}
                          </pre>
                        )}
                        {!it.error && it.resultPreview && (
                          <pre className="creg-worklog-pre">{it.resultPreview}</pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
