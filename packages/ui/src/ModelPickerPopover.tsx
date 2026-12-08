import React, { useMemo, useState } from "react";
import type { AiModel, ThinkingLevel } from "../../core/src/index";

const THINKING_LEVELS: ThinkingLevel[] = ["low", "medium", "high", "extra"];

export function ModelPickerPopover({
  models,
  selectedModel,
  thinkingLevel,
  nitro,
  favorites,
  planName,
  onSelectModel,
  onSetThinkingLevel,
  onSetNitro,
  onToggleFavorite,
}: {
  models: AiModel[];
  selectedModel: string;
  thinkingLevel: ThinkingLevel;
  nitro: boolean;
  favorites: string[];
  planName?: string;
  onSelectModel: (id: string) => void;
  onSetThinkingLevel: (level: ThinkingLevel) => void;
  onSetNitro: (nitro: boolean) => void;
  onToggleFavorite: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const current = useMemo(
    () => models.find((m) => m.id === selectedModel) ?? models[0],
    [models, selectedModel],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? models.filter(
          (m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
        )
      : models;
    return [...list].sort((a, b) => {
      const af = favorites.includes(a.id) ? 0 : 1;
      const bf = favorites.includes(b.id) ? 0 : 1;
      return af - bf;
    });
  }, [models, query, favorites]);

  return (
    <div style={{ position: "relative" }}>
      <button
        type="button"
        className="creg-model-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span style={{ color: "var(--chat-text)", fontWeight: 500 }}>
          {current?.name ?? selectedModel}
        </span>
        <span style={{ opacity: 0.65, textTransform: "capitalize" }}>{thinkingLevel}</span>
        {nitro && <span style={{ opacity: 0.75 }}>⚡</span>}
        <span aria-hidden style={{ opacity: 0.65 }}>⌄</span>
      </button>

      {open && (
        <div className="creg-model-popover" role="dialog" aria-label="Choose model">
          <div className="creg-search" style={{ margin: 0 }}>
            <input
              type="search"
              placeholder="Search models…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>

          <div className="creg-model-list">
            {filtered.map((m) => {
              const active = m.id === selectedModel;
              const fav = favorites.includes(m.id);
              return (
                <div
                  key={m.id}
                  className={`creg-model-opt${active ? " is-active" : ""}`}
                  onClick={() => {
                    onSelectModel(m.id);
                    setOpen(false);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectModel(m.id);
                      setOpen(false);
                    }
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <button
                      type="button"
                      className="creg-icon-btn"
                      style={{ width: 20, height: 20, fontSize: 12 }}
                      title={fav ? "Remove favorite" : "Pin favorite"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(m.id);
                      }}
                    >
                      {fav ? "★" : "☆"}
                    </button>
                    <span style={{ fontWeight: active ? 700 : 500 }}>{m.name}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {m.planIncluded && (
                      <span className="creg-plan-pill">{planName ?? "Included"}</span>
                    )}
                    {typeof m.promptUsdPerM === "number" && (
                      <span style={{ fontSize: 11, color: "var(--chat-text-dim)" }}>
                        ${m.promptUsdPerM}/M
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              borderTop: "1px solid var(--chat-border)",
              paddingTop: 8,
              fontSize: 11.5,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ color: "var(--chat-text-dim)" }}>Reasoning:</span>
              {THINKING_LEVELS.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`creg-btn${thinkingLevel === lvl ? " creg-btn--primary" : ""}`}
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => onSetThinkingLevel(lvl)}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={nitro}
                onChange={(e) => onSetNitro(e.target.checked)}
              />
              <span>Nitro</span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
