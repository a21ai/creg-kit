import React from "react";

function extractHeadline(text: string): string {
  const bold = /\*\*([^*]{4,90})\*\*/.exec(text);
  if (bold) return bold[1].trim();
  const firstLine = text.split("\n").find((l) => l.trim().length > 0)?.trim() ?? "";
  return firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine || "Thinking";
}

export function ReasoningBlock({
  text,
  active,
  durationMs,
}: {
  text: string;
  active: boolean;
  durationMs?: number;
}) {
  if (!text.trim()) return null;
  const headline = extractHeadline(text);
  const label = active
    ? headline
    : durationMs && durationMs >= 500
      ? `Thought for ${(durationMs / 1000).toFixed(1)}s`
      : "Thought process";

  return (
    <details className="creg-reasoning">
      <summary className={active ? "creg-shimmer" : undefined}>{label}</summary>
      <div className="creg-reasoning-body">{text}</div>
    </details>
  );
}
