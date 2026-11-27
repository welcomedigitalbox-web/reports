"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import {
  supabase, STATUS_TONE, yangon,
  type ReportForm, type Submission, type SubmissionStatus,
} from "@/lib/supabase";
import { useAuth, isManagerTier, isDirector } from "../auth-context";

const TABS: { key: SubmissionStatus | "all"; label: string }[] = [
  { key: "submitted", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Sent back" },
  { key: "all", label: "All" },
];

export default function ReviewPage() {
  const router = useRouter();
  const { profile, loading: authLoading } = useAuth();

  const [rows, setRows] = useState<Submission[]>([]);
  const [forms, setForms] = useState<ReportForm[]>([]);
  const keep = (k: string, d = "") =>
    typeof window === "undefined" ? d : localStorage.getItem(k) || d;
  const [tab, setTab] = useState<SubmissionStatus | "all">(
    () => (keep("review_tab", "submitted") as SubmissionStatus | "all"));
  const [from, setFrom] = useState(() => keep("review_from"));
  const [to, setTo] = useState(() => keep("review_to"));
  const [who, setWho] = useState(() => (typeof window === "undefined" ? "" : localStorage.getItem("review_who") || ""));
  const [dept, setDept] = useState(() => (typeof window === "undefined" ? "" : localStorage.getItem("review_dept") || ""));
  // A reviewer looks at the same slice most days, so the page keeps what
  // they last chose instead of resetting to everything.
  useEffect(() => { try { localStorage.setItem("review_who", who); localStorage.setItem("review_dept", dept); localStorage.setItem("review_tab", tab); localStorage.setItem("review_from", from); localStorage.setItem("review_to", to); } catch {} }, [who, dept, tab, from, to]);
  const [loading, setLoading] = useState(true);

  // The archive is IT's to undo, so it is fetched, shown and restored only
  // for that one account.
  const isItAdmin = profile?.email === "itadmin@edu.com";
  const [archived, setArchived] = useState<Submission[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [restoring, setRestoring] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (profile) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  async function load() {
    setLoading(true);
    // RLS already limits this to the department and stores this account
    // answers for, so the query asks for everything it can see.
    const [{ data: s }, { data: f }] = await Promise.all([
      supabase.from("report_submissions").select("*")
        .not("status", "in", "(draft,archived)")
        .order("report_date", { ascending: false }).limit(3000),
      supabase.from("report_forms").select("*"),
    ]);
    setRows((s as Submission[]) || []);
    setForms((f as ReportForm[]) || []);
    if (profile?.email === "itadmin@edu.com") {
      const { data: a } = await supabase.rpc("report_archived");
      setArchived((a as Submission[]) || []);
    }
    setLoading(false);
  }

  const [hasReports, setHasReports] = useState(false);
  useEffect(() => {
    if (!profile?.id) return;
    supabase.rpc("my_direct_report_count")
      .then(({ data }) => setHasReports(Number(data || 0) > 0));
  }, [profile?.id]);
  const [mgrEmails, setMgrEmails] = useState<Set<string>>(new Set());
  // email -> the manager they answer to, for grouping the filter.
  const [staffOf, setStaffOf] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    supabase.rpc("staff_directory").then(({ data }) => {
      const list = (data as { email: string; manager_email: string | null }[]) || [];
      const m = new Map<string, string>();
      for (const x of list) {
        if (!x.email) continue;
        m.set(String(x.email), String(x.manager_email || ""));
      }
      setStaffOf(m);
    });
  }, []);
  useEffect(() => {
    supabase.from("profiles").select("email, role").then(({ data }) => {
      setMgrEmails(new Set(
        ((data as { email: string; role: string }[]) || [])
          .filter((p) => isManagerTier(p.role))
          .map((p) => p.email)
      ));
    });
  }, []);

  const formDept = useMemo(
    () => new Map(forms.map((f) => [f.id, String(f.department || "")])),
    [forms]
  );

  const depts = useMemo(() => {
    const set = new Set(forms.map((f) => String(f.department || "")).filter(Boolean));
    return Array.from(set).sort();
  }, [forms]);

  const officeForms = useMemo(
    () => new Set(forms.filter((f) => String(f.department) === "office").map((f) => f.id)),
    [forms]
  );

  // A request is a decision too, so it sits with the waiting pile rather
  // than in a queue of its own that nobody opens.
  // Only the people this viewer answers for. A department-wide read is
  // for looking things up, not a queue of other teams' work.
  const ownRows = useMemo(
    () => (staffOf.size > 1 ? rows.filter((r) => staffOf.has(String(r.created_by))) : rows),
    [rows, staffOf]
  );

  const visible = useMemo(() => {
    const seen = isDirector(profile?.role)
      ? ownRows.filter((r) => r.status !== "submitted" || mgrEmails.has(String(r.created_by)) || officeForms.has(r.form_id))
      : ownRows;
    let out = seen;
    if (tab === "submitted") {
      out = out.filter((r) =>
        ["submitted", "cancel_requested", "edit_requested"].includes(r.status)
      );
    } else if (tab !== "all") {
      out = out.filter((r) => r.status === tab);
    }
    if (from) out = out.filter((r) => String(r.report_date) >= from);
    if (to) out = out.filter((r) => String(r.report_date) <= to);
    if (who) out = out.filter((r) => String(r.created_by) === who);
    if (dept) out = out.filter((r) => String(formDept.get(r.form_id) || "") === dept);
    return out;
  }, [rows, tab, profile?.role, mgrEmails, officeForms, from, to, who, dept, formDept]);

  function toggle(id: string) {
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function restore() {
    if (picked.size === 0) return;
    setRestoring(true);
    const { data, error } = await supabase.rpc("report_unarchive", {
      p_ids: Array.from(picked),
    });
    setRestoring(false);
    if (error) {
      setMsg("❌ " + error.message);
      return;
    }
    setMsg(`${data} report(s) back to draft`);
    setPicked(new Set());
    await load();
    setTimeout(() => setMsg(""), 4000);
  }

  // Everyone whose reports this viewer can see at all: the staff list plus
  // anyone who has filed something, in case a profile has since gone.
  const people = useMemo(() => {
    const set = new Set(rows.map((r) => String(r.created_by)).filter(Boolean));
    for (const e of staffOf.keys()) set.add(e);
    return Array.from(set).filter((e) => staffOf.has(e)).sort();
  }, [rows, staffOf]);

  // The same names, under the manager each one answers to.
  const peopleGroups = useMemo(() => {
    const g = new Map<string, string[]>();
    for (const e of people) {
      const head = staffOf.get(e) || "";
      const key = head || "\u2014";
      if (!g.has(key)) g.set(key, []);
      g.get(key)!.push(e);
    }
    return Array.from(g.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [people, staffOf]);

  // The number on a tab counts what that tab would actually show with the
  // filters as they are. A count that ignores them sends people clicking into
  // an empty list.
  const counts = useMemo(() => {
    let rows2 = isDirector(profile?.role)
      ? ownRows.filter((r) => r.status !== "submitted" || mgrEmails.has(String(r.created_by)) || officeForms.has(r.form_id))
      : ownRows;
    if (from) rows2 = rows2.filter((r) => String(r.report_date) >= from);
    if (to) rows2 = rows2.filter((r) => String(r.report_date) <= to);
    if (who) rows2 = rows2.filter((r) => String(r.created_by) === who);
    if (dept) rows2 = rows2.filter((r) => String(formDept.get(r.form_id) || "") === dept);
    const waiting = rows2.filter((r) =>
      ["submitted", "cancel_requested", "edit_requested"].includes(r.status)
    ).length;
    return {
      submitted: waiting,
      approved: rows2.filter((r) => r.status === "approved").length,
      rejected: rows2.filter((r) => r.status === "rejected").length,
      all: rows2.length,
    } as Record<string, number>;
  }, [rows, profile?.role, mgrEmails, officeForms, from, to, who, dept, formDept]);

  if (authLoading || loading) {
    return <div className="pt-16 text-center text-sm text-slate-400">…</div>;
  }
  if (!profile || !(isManagerTier(profile.role) || isDirector(profile.role) || hasReports)) return null;

  return (
    <div className="max-w-4xl mx-auto">
      <h1 className="text-xl font-semibold mb-1">Review</h1>
      <p className="text-sm text-slate-500 mb-6">
        What your department has filed
      </p>

      <div className="flex gap-1 mb-4 flex-wrap">
        {(isItAdmin
          ? [...TABS, { key: "archived" as SubmissionStatus, label: "Archived" }]
          : TABS
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
              tab === t.key ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"
            }`}
          >
            {t.label}
            {(t.key === "archived" ? archived.length : counts[t.key]) > 0 && (
              <span className="ml-1 text-xs">
                ({t.key === "archived" ? archived.length : counts[t.key]})
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <input type="date" value={from} max={to || undefined}
          onChange={(e) => setFrom(e.target.value)}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white" />
        <span className="text-xs text-slate-400">to</span>
        <input type="date" value={to} min={from || undefined}
          onChange={(e) => setTo(e.target.value)}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white" />
        <select value={dept} onChange={(e) => setDept(e.target.value)}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white capitalize">
          <option value="">department</option>
          {depts.map((d2) => (
            <option key={d2} value={d2}>{d2}</option>
          ))}
        </select>
        <select value={who} onChange={(e) => setWho(e.target.value)}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white">
          <option value="">All</option>
          {peopleGroups.map(([head, list]) => (
            <optgroup key={head} label={head === "\u2014" ? "no manager" : head}>
              {list.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {(from || to || who || dept) && (
          <button onClick={() => { setFrom(""); setTo(""); setWho(""); setDept(""); }}
            className="text-xs text-blue-600 px-2 py-1.5">clear</button>
        )}
        <span className="text-xs text-slate-400 ml-auto">{visible.length}</span>
      </div>

      {tab === "archived" && isItAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl">
          <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-100">
            <span className="text-sm text-slate-500">
              {picked.size > 0 ? `${picked.size} selected` : "Pick the reports to reopen"}
            </span>
            {msg && <span className="text-xs text-slate-500">{msg}</span>}
            <button
              onClick={restore}
              disabled={picked.size === 0 || restoring}
              className="ml-auto px-3 py-1.5 rounded-lg text-sm font-medium bg-blue-600 disabled:bg-slate-200 disabled:text-slate-400 text-white"
            >
              {restoring ? "…" : "Back to draft"}
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {archived.map((a) => {
              const form = forms.find((f) => f.id === a.form_id);
              return (
                <label key={a.id} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 cursor-pointer">
                  <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} />
                  <FileText size={16} className="text-slate-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm truncate">{form?.name || a.form_id}</div>
                    <div className="text-xs text-slate-400">
                      {a.report_date} · {a.created_by}
                      {a.store_id && ` · ${a.store_id}`}
                    </div>
                  </div>
                </label>
              );
            })}
            {archived.length === 0 && (
              <p className="text-sm text-slate-400 py-12 text-center">Nothing archived</p>
            )}
          </div>
        </div>
      )}

      {tab !== "archived" && (
      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
        {visible.map((s) => {
          const form = forms.find((f) => f.id === s.form_id);
          return (
            <button
              key={s.id}
              onClick={() => router.push(`/report/${s.id}`)}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
            >
              <div className="flex items-center gap-3 min-w-0">
                <FileText size={16} className="text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm truncate">{form?.name || s.form_id}</div>
                  <div className="text-xs text-slate-400">
                    {s.report_date} · {s.created_by}
                    {s.store_id && ` · ${s.store_id}`}
                  </div>
                  <div className="text-xs text-slate-300">
                    {s.submitted_at ? `filed ${yangon(s.submitted_at)}` : `started ${yangon(s.created_at)}`}
                    {s.updated_at && s.updated_at !== s.submitted_at &&
                      ` · edited ${yangon(s.updated_at)}`}
                  </div>
                </div>
              </div>
              <span className={`px-2 py-0.5 rounded text-xs font-medium shrink-0 ${STATUS_TONE[s.status]}`}>
                {s.status.replace("_", " ")}
              </span>
            </button>
          );
        })}
        {visible.length === 0 && (
          <p className="text-sm text-slate-400 py-12 text-center">Nothing here</p>
        )}
      </div>
      )}
    </div>
  );
}
