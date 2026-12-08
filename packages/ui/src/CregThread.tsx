import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  DictationController,
  isDictationSupported,
  type AttachedFile,
  type AttachedImage,
  type ChatMessage,
  type CregStore,
  type DictationMode,
  type SlashCommandDef,
} from "../../core/src/index";
import { CregLogo } from "./CregLogo";
import { CregMarkdown, type MarkdownLinkProps } from "./Markdown";
import { ModelPickerPopover } from "./ModelPickerPopover";
import { ReasoningBlock } from "./Reasoning";
import { ThreadList } from "./ThreadList";
import { ToolCallPills } from "./ToolCallPills";

export interface StarterPromptItem {
  label: string;
  prompt: string;
}

export interface CregThreadProps<TAction, TExtra> {
  store: CregStore<TAction, TExtra>;
  brand?: string;
  emptyTitle?: string;
  subtitle?: string;
  placeholder?: string;
  starterPrompts?: Array<string | StarterPromptItem>;
  slashCommands?: SlashCommandDef[];
  header?: ReactNode;
  LinkComponent?: ComponentType<MarkdownLinkProps>;
  renderEntityText?: (text: string) => ReactNode;
  onExternalLink?: (href: string) => void;
  renderActionCard?: (action: TAction, ctx: { threadId: string; messageId: string }) => ReactNode;
  renderMessageExtras?: (extras: TExtra, ctx: { threadId: string; messageId: string }) => ReactNode;
  compact?: boolean;
}

const MAX_IMAGES = 4;
const MAX_FILES = 6;
const MAX_FILE_BYTES = 120 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function WaveformIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 10v3" />
      <path d="M6 6v11" />
      <path d="M10 3v18" />
      <path d="M14 8v7" />
      <path d="M18 5v13" />
      <path d="M22 10v3" />
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <rect x="1.5" y="1.5" width="9" height="9" rx="1.75" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="22" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ReloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

function SpeakerIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function FlagIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
      <line x1="4" y1="22" x2="4" y2="15" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

const FEEDBACK_CATEGORIES = [
  { id: "wrong_data", label: "Wrong data" },
  { id: "tool_failed", label: "Tool failed" },
  { id: "hallucinated", label: "Hallucinated" },
  { id: "ux", label: "Style / UX" },
  { id: "other", label: "Other" },
] as const;

export function useCregStore<TAction, TExtra>(store: CregStore<TAction, TExtra>) {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

export function CregThread<TAction, TExtra>({
  store,
  brand = "Creg",
  emptyTitle,
  subtitle = "Ask about your wallet, UTXOs, collections, Runes, or market listings.",
  placeholder,
  starterPrompts = [],
  slashCommands = [],
  header,
  LinkComponent,
  renderEntityText,
  onExternalLink,
  renderActionCard,
  renderMessageExtras,
}: CregThreadProps<TAction, TExtra>) {
  const state = useCregStore(store);
  const thread = useMemo(
    () => state.threads.find((t) => t.id === state.activeThreadId) ?? null,
    [state.threads, state.activeThreadId],
  );
  const isRunning = Boolean(thread && state.runningThreadIds[thread.id]);
  const isEmpty = !thread || thread.messages.length === 0;

  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedbackOpenId, setFeedbackOpenId] = useState<string | null>(null);
  const [feedbackCat, setFeedbackCat] = useState<string>("wrong_data");
  const [feedbackNote, setFeedbackNote] = useState("");
  const [feedbackSentIds, setFeedbackSentIds] = useState<Record<string, boolean>>({});
  const [dictationMode, setDictationMode] = useState<DictationMode>("idle");
  const [slashIndex, setSlashIndex] = useState(0);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dictationRef = useRef<DictationController | null>(null);
  const dictationSupported = useMemo(() => isDictationSupported(), []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
    if (nearBottom || isRunning) {
      el.scrollTop = el.scrollHeight;
    }
  }, [thread?.messages.length, thread?.messages[thread.messages.length - 1]?.content, isRunning]);

  useEffect(() => {
    return () => {
      dictationRef.current?.stop();
    };
  }, []);

  const allSlashCommands = useMemo<SlashCommandDef[]>(
    () => [
      {
        command: "/compact",
        label: "/compact",
        description: "Summarize older turns to free context",
      },
      ...slashCommands,
    ],
    [slashCommands],
  );

  const matchingSlashes = useMemo(() => {
    if (!draft.startsWith("/")) return [];
    const q = draft.toLowerCase();
    return allSlashCommands.filter((c) => c.command.toLowerCase().startsWith(q));
  }, [draft, allSlashCommands]);

  const attachFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    for (const f of arr) {
      if (f.type.startsWith("image/")) {
        if (images.length >= MAX_IMAGES) continue;
        const dataUrl = await readFileAsDataUrl(f);
        setImages((prev) => [
          ...prev.slice(0, MAX_IMAGES - 1),
          { name: f.name, mimeType: f.type, dataUrl },
        ]);
      } else {
        if (files.length >= MAX_FILES) continue;
        const slice = f.slice(0, MAX_FILE_BYTES);
        const text = await slice.text();
        setFiles((prev) => [
          ...prev.slice(0, MAX_FILES - 1),
          { name: f.name, mimeType: f.type || "text/plain", size: f.size, text },
        ]);
      }
    }
  };

  const submitDraft = async (overrideText?: string) => {
    const content = (overrideText ?? draft).trim();
    if (!content && images.length === 0 && files.length === 0) return;

    if (content.startsWith("/")) {
      const [cmd, ...rest] = content.split(" ");
      const found = allSlashCommands.find((c) => c.command === cmd);
      if (found?.run) {
        setDraft("");
        found.run(rest.join(" "));
        return;
      }
    }

    const sendImages = images;
    const sendFiles = files;
    setDraft("");
    setImages([]);
    setFiles([]);
    await store.send(content, {
      threadId: thread?.id,
      images: sendImages.length ? sendImages : undefined,
      files: sendFiles.length ? sendFiles : undefined,
    });
  };

  const toggleDictation = (mode: "dictate" | "talk") => {
    if (!dictationRef.current) dictationRef.current = new DictationController();
    if (dictationMode === mode) {
      dictationRef.current.stop(setDictationMode);
      return;
    }
    dictationRef.current.start(mode, {
      onTranscript: (text) => setDraft(text),
      onAutoSend: (text) => {
        void submitDraft(text);
      },
      onStateChange: setDictationMode,
    });
  };

  const readAloud = (text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text.replace(/[#`*]/g, ""));
    window.speechSynthesis.speak(utt);
  };

  const currentModel = state.models.find((m) => m.id === state.selectedModel);
  const ctxLimit = currentModel?.contextLength ?? 128_000;
  const ctxUsed = thread?.lastPromptTokens ?? 0;

  const normalizedStarters: StarterPromptItem[] = starterPrompts.map((s) =>
    typeof s === "string" ? { label: s, prompt: s } : s,
  );

  const composerEl = (
    <div className="creg-composer">
      {matchingSlashes.length > 0 && (
        <div className="creg-slash-menu" role="listbox">
          {matchingSlashes.map((item, idx) => (
            <button
              key={item.command}
              type="button"
              className={`creg-slash-item${idx === slashIndex ? " is-selected" : ""}`}
              onClick={() => {
                if (item.insertText !== undefined) setDraft(item.insertText);
                else void submitDraft(item.command);
              }}
            >
              <strong>{item.label}</strong>
              <span style={{ color: "var(--chat-text-dim)", fontSize: 11.5 }}>
                {item.description}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="creg-composer-field">
        {(images.length > 0 || files.length > 0) && (
          <div className="creg-attachments">
            {images.map((im, i) => (
              <span key={`im-${i}`} className="creg-chip">
                {im.name}
                <button
                  type="button"
                  style={{ border: 0, background: "transparent", cursor: "pointer", color: "inherit" }}
                  onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  ×
                </button>
              </span>
            ))}
            {files.map((f, i) => (
              <span key={`f-${i}`} className="creg-chip">
                {f.name}
                <button
                  type="button"
                  style={{ border: 0, background: "transparent", cursor: "pointer", color: "inherit" }}
                  onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          value={draft}
          placeholder={
            dictationMode !== "idle"
              ? "Listening…"
              : placeholder ?? (isEmpty ? `Message ${brand}` : `Reply to ${brand}`)
          }
          rows={1}
          onChange={(e) => {
            setDraft(e.target.value);
            setSlashIndex(0);
          }}
          onPaste={(e) => {
            if (e.clipboardData.files?.length) {
              e.preventDefault();
              void attachFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            if (matchingSlashes.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % matchingSlashes.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex((i) => (i - 1 + matchingSlashes.length) % matchingSlashes.length);
                return;
              }
              if (e.key === "Tab") {
                e.preventDefault();
                const sel = matchingSlashes[slashIndex];
                if (sel) setDraft(sel.insertText ?? `${sel.command} `);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submitDraft();
            }
          }}
        />

        <div className="creg-composer-bar">
          <div className="creg-composer-left">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.length) void attachFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="creg-icon-btn"
              title="Attach or drop files"
              onClick={() => fileInputRef.current?.click()}
            >
              <PaperclipIcon />
            </button>

            {ctxUsed > 0 && (
              <button
                type="button"
                className="creg-chip"
                title="Context usage (click to compact)"
                style={{ cursor: "pointer", color: "var(--chat-text-dim)" }}
                onClick={() => thread && void store.compactThread(thread.id)}
              >
                {Math.round((ctxUsed / ctxLimit) * 100)}% ctx
              </button>
            )}
          </div>

          <div className="creg-composer-right">
            <ModelPickerPopover
              models={state.models}
              selectedModel={state.selectedModel}
              thinkingLevel={state.thinkingLevel}
              nitro={state.nitro}
              favorites={state.favorites}
              planName={state.account?.plan.name}
              onSelectModel={(id) => store.setModel(id)}
              onSetThinkingLevel={(lvl) => store.setThinkingLevel(lvl)}
              onSetNitro={(n) => store.setNitro(n)}
              onToggleFavorite={(id) => store.toggleFavoriteModel(id)}
            />

            {dictationSupported && !draft && !isRunning && (
              <button
                type="button"
                className="creg-icon-btn"
                title={dictationMode === "dictate" ? "Stop dictation" : "Dictate"}
                onClick={() => toggleDictation("dictate")}
                style={dictationMode === "dictate" ? { color: "var(--chat-accent)" } : undefined}
              >
                <MicIcon />
              </button>
            )}

            {isRunning ? (
              <button
                type="button"
                className="creg-send-btn creg-send-btn--stop"
                aria-label="Stop"
                onClick={() => store.stop(thread?.id)}
              >
                <StopIcon />
              </button>
            ) : dictationSupported && !draft.trim() && images.length === 0 && files.length === 0 ? (
              <button
                type="button"
                className="creg-send-btn"
                aria-label={dictationMode === "talk" ? "Stop talking" : `Talk to ${brand}`}
                onClick={() => toggleDictation("talk")}
              >
                <WaveformIcon />
              </button>
            ) : (
              <button
                type="button"
                className="creg-send-btn"
                aria-label="Send message"
                disabled={!draft.trim() && images.length === 0 && files.length === 0}
                onClick={() => void submitDraft()}
              >
                <ArrowUpIcon />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  const lastMessage = thread?.messages[thread.messages.length - 1];

  return (
    <div
      className="creg-pane-thread"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) void attachFiles(e.dataTransfer.files);
      }}
    >
      {header}

      {isEmpty ? (
        <div className="creg-stage">
          <div className="creg-empty">
            <div className="creg-mark">
              <CregLogo size={40} weight="fill" />
            </div>
            <h1 className="creg-title">{emptyTitle ?? `Ask ${brand}`}</h1>
            <p className="creg-sub">{subtitle}</p>
          </div>
          {composerEl}
          {normalizedStarters.length > 0 && (
            <div className="creg-starters" aria-label="Suggested prompts">
              {normalizedStarters.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="creg-starter"
                  onClick={() => setDraft(item.prompt)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="creg-viewport" ref={viewportRef}>
            <div className="creg-thread-inner">
              {thread.compaction && (
                <details className="creg-reasoning">
                  <summary>Earlier conversation compacted</summary>
                  <div className="creg-reasoning-body">{thread.compaction.summary}</div>
                </details>
              )}

              {thread.messages.map((msg: ChatMessage<TAction, TExtra>) => {
                if (msg.role === "user") {
                  const isEditing = editingMsgId === msg.id;
                  return (
                    <div key={msg.id} className="creg-msg creg-msg--user">
                      {isEditing ? (
                        <div style={{ width: "100%", maxWidth: 560 }}>
                          <textarea
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            rows={3}
                            style={{
                              width: "100%",
                              padding: 10,
                              borderRadius: 10,
                              border: "1px solid var(--chat-accent)",
                              background: "var(--chat-surface)",
                              color: "var(--chat-text)",
                              font: "inherit",
                            }}
                          />
                          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 6 }}>
                            <button
                              type="button"
                              className="creg-btn"
                              onClick={() => setEditingMsgId(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="creg-btn creg-btn--primary"
                              onClick={() => {
                                const text = editingText;
                                setEditingMsgId(null);
                                void store.editAndFork(thread.id, msg.id, text);
                              }}
                            >
                              Save &amp; Run
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="creg-msg-bubble">
                            {msg.images && msg.images.length > 0 && (
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                                {msg.images.map((im, i) => (
                                  <img
                                    key={i}
                                    src={im.dataUrl}
                                    alt={im.name}
                                    style={{ maxHeight: 120, borderRadius: 8 }}
                                  />
                                ))}
                              </div>
                            )}
                            {msg.files && msg.files.length > 0 && (
                              <div className="creg-attachments">
                                {msg.files.map((f, i) => (
                                  <span key={i} className="creg-chip">
                                    {f.name}
                                  </span>
                                ))}
                              </div>
                            )}
                            {renderEntityText ? renderEntityText(msg.content) : msg.content}
                          </div>
                          <div className="creg-msg-foot">
                            <button
                              type="button"
                              className="creg-icon-btn"
                              title="Edit message"
                              onClick={() => {
                                setEditingMsgId(msg.id);
                                setEditingText(msg.content);
                              }}
                            >
                              <PencilIcon />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                }

                const msgRunning = msg.status === "running";
                const prevUserPrompt = [...thread.messages.slice(0, thread.messages.indexOf(msg))]
                  .reverse()
                  .find((m) => m.role === "user")?.content;
                return (
                  <div key={msg.id} className="creg-msg creg-msg--assistant">
                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <ToolCallPills
                        calls={msg.toolCalls}
                        brand={brand}
                        prompt={prevUserPrompt}
                        model={msg.model}
                        requestId={msg.requestId}
                        error={msg.error}
                      />
                    )}

                    {msg.reasoning && (
                      <ReasoningBlock
                        text={msg.reasoning}
                        active={msgRunning && !msg.content}
                        durationMs={msg.reasoningDurationMs}
                      />
                    )}

                    {msg.content ? (
                      <CregMarkdown
                        content={msg.content}
                        LinkComponent={LinkComponent}
                        renderEntityText={renderEntityText}
                        onExternalLink={onExternalLink}
                      />
                    ) : msgRunning ? (
                      <div className="creg-shimmer" style={{ fontSize: 13 }}>
                        {brand} is thinking…
                      </div>
                    ) : null}

                    {msg.extras && renderMessageExtras && (
                      <div>
                        {renderMessageExtras(msg.extras, {
                          threadId: thread.id,
                          messageId: msg.id,
                        })}
                      </div>
                    )}

                    {msg.actions && msg.actions.length > 0 && renderActionCard && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {msg.actions.map((act, idx) => (
                          <React.Fragment key={idx}>
                            {renderActionCard(act, { threadId: thread.id, messageId: msg.id })}
                          </React.Fragment>
                        ))}
                      </div>
                    )}

                    {msg.citations && msg.citations.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {msg.citations.map((c, i) => (
                          <a
                            key={i}
                            href={c.url}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className="creg-chip"
                            style={{ textDecoration: "none", color: "var(--chat-text)" }}
                          >
                            ↗ {c.title || new URL(c.url).hostname}
                          </a>
                        ))}
                      </div>
                    )}

                    {msg.error && <div className="creg-msg-error">{msg.error}</div>}
                    {msg.status === "stopped" && (
                      <div style={{ fontSize: 12, color: "var(--chat-text-dim)" }}>Stopped.</div>
                    )}

                    {!msgRunning && (
                      <>
                        <div className="creg-msg-foot">
                          {msg.content && (
                            <button
                              type="button"
                              className="creg-icon-btn"
                              aria-label="Copy reply"
                              title="Copy reply"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(msg.content);
                                  setCopiedId(msg.id);
                                  setTimeout(() => setCopiedId(null), 1500);
                                } catch {
                                  // ignore
                                }
                              }}
                            >
                              {copiedId === msg.id ? <CheckIcon /> : <CopyIcon />}
                            </button>
                          )}
                          <button
                            type="button"
                            className="creg-icon-btn"
                            aria-label="Regenerate reply"
                            title="Regenerate"
                            onClick={() => void store.regenerate(thread.id, msg.id)}
                          >
                            <ReloadIcon />
                          </button>
                          {msg.content && (
                            <button
                              type="button"
                              className="creg-icon-btn"
                              aria-label="Read aloud"
                              title="Read aloud"
                              onClick={() => readAloud(msg.content)}
                            >
                              <SpeakerIcon />
                            </button>
                          )}
                          <button
                            type="button"
                            className="creg-icon-btn"
                            data-active={
                              feedbackOpenId === msg.id || feedbackSentIds[msg.id] ? "1" : undefined
                            }
                            aria-label={
                              feedbackSentIds[msg.id]
                                ? "Feedback sent"
                                : "Report an issue with this reply"
                            }
                            title={feedbackSentIds[msg.id] ? "Feedback sent" : "Report an issue"}
                            onClick={() => {
                              setFeedbackOpenId((cur) => (cur === msg.id ? null : msg.id));
                              setFeedbackCat("wrong_data");
                              setFeedbackNote("");
                            }}
                          >
                            <FlagIcon />
                          </button>
                          {msg.cost && (msg.cost.promptTokens > 0 || msg.cost.completionTokens > 0) && (
                            <span style={{ marginLeft: 6, opacity: 0.72 }}>
                              {(msg.cost.promptTokens + msg.cost.completionTokens).toLocaleString()} tok
                            </span>
                          )}
                          {msg.model && (
                            <span className="creg-model-name">
                              {state.models.find((m) => m.id === msg.model)?.name ?? msg.model}
                            </span>
                          )}
                        </div>

                        {feedbackOpenId === msg.id && (
                          <div
                            className="creg-feedback-box"
                            role="region"
                            aria-label="Report an issue with this reply"
                          >
                            <div className="creg-feedback-head">
                              <span>Report an issue</span>
                              <button
                                type="button"
                                className="creg-icon-btn"
                                aria-label="Close feedback form"
                                onClick={() => setFeedbackOpenId(null)}
                              >
                                <CloseIcon />
                              </button>
                            </div>
                            <div className="creg-feedback-cats" role="radiogroup" aria-label="Issue category">
                              {FEEDBACK_CATEGORIES.map((cat) => (
                                <button
                                  key={cat.id}
                                  type="button"
                                  role="radio"
                                  aria-checked={feedbackCat === cat.id}
                                  className="creg-feedback-chip"
                                  data-selected={feedbackCat === cat.id ? "1" : "0"}
                                  onClick={() => setFeedbackCat(cat.id)}
                                >
                                  {cat.label}
                                </button>
                              ))}
                            </div>
                            <textarea
                              className="creg-feedback-input"
                              rows={2}
                              placeholder="What went wrong? (optional)"
                              value={feedbackNote}
                              onChange={(e) => setFeedbackNote(e.target.value)}
                            />
                            <p className="creg-feedback-privacy">
                              Opt-in: logs the issue category and note to improve {brand}. No private keys or wallet secrets are ever sent.
                            </p>
                            <div className="creg-feedback-foot">
                              <button
                                type="button"
                                className="creg-btn"
                                onClick={() => setFeedbackOpenId(null)}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="creg-btn creg-btn--primary"
                                onClick={() => {
                                  const note = feedbackNote.trim()
                                    ? `[${feedbackCat}] ${feedbackNote.trim()}`
                                    : `[${feedbackCat}]`;
                                  store.reportFeedback(thread.id, false, note);
                                  setFeedbackSentIds((prev) => ({ ...prev, [msg.id]: true }));
                                  setFeedbackOpenId(null);
                                  setFeedbackNote("");
                                }}
                              >
                                Send report
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}

              {lastMessage?.role === "assistant" && !isRunning && (
                <p className="creg-disclaimer">{brand} is AI and can make mistakes.</p>
              )}
            </div>
          </div>

          <div className="creg-composer-dock">{composerEl}</div>
        </>
      )}
    </div>
  );
}

export function CregWorkspace<TAction, TExtra>({
  store,
  sidebarFooter,
  showSidebar = true,
  ...threadProps
}: CregThreadProps<TAction, TExtra> & {
  sidebarFooter?: ReactNode;
  showSidebar?: boolean;
}) {
  const state = useCregStore(store);
  const [mobileListOpen, setMobileListOpen] = useState(false);

  return (
    <div
      className={`creg-shell${showSidebar ? " has-sidebar" : ""}`}
      data-list={mobileListOpen ? "1" : "0"}
    >
      {showSidebar && (
        <aside className="creg-pane-list">
          <ThreadList
            brand={threadProps.brand}
            threads={state.threads}
            activeThreadId={state.activeThreadId}
            runningThreadIds={state.runningThreadIds}
            onNewChat={() => {
              store.createThread();
              setMobileListOpen(false);
            }}
            onSelectThread={(id) => {
              store.selectThread(id);
              setMobileListOpen(false);
            }}
            onRenameThread={(id, title) => void store.renameThread(id, title)}
            onDeleteThread={(id) => void store.deleteThread(id)}
            footer={sidebarFooter}
          />
        </aside>
      )}
      <CregThread store={store} {...threadProps} />
    </div>
  );
}
