import React, { useMemo, useState } from "react";
import type { ToolCallRecord } from "../../core/src/index";

interface GroupedCall {
  key: string;
  summary: string;
  detail?: string;
  status: ToolCallRecord["status"];
  count: number;
  durationMs: number;
  stagedPath?: string;
}

function groupWorklogCalls(calls: ToolCallRecord[]): GroupedCall[] {
  const out: GroupedCall[] = [];
  for (const c of calls) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.status === "done" &&
      c.status === "done" &&
      prev.summary === c.summary &&
      prev.detail === c.detail
    ) {
      prev.count += 1;
      prev.durationMs += c.durationMs ?? 0;
    } else {
      out.push({
        key: c.id,
        summary: c.summary,
        detail: c.detail,
        status: c.status,
        count: 1,
        durationMs: c.durationMs ?? 0,
        stagedPath: c.stagedPath,
      });
    }
  }
  return out;
}

export function ToolCallPills({ calls }: { calls: ToolCallRecord[] }) {
  const [open, setOpen] = useState(false);
  const grouped = useMemo(() => groupWorklogCalls(calls), [calls]);
  if (calls.length === 0) return null;

  const running = calls.find((c) => c.status === "running");
  const topSummaries = [...new Set(calls.map((c) => c.summary))].slice(0, 2).join(" · ");

  return (
    <div className="creg-worklog">
      <button
        type="button"
        className="creg-worklog-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span aria-hidden>{running ? "⚡" : "✓"}</span>
        <span className={running ? "creg-shimmer" : undefined}>
          {running ? running.summary : topSummaries}
        </span>
        <span className="creg-worklog-count">
          {calls.length} {calls.length === 1 ? "step" : "steps"}
        </span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="creg-worklog-list">
          {grouped.map((g) => (
            <div key={g.key} className="creg-worklog-item" data-status={g.status}>
              <span aria-hidden>
                {g.status === "running" ? "◌" : g.status === "error" ? "✕" : "✓"}
              </span>
              <span>
                {g.summary}
                {g.count > 1 ? ` ×${g.count}` : ""}
              </span>
              {g.detail && <span className="creg-worklog-detail">{g.detail}</span>}
              {g.stagedPath && (
                <span className="creg-worklog-detail" title="Staged to sandbox">
                  → {g.stagedPath}
                </span>
              )}
              {g.durationMs > 0 && (
                <span className="creg-worklog-ms">
                  {g.durationMs >= 1000
                    ? `${(g.durationMs / 1000).toFixed(1)}s`
                    : `${g.durationMs}ms`}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
