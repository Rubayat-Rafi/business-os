import { useEffect, useRef, useState } from "react";
import { ArrowRight, Paperclip, SendHorizontal, Sparkles, X } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { fileToBase64, inferMimeType, OpenAIUploadOption, UPLOAD_ACCEPT, type PdfIntakeResult } from "../components/PdfDropSave.tsx";

interface ChatItem {
  text: string;
  tab: string;
  recordId?: string;
  tone?: "alert" | "warn" | "ok";
}

interface ChatbotResponse {
  readOnly: boolean;
  refusedMutation: boolean;
  answer: string;
  items?: ChatItem[];
  suggestions?: string[];
}

interface ChatMessage {
  sender: "user" | "bot";
  text: string;
  items?: ChatItem[];
  error?: boolean;
}

const STARTERS = [
  "What needs my attention today?",
  "Any fuel overcharges this week?",
  "Which deliveries are still waiting for an invoice?",
  "What bills are due this week?",
  "What is low on stock?",
];

export function ChatbotDrawer({
  token,
  selectedLocationId,
  onNavigate,
  onDataUpdated,
}: {
  token: string;
  selectedLocationId?: string;
  onNavigate: (tab: string, recordId?: string) => void;
  onDataUpdated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [useOpenAI, setUseOpenAI] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ openAIConfigured: boolean; model: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setUseOpenAI(false);
      return;
    }
    apiRequest<{ openAIConfigured: boolean; model: string }>("/chatbot/status", { token })
      .then(setAiStatus)
      .catch(() => setAiStatus(null));
  }, [open, token]);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>(STARTERS);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [messages, loading]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // The box grows with the question, up to the height set in the style sheet.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [question]);

  async function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    setMessages((prev) => [...prev, { sender: "user", text: trimmed }]);
    setQuestion("");
    setLoading(true);
    try {
      const res = await apiRequest<ChatbotResponse>("/chatbot/query", {
        token,
        method: "POST",
        body: { question: trimmed.slice(0, 4000), ...(selectedLocationId ? { locationId: selectedLocationId } : {}) },
      });
      setMessages((prev) => [...prev, { sender: "bot", text: res.answer, items: (res.items ?? []).slice(0, 8) }]);
      if (res.suggestions && res.suggestions.length > 0) setSuggestions(res.suggestions);
    } catch (err) {
      setMessages((prev) => [...prev, { sender: "bot", text: errorText(err), error: true }]);
    } finally {
      setLoading(false);
    }
  }

  async function upload(file: File) {
    setMessages((prev) => [...prev, { sender: "user", text: `Sent a file: ${file.name}` }]);
    if (file.size > 15 * 1024 * 1024) {
      setMessages((prev) => [...prev, { sender: "bot", text: "That file is larger than 15 MB. Send a smaller copy or a photo.", error: true }]);
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<PdfIntakeResult>("/intake/pdf-extract-save", {
        token,
        method: "POST",
        body: {
          fileName: file.name.slice(0, 160),
          mimeType: inferMimeType(file),
          contentBase64: await fileToBase64(file),
          targetHint: "auto",
          useOpenAI,
          ...(selectedLocationId ? { locationId: selectedLocationId } : {}),
        },
      });
      setMessages((prev) => [
        ...prev,
        { sender: "bot", text: res.summaryMessage, items: [{ text: `Open "${file.name}" in Inbox`, tab: "review", recordId: res.savedTargetId }] },
      ]);
      onDataUpdated();
    } catch (err) {
      setMessages((prev) => [...prev, { sender: "bot", text: errorText(err), error: true }]);
    } finally {
      setUseOpenAI(false);
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="chat-fab" onClick={() => setOpen(true)}>
        <Sparkles />
        <span>Ask about your stores</span>
      </button>
    );
  }

  return (
    <aside className="chat-panel" role="dialog" aria-label="Assistant">
      <div className="chat-head">
        <div>
          <div className="chat-head-title" style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Sparkles size={15} style={{ color: "var(--primary)" }} />
            <span>Assistant</span>
          </div>
          <div className="chat-head-sub">
            {aiStatus?.openAIConfigured
              ? `Powered by ChatGPT (${aiStatus.model}) · Read-only on live records`
              : "Answers from your records · Add OPENAI_API_KEY on server for ChatGPT"}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" aria-label="Close" onClick={() => setOpen(false)}>
          <X />
        </button>
      </div>

      <div className="chat-body" ref={bodyRef}>
        {messages.length === 0 && (
          <div className="chat-msg bot">
            Ask in your own words, for example: "Did any vendor charge me more than the delivery-day price last week?" You can also send
            an invoice, bill or photo with the clip button. It goes to Inbox to check.
          </div>
        )}

        {messages.map((m, idx) => (
          <div key={idx} className={`chat-msg ${m.sender}${m.error ? " error" : ""}`}>
            {m.text}
            {m.items && m.items.length > 0 && (
              <div className="chat-links">
                {m.items.map((it, i) => (
                  <button
                    key={i}
                    type="button"
                    className="chat-link"
                    onClick={() => onNavigate(it.tab, it.recordId)}
                    style={it.tone === "alert" ? { borderColor: "var(--danger-ring)" } : undefined}
                  >
                    <ArrowRight />
                    <span>{it.text}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}

        {loading && <div className="chat-msg bot muted">Looking at your records...</div>}

        {!loading && (
          <div className="chat-suggestions">
            {suggestions.map((q) => (
              <button key={q} type="button" className="chat-chip" onClick={() => void ask(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
      </div>

      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={question}
          maxLength={4000}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void ask(question);
            }
          }}
          placeholder="Ask a question"
          aria-label="Question"
        />
        <OpenAIUploadOption token={token} checked={useOpenAI} onChange={setUseOpenAI} busy={loading} />
        <div className="chat-compose-actions">
          <button type="button" className="btn btn-sm btn-ghost" disabled={loading} onClick={() => fileRef.current?.click()}>
            <Paperclip />
            Send a file
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={UPLOAD_ACCEPT}
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          <span className="chat-note">Enter sends. Shift and Enter adds a line.</span>
          <button type="submit" className="btn btn-sm btn-primary" disabled={loading || !question.trim()} aria-label="Send">
            <SendHorizontal />
          </button>
        </div>
      </form>
    </aside>
  );
}
