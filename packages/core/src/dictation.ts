// Web Speech API dictation controller (extracted from Twetch web/src/aichat/dictation.ts).
export type DictationMode = "idle" | "dictate" | "talk";

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: { transcript?: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechCtor = new () => SpeechRecognitionLike;

export function isDictationSupported(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export class DictationController {
  private rec: SpeechRecognitionLike | null = null;
  private mode: DictationMode = "idle";
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private committed = "";

  start(
    mode: "dictate" | "talk",
    opts: {
      onTranscript: (text: string) => void;
      onAutoSend?: (text: string) => void;
      onStateChange: (mode: DictationMode) => void;
    },
  ): boolean {
    if (!isDictationSupported()) return false;
    this.stop(opts.onStateChange);
    const w = window as unknown as {
      SpeechRecognition?: SpeechCtor;
      webkitSpeechRecognition?: SpeechCtor;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return false;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
    this.committed = "";
    this.mode = mode;
    opts.onStateChange(mode);

    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const part = res[0]?.transcript ?? "";
        if (res.isFinal) this.committed += part;
        else interim += part;
      }
      const full = `${this.committed}${interim}`.trim();
      opts.onTranscript(full);
      if (this.mode === "talk" && full) {
        if (this.silenceTimer) clearTimeout(this.silenceTimer);
        this.silenceTimer = setTimeout(() => {
          const text = full;
          this.stop(opts.onStateChange);
          opts.onAutoSend?.(text);
        }, 1_400);
      }
    };

    rec.onerror = () => this.stop(opts.onStateChange);
    rec.onend = () => {
      if (this.mode !== "idle") this.stop(opts.onStateChange);
    };
    this.rec = rec;
    try {
      rec.start();
      return true;
    } catch {
      this.stop(opts.onStateChange);
      return false;
    }
  }

  stop(onStateChange?: (mode: DictationMode) => void): void {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.rec) {
      try {
        this.rec.stop();
      } catch {
        // ignore
      }
      this.rec = null;
    }
    this.mode = "idle";
    onStateChange?.("idle");
  }
}
