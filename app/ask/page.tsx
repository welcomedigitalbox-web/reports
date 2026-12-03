"use client";
import { useState, useRef, useEffect } from "react";
import Answer from "./answer";
import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { useAuth, isDirector } from "../auth-context";

type Table = { query: string; rows: Record<string, unknown>[] };
type Msg = {
  role: "user" | "assistant";
  content: string;
  queries?: string[];
  // Only for the answers given in this sitting: the figures behind them, so
  // they can be taken away as a spreadsheet.
  tables?: Table[];
};
type Chat = { id: string; title: string | null; updated_at: string };
const SAMPLES = [
  "ဒီနေ့ ဘယ်ဌာနမှာ ပြဿနာအများဆုံးလဲ",
  "ဒီအပတ် ဆိုင်တစ်ဆိုင်ချင်း achievement % နှိုင်းယှဉ်ပြ",
  "ဒီလ stockout အများဆုံး product တွေနဲ့ lost sale",
  "Report မတင်တာ ခဏခဏဖြစ်တဲ့သူ ဘယ်သူလဲ",
];

export default function AskPage() {
  const { profile, loading } = useAuth();
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [showSide, setShowSide] = useState(false);
  // Deep costs about ten times a Fast answer, so the choice and the running
  // total are both on screen rather than buried in a bill at month end.
  const [deep, setDeep] = useState(false);
  const [askCost, setAskCost] = useState<number | null>(null);
  const [monthSpent, setMonthSpent] = useState<number | null>(null);
  useEffect(() => {
    const first = new Date();
    first.setDate(1);
    supabase.from("ai_usage").select("cost_usd")
      .gte("created_at", first.toISOString().slice(0, 10))
      .then(({ data }) => {
        if (data) setMonthSpent(data.reduce((t, r) => t + Number(r.cost_usd || 0), 0));
      });
  }, []);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, busy]);
  useEffect(() => { if (profile) { loadChats(); } }, [profile?.id]); // eslint-disable-line

  async function loadChats() {
    const { data } = await supabase.from("ai_chats").select("id,title,updated_at")
      .order("updated_at", { ascending: false }).limit(50);
    setChats((data as Chat[]) || []);
  }

  async function openChat(id: string) {
    setChatId(id); setShowSide(false);
    const { data } = await supabase.from("ai_messages").select("role,content,queries")
      .eq("chat_id", id).order("id");
    setMsgs(((data as Msg[]) || []).map((m) => ({ ...m, queries: m.queries || undefined })));
  }

  function newChat() { setChatId(null); setMsgs([]); setShowSide(false); }

  async function removeChat(id: string) {
    if (!confirm("ဒီ chat ကို ဖျက်မလား")) return;
    await supabase.from("ai_chats").delete().eq("id", id);
    if (id === chatId) newChat();
    loadChats();
  }

  async function ask(q: string) {
    if (!q.trim() || busy) return;
    const next: Msg[] = [...msgs, { role: "user", content: q }];
    setMsgs(next); setInput(""); setBusy(true);

    let id = chatId;
    if (!id) {
      const { data } = await supabase.from("ai_chats").insert({ title: q.slice(0, 60) }).select("id").single();
      id = (data as { id: string } | null)?.id || null;
      setChatId(id);
    }
    if (id) await supabase.from("ai_messages").insert({ chat_id: id, role: "user", content: q });

    // The answer arrives a few words at a time, so it starts appearing while
    // the rest is still being written rather than after everything is done.
    let reply: Msg = { role: "assistant", content: "", queries: [] };
    setMsgs([...next, reply]);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ model: deep ? "deep" : "fast", messages: next.slice(-10).map(({ role, content }) => ({ role, content })) }),
      });

      if (!r.body) throw new Error("no response");
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let text = "";
      const qs: string[] = [];
      const tables: Table[] = [];

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev: {
            type: string; text?: string; query?: string; error?: string;
            queries?: string[]; rows?: Record<string, unknown>[];
            cost?: number; model?: string;
          };
          try { ev = JSON.parse(line); } catch { continue; }

          if (ev.type === "delta") {
            text += ev.text || "";
          } else if (ev.type === "step") {
            // Something is happening even before the first word arrives.
            if (!text) text = ev.text || "…";
          } else if (ev.type === "query") {
            if (ev.query) qs.push(ev.query);
          } else if (ev.type === "rows") {
            if (ev.rows?.length) tables.push({ query: ev.query || "", rows: ev.rows });
          } else if (ev.type === "error") {
            text += `\n\nError: ${ev.error}`;
          } else if (ev.type === "done") {
            if (ev.queries) qs.splice(0, qs.length, ...ev.queries);
            if (typeof ev.cost === "number") {
              const c = ev.cost;
              setAskCost(c);
              setMonthSpent((t) => (t ?? 0) + c);
            }
          }
          reply = {
            role: "assistant", content: text,
            queries: qs.length ? [...qs] : undefined,
            tables: tables.length ? [...tables] : undefined,
          };
          setMsgs([...next, reply]);
        }
      }
    } catch (e) {
      reply = { role: "assistant", content: `Error: ${String(e)}` };
    }

    setMsgs([...next, reply]);
    if (id) {
      await supabase.from("ai_messages").insert({ chat_id: id, role: "assistant", content: reply.content, queries: reply.queries || null });
      await supabase.from("ai_chats").update({ updated_at: new Date().toISOString() }).eq("id", id);
    }
    setBusy(false);
    loadChats();
  }

  // Taking the answer away: the words to paste into a message, the figures to
  // open in Excel, the whole thing on paper. Printing is the browser's job, so
  // the PDF button simply asks for it.
  function copyAnswer(m: Msg) {
    navigator.clipboard?.writeText(m.content);
  }

  function toExcel(m: Msg) {
    if (!m.tables?.length) return;
    const wb = XLSX.utils.book_new();
    m.tables.forEach((t, i) => {
      const ws = XLSX.utils.json_to_sheet(t.rows);
      XLSX.utils.book_append_sheet(wb, ws, `Data ${i + 1}`);
    });
    // The question itself, so a file found later still says what it answered.
    const note = XLSX.utils.aoa_to_sheet([
      ["Question"], [msgs[msgs.indexOf(m) - 1]?.content || ""],
      [], ["Answer"], ...m.content.split("\n").map((l) => [l]),
    ]);
    XLSX.utils.book_append_sheet(wb, note, "Answer");
    XLSX.writeFile(wb, `ask-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  // A document, not a screenshot of the app. The rendered answer is lifted out
  // of the page and dropped into a clean A4 sheet of its own with a letterhead,
  // so what comes out of the printer is something that can be handed over.
  function printAnswer(i: number) {
    const node = document.getElementById(`ans-${i}`);
    if (!node) return;
    const question = msgs[i - 1]?.content || "";
    const today = new Date().toLocaleDateString("en-GB", {
      timeZone: "Asia/Yangon", day: "2-digit", month: "long", year: "numeric",
    });

    const html = `<!doctype html><html><head><meta charset="utf-8">
<title>${question.replace(/[<>]/g, "").slice(0, 80) || "Edu Baby House"}</title>
<style>
  @page { size: A4; margin: 18mm 16mm 16mm; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: "Pyidaungsu","Myanmar Text","Noto Sans Myanmar",
         -apple-system,"Segoe UI",Arial,sans-serif; font-size: 11.5pt; line-height: 1.7;
         color:#111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  header { border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 18px; }
  header .co { font-size: 14pt; font-weight: 700; letter-spacing: .3px; }
  header .meta { font-size: 9pt; color:#555; margin-top: 2px; }
  .q { background:#f4f6f8; border-left:3px solid #94a3b8; padding:8px 12px;
       font-size:10.5pt; color:#334155; margin-bottom:18px; }
  h1 { font-size: 15pt; margin: 0 0 10px; }
  h2 { font-size: 12.5pt; margin: 20px 0 8px; padding-bottom:3px; border-bottom:1px solid #e2e8f0; page-break-after: avoid; }
  h3 { font-size: 11.5pt; margin: 16px 0 6px; page-break-after: avoid; }
  p, li { margin: 0 0 7px; }
  ul, ol { margin: 0 0 10px; padding-left: 20px; }
  table { width:100%; border-collapse: collapse; margin: 10px 0 16px; font-size: 10pt;
          page-break-inside: avoid; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background:#eef2f6; font-weight: 600; }
  tr:nth-child(even) td { background:#fafbfc; }
  code { font-family: ui-monospace, Consolas, monospace; font-size: 9.5pt; background:#f4f6f8; padding:1px 4px; }
  pre, details, summary, button { display:none !important; }
  blockquote { margin:0 0 10px; padding-left:12px; border-left:3px solid #cbd5e1; color:#475569; }
  footer { margin-top: 24px; border-top:1px solid #cbd5e1; padding-top:6px;
           font-size: 8.5pt; color:#64748b; display:flex; justify-content:space-between; }
  a { color:#111; text-decoration: none; }
</style></head><body>
<header>
  <div class="co">Edu Baby House</div>
  <div class="meta">Report Analysis · ${today}</div>
</header>
${question ? `<div class="q"><b>မေးခွန်း:</b> ${question.replace(/[<>]/g, "")}</div>` : ""}
${node.innerHTML}
<footer><span>Edu Baby House — report.edubabyhouse.store</span><span>${today}</span></footer>
</body></html>`;

    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) { document.body.removeChild(frame); return; }
    doc.open(); doc.write(html); doc.close();
    // Give the fonts a moment, then hand it to the printer and clean up after.
    setTimeout(() => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      setTimeout(() => document.body.removeChild(frame), 1000);
    }, 350);
  }

  if (loading) return null;
  if (!profile || !isDirector(profile.role)) return <div className="pt-16 text-center text-sm text-slate-400">Owner only</div>;

  const sidebar = (
    <div className="flex flex-col h-full">
      <button onClick={newChat}
        className="mb-3 w-full text-left text-sm px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50">＋ New chat</button>
      <div className="text-xs text-slate-400 px-1 mb-1">History</div>
      <div className="flex-1 overflow-y-auto space-y-0.5">
        {chats.map((c) => (
          <div key={c.id}
            className={`group flex items-center rounded-lg ${c.id === chatId ? "bg-slate-200" : "hover:bg-slate-100"}`}>
            <button onClick={() => openChat(c.id)} className="flex-1 text-left text-sm px-3 py-2 truncate">
              {c.title || "Untitled"}
            </button>
            <button onClick={() => removeChat(c.id)}
              className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600 px-2 text-xs">✕</button>
          </div>
        ))}
        {chats.length === 0 && <div className="text-xs text-slate-400 px-3 py-2">မေးထားတာ မရှိသေးပါ</div>}
      </div>
    </div>
  );

  return (
    <div className="flex gap-6 pt-4" style={{ height: "calc(100vh - 140px)" }}>
      <aside className="hidden md:block w-64 shrink-0 border-r border-slate-200 pr-4">{sidebar}</aside>

      {showSide && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setShowSide(false)}>
          <div className="absolute inset-0 bg-black/20" />
          <aside className="absolute left-0 top-0 bottom-0 w-72 bg-slate-50 p-4" onClick={(e) => e.stopPropagation()}>{sidebar}</aside>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0 max-w-3xl mx-auto w-full">
        <div className="flex items-center gap-2 mb-3">
          <button onClick={() => setShowSide(true)} className="md:hidden text-sm border rounded-lg px-2 py-1">☰</button>
          <h1 className="text-xl font-semibold">Ask</h1>
        </div>

        <div className="flex-1 overflow-y-auto space-y-4 pr-1">
          {msgs.length === 0 && (
            <>
              <p className="text-sm text-slate-500">Report data အကုန်နဲ့ ပတ်သက်ပြီး မေးလို့ရပါတယ်</p>
              <div className="grid sm:grid-cols-2 gap-2">
                {SAMPLES.map((s) => (
                  <button key={s} onClick={() => ask(s)}
                    className="text-left text-sm border border-slate-200 rounded-xl px-4 py-3 bg-white hover:bg-slate-50">{s}</button>
                ))}
              </div>
            </>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={m.role === "user" ? "flex justify-end" : ""}>
              <div className={m.role === "user"
                ? "bg-blue-600 text-white rounded-2xl px-4 py-2 max-w-[85%] text-sm"
                : "bg-white border border-slate-200 rounded-2xl px-5 py-4"}>
                {m.role === "user" ? m.content : <div id={`ans-${i}`}><Answer text={m.content} /></div>}
                {m.role === "assistant" && m.content && (
                  <div className="flex flex-wrap gap-3 mt-4 pt-3 border-t border-slate-100 text-xs print:hidden">
                    <button onClick={() => copyAnswer(m)} className="text-slate-500 hover:text-slate-700">
                      Copy
                    </button>
                    {m.tables && m.tables.length > 0 && (
                      <button onClick={() => toExcel(m)} className="text-slate-500 hover:text-slate-700">
                        Excel
                      </button>
                    )}
                    <button onClick={() => printAnswer(i)} className="text-slate-500 hover:text-slate-700">
                      PDF / Print
                    </button>
                  </div>
                )}
                {m.queries && m.queries.length > 0 && (
                  <details className="mt-2 text-xs text-slate-400 print:hidden">
                    <summary className="cursor-pointer">Data query {m.queries.length} ခု ကြည့်ရန်</summary>
                    {m.queries.map((q, k) => <pre key={k} className="mt-1 p-2 bg-slate-50 rounded overflow-x-auto">{q}</pre>)}
                  </details>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <span className="inline-block w-2 h-2 rounded-full bg-slate-300 animate-pulse" />
              Data ခွဲခြမ်းနေပါတယ်…
            </div>
          )}
          <div ref={end} />
        </div>

        <div className="pt-3 pb-2 flex gap-2">
          <input value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") ask(input); }}
            placeholder="မေးခွန်း ရိုက်ပါ…"
            className="flex-1 border border-slate-200 rounded-xl px-4 py-2.5 text-sm bg-white" />
          <span className="self-center text-[11px] text-slate-500 whitespace-nowrap">
            {askCost != null ? `~$${askCost.toFixed(3)}` : ""}
            {monthSpent != null ? ` · ဒီလ $${monthSpent.toFixed(2)}` : ""}
          </span>
          <button type="button" onClick={() => setDeep(!deep)} title="Deep က ပိုမှန်ပေမဲ့ ၁၀ ဆ ဈေးကြီးတယ်"
            className={"rounded-xl px-3 text-xs border " + (deep
              ? "bg-amber-600 text-white border-amber-600"
              : "border-slate-200 text-slate-600 bg-white")}>
            {deep ? "Deep" : "Fast"}
          </button>
          <button onClick={() => ask(input)} disabled={busy}
            className="bg-blue-600 text-white rounded-xl px-5 text-sm disabled:opacity-50">Ask</button>
        </div>
      </div>
    </div>
  );
}
