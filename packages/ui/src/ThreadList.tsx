import React, { useMemo, useState, type ReactNode } from "react";
import type { ThreadDoc } from "../../core/src/index";

function bucketLabel(updatedMs: number, now: number): string {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const dayMs = 86_400_000;
  if (updatedMs >= todayMs) return "Today";
  if (updatedMs >= todayMs - dayMs) return "Yesterday";
  if (updatedMs >= todayMs - 7 * dayMs) return "Previous 7 days";
  return "Older";
}

function shortAge(updatedMs: number, now: number): string {
  const diff = Math.max(0, now - updatedMs);
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return mins <= 1 ? "now" : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

export function ThreadList<TAction, TExtra>({
  brand = "Creg",
  threads,
  activeThreadId,
  runningThreadIds,
  onNewChat,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
  footer,
}: {
  brand?: string;
  threads: ThreadDoc<TAction, TExtra>[];
  activeThreadId: string | null;
  runningThreadIds: Record<string, boolean>;
  onNewChat: () => void;
  onSelectThread: (id: string) => void;
  onRenameThread: (id: string, title: string) => void;
  onDeleteThread: (id: string) => void;
  footer?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const now = Date.now();

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? threads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.messages.some((m) => m.content.toLowerCase().includes(q)),
        )
      : threads;
    const byBucket = new Map<string, ThreadDoc<TAction, TExtra>[]>();
    for (const t of filtered) {
      const b = bucketLabel(t.updatedMs, now);
      const list = byBucket.get(b) ?? [];
      list.push(t);
      byBucket.set(b, list);
    }
    return ["Today", "Yesterday", "Previous 7 days", "Older"]
      .map((label) => ({ label, items: byBucket.get(label) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [threads, query, now]);

  return (
    <div className="creg-list">
      <div className="creg-list-head">
        <span className="creg-list-brand">{brand}</span>
        <button type="button" className="creg-btn" onClick={onNewChat}>
          + New chat
        </button>
      </div>
      <div className="creg-search">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.7 }}>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          placeholder="Search chats..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="creg-rows-scroll">
        {groups.length === 0 ? (
          <div style={{ padding: "14px 10px", color: "var(--chat-text-dim)", fontSize: 12, opacity: 0.72 }}>
            {query ? "No matching chats." : "No chats yet."}
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.label} className="creg-group">
              <div className="creg-group-label">{g.label}</div>
              <ul className="creg-rows">
                {g.items.map((t) => {
                  const active = t.id === activeThreadId;
                  const running = Boolean(runningThreadIds[t.id]);
                  const isEditing = editingId === t.id;
                  return (
                    <li key={t.id} className={`creg-row${active ? " is-active" : ""}`}>
                      {isEditing ? (
                        <form
                          style={{ flex: 1, padding: "2px 6px" }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            onRenameThread(t.id, draftTitle);
                            setEditingId(null);
                          }}
                        >
                          <input
                            value={draftTitle}
                            onChange={(e) => setDraftTitle(e.target.value)}
                            onBlur={() => {
                              onRenameThread(t.id, draftTitle);
                              setEditingId(null);
                            }}
                            autoFocus
                            style={{
                              width: "100%",
                              height: 26,
                              borderRadius: 6,
                              border: "1px solid var(--chat-accent)",
                              background: "var(--chat-bg)",
                              color: "var(--chat-text)",
                              padding: "0 6px",
                              fontSize: 12.5,
                            }}
                          />
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="creg-row-open"
                            onClick={() => onSelectThread(t.id)}
                          >
                            {running && <span className="creg-row-live" />}
                            <span className="creg-row-title">{t.title}</span>
                            <span
                              style={{
                                marginLeft: "auto",
                                flex: "none",
                                fontSize: 11,
                                color: "var(--chat-text-dim)",
                                opacity: 0.65,
                              }}
                            >
                              {shortAge(t.updatedMs, now)}
                            </span>
                          </button>
                          <div className="creg-row-actions">
                            <button
                              type="button"
                              className="creg-icon-btn"
                              title="Rename"
                              onClick={() => {
                                setEditingId(t.id);
                                setDraftTitle(t.title);
                              }}
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              className="creg-icon-btn"
                              title="Delete"
                              onClick={() => onDeleteThread(t.id)}
                            >
                              ×
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>
      {footer && (
        <div
          style={{
            borderTop: "1px solid color-mix(in srgb, var(--chat-border) 65%, transparent)",
            padding: "6px 8px",
          }}
        >
          {footer}
        </div>
      )}
    </div>
  );
}
