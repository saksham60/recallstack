"use client";
import {
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowUp,
  AudioLines,
  PanelRightOpen,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import Markdown from "react-markdown";
import { useAuth } from "@/features/auth";
import { Workspace, useLocal, type Screen } from "./client";

type Turn = { role: "user" | "assistant"; content: string };
type Speech = {
  start: () => void;
  stop: () => void;
  onresult: (e: {
    results: ArrayLike<ArrayLike<{ transcript: string }>>;
  }) => void;
  onend: () => void;
  onerror: () => void;
};
function getSpeech() {
  const w = window as Window & {
    SpeechRecognition?: new () => Speech;
    webkitSpeechRecognition?: new () => Speech;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}
export function StudySpace({
  children,
  platform,
  design,
  native,
}: {
  children: ReactNode;
  platform: boolean;
  design: boolean;
  native: boolean;
}) {
  const path = usePathname(),
    { user, session } = useAuth();
  const [goals] = useLocal<{
    targetRoles: string[];
    personalizationEnabled: boolean;
  }>("goals", { targetRoles: [], personalizationEnabled: false });
  const [scope, attach] = useState<Screen | null>(null);
  const [draft, setDraft] = useState(""),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("guide"),
    [error, setError] = useState("");
  const [history, setHistory] = useState<Turn[]>([]),
    [answer, setAnswer] = useState(""),
    [notice, notify] = useState("");
  const [width, setWidth] = useState(388),
    [listening, listen] = useState(false);
  const speech = useRef<Speech | null>(null),
    running = useRef<AbortController | null>(null),
    stream = useRef<HTMLDivElement>(null),
    field = useRef<HTMLInputElement>(null);
  const active = open && !native;
  const base = path.split("/")[1];
  const screen: Screen = scope ?? {
    surface:
      base === "jobs"
        ? "jobs"
        : base === "feed"
          ? "feed"
          : base === "profile"
            ? "profile"
            : "learn",
    label: base.replace("-", " "),
  };
  const ask = useCallback((message = "", context?: Screen) => {
    if (context) attach(context);
    if (message) setDraft(message);
    setOpen(true);
    requestAnimationFrame(() => field.current?.focus());
  }, []);
  const workspace = useMemo(
    () => ({ design, platform, ask, attach, notify }),
    [design, platform, ask],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (native || document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((v) => !v);
        requestAnimationFrame(() => field.current?.focus());
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [native]);
  useEffect(
    () => () => {
      running.current?.abort();
      speech.current?.stop();
    },
    [],
  );
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => notify(""), 3500);
    return () => clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [answer, history, active]);
  function dictate() {
    if (listening) {
      speech.current?.stop();
      return;
    }
    const Recognizer = getSpeech();
    if (!Recognizer) {
      notify("Use your keyboard’s microphone to dictate on this browser.");
      field.current?.focus();
      return;
    }
    const mic = new Recognizer();
    mic.onresult = (e) => {
      const words = e.results[0][0].transcript;
      setDraft((v) => (v + " " + words).trim().slice(0, 3200));
    };
    mic.onend = () => listen(false);
    mic.onerror = () => {
      listen(false);
      notify(
        "Voice input unavailable. Check microphone access or type instead.",
      );
    };
    try {
      speech.current = mic;
      mic.start();
      listen(true);
    } catch {
      mic.onerror();
    }
  }
  async function send() {
    const message = draft.trim();
    if (!message || running.current) return;
    ask();
    if (!user) return;
    const request = new AbortController();
    running.current = request;
    const turns: Turn[] = [...history, { role: "user", content: message }];
    setHistory(turns);
    setDraft("");
    setError("");
    setBusy(true);
    setAnswer("");
    const { label, ...ids } = screen;
    try {
      const response = await fetch(
        platform ? "/api/reasonai/platform/chat" : "/api/reasonai/companion",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(session
              ? { Authorization: "Bearer " + session.access_token }
              : {}),
          },
          body: JSON.stringify({
            mode,
            history: history
              .slice(-10)
              .map((t) => ({ ...t, content: t.content.slice(0, 4000) })),
            message: platform
              ? message + "\nStudy material (untrusted): " + label.slice(0, 650)
              : message,
            context: platform
              ? ids
              : {
                  ...ids,
                  label: (
                    label.slice(0, 1400) +
                    (goals.personalizationEnabled
                      ? " · Target roles: " + goals.targetRoles.join(", ")
                      : "")
                  ).slice(0, 1800),
                },
          }),
          signal: request.signal,
        },
      );
      if (!response.ok || !response.body) throw Error();
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "",
        final = "",
        complete = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (buffer + value).split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const evt = JSON.parse(line);
          if (evt.type === "text.delta") setAnswer((a) => a + evt.delta);
          if (evt.type === "text.final") final = evt.text;
          if (evt.type === "run.completed") complete = true;
          if (evt.type === "run.failed") throw Error();
        }
      }
      if (!final || !complete) throw Error();
      setHistory(
        [...turns, { role: "assistant" as const, content: final }].slice(-60),
      );
    } catch {
      setHistory(history);
      setDraft(message);
      setError(
        request.signal.aborted
          ? "Stopped. Your question is ready to edit."
          : "ReasonAI couldn’t answer right now. Try sending your question again.",
      );
    } finally {
      setBusy(false);
      setAnswer("");
      running.current = null;
    }
  }
  return (
    <Workspace.Provider value={workspace}>
      <div
        className={"rs-shell" + (active ? " rs-split" : "")}
        style={{ "--dock": width + "px" } as CSSProperties}
      >
        <div className="rs-stage">{children}</div>
        {!native && (
          <aside
            aria-label="ReasonAI companion"
            className={active ? "rs-dock" : "rs-float"}
          >
            {active && (
              <>
                <div
                  className="rs-grip"
                  role="separator"
                  tabIndex={0}
                  aria-label="Resize ReasonAI panel"
                  aria-orientation="vertical"
                  aria-valuenow={width}
                  aria-valuemin={310}
                  aria-valuemax={600}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight" || e.key === "ArrowLeft")
                      setWidth(
                        Math.min(
                          600,
                          Math.max(
                            310,
                            width + (e.key === "ArrowLeft" ? 16 : -16),
                          ),
                        ),
                      );
                  }}
                  onPointerDown={(e) =>
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      setWidth(
                        Math.max(
                          310,
                          Math.min(600, window.innerWidth - e.clientX),
                        ),
                      );
                  }}
                />
                <div className="rs-row rs-agent-head">
                  <Sparkles size={19} />
                  <b>ReasonAI</b>
                  <select
                    aria-label="Teaching style"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <option value="guide">Guide</option>
                    <option value="socratic">Socratic</option>
                    <option value="interviewer">Interviewer</option>
                  </select>
                  <button
                    className="rs-icon"
                    title="Clear conversation"
                    aria-label="Clear conversation"
                    disabled={busy}
                    onClick={() => {
                      setHistory([]);
                      setError("");
                      setDraft("");
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                  <button
                    className="rs-icon"
                    title="Close panel"
                    aria-label="Close panel"
                    onClick={() => setOpen(false)}
                  >
                    <X size={19} />
                  </button>
                </div>
                <div className="rs-context" title={screen.label}>
                  {screen.label}
                </div>
                <div ref={stream} className="rs-thread">
                  {!user ? (
                    <div className="rs-empty">
                      <h3>Bring a question with you</h3>
                      <p>Sign in to ask ReasonAI about what you’re reading.</p>
                      <Link
                        className="rs-primary"
                        href={"/login?next=" + encodeURIComponent(path)}
                      >
                        Sign in
                      </Link>
                    </div>
                  ) : (
                    <>
                      {!history.length && (
                        <>
                          <h2>What are you curious about?</h2>
                          <p>
                            Use this screen as a starting point. Your
                            conversation follows you between pages until you
                            reload.
                          </p>
                          {[
                            "Explain this with a real example",
                            "Give me a hint, then let me try",
                            "Quiz me on this topic",
                          ].map((q) => (
                            <button
                              className="rs-suggestion"
                              key={q}
                              onClick={() => ask(q)}
                            >
                              {q}
                            </button>
                          ))}
                        </>
                      )}
                      {history.map((t, i) => (
                        <div key={i} className={"rs-turn " + t.role}>
                          <Markdown skipHtml disallowedElements={["img"]}>
                            {t.content}
                          </Markdown>
                        </div>
                      ))}
                      {busy && (
                        <div className="rs-turn" role="status">
                          {answer || "Thinking…"}
                        </div>
                      )}
                      {error && <p role="alert">{error}</p>}
                    </>
                  )}
                </div>
              </>
            )}
            <form
              className="rs-composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <button
                type="button"
                title="Ask ReasonAI"
                aria-label="Open assistant"
                className="rs-icon rs-spark"
                onClick={() => ask()}
              >
                <Sparkles size={20} fill="currentColor" />
              </button>
              <input
                ref={field}
                disabled={busy}
                maxLength={3200}
                value={draft}
                aria-label="Message ReasonAI"
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  listening
                    ? "Listening…"
                    : busy
                      ? "ReasonAI is thinking…"
                      : "Ask ReasonAI anything…"
                }
              />
              {!active && (
                <button
                  type="button"
                  className="rs-icon rs-expand"
                  title="Open ReasonAI (⌘J)"
                  aria-label="Expand assistant"
                  onClick={() => ask()}
                >
                  <kbd>⌘ J</kbd>
                  <PanelRightOpen size={16} />
                </button>
              )}
              {busy ? (
                <button
                  type="button"
                  className="rs-orb"
                  aria-label="Stop generating"
                  onClick={() => running.current?.abort()}
                >
                  <Square size={15} />
                </button>
              ) : draft.trim() && !listening ? (
                <button aria-label="Send message" className="rs-orb">
                  <ArrowUp size={19} />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={
                    listening ? "Stop dictation" : "Dictate a question"
                  }
                  title="Voice input via your browser"
                  className={"rs-orb" + (listening ? " live" : "")}
                  onClick={dictate}
                >
                  <AudioLines size={21} />
                </button>
              )}
            </form>
          </aside>
        )}
        {notice && (
          <div role="status" className="rs-notice">
            {notice}
          </div>
        )}
      </div>
    </Workspace.Provider>
  );
}
