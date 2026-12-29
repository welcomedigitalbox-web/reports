"use client";

// KPI Board for the accounting team: one row per KPI, one column per week of
// the month, green for met and red for not met. Nothing is typed here; it
// reads the Weekly KPI forms people have already filed.

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "../auth-context";

type Form = { id: string; name: string; department: string; filled_by: string | null; allowed_emails: string[] | null; sort_order: number };
type Field = { section_id: string; key: string; label: string; help: string | null; sort_order: number };
type Section = { id: string; form_id: string };
type Sub = { id: string; form_id: string; report_date: string; status: string; created_by: string; answers: Record<string, unknown> };
type Kpi = { n: number; name: string; target: string };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const mondayOf = (day: string) => {
  const d = new Date(day + "T00:00:00Z");
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return iso(d);
};
const addDays = (day: string, n: number) => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const short = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

const TONE: Record<string, string> = {
  "Met": "bg-green-100 text-green-800",
  "Not met": "bg-red-100 text-red-800",
  "N/A": "bg-slate-100 text-slate-500",
  "Pending": "bg-amber-50 text-amber-700",
  "N/D": "bg-slate-100 text-slate-500",
};

export default function KpiBoard() {
  const { profile } = useAuth();
  const router = useRouter();
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [allForms, setForms] = useState<Form[]>([]);
  const [dept, setDept] = useState("");
  const [fields, setFields] = useState<Field[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [subs, setSubs] = useState<Sub[]>([]);
  const [loading, setLoading] = useState(true);
  const forms = useMemo(
    () => allForms.filter((f) => !dept || f.department === dept)
      .sort((a, b) => String(a.department).localeCompare(String(b.department)) || a.sort_order - b.sort_order),
    [allForms, dept]);
  const depts = useMemo(() => [...new Set(allForms.map((f) => f.department).filter(Boolean))].sort(), [allForms]);

  const first = month + "-01";
  const lastDay = useMemo(() => {
    const d = new Date(first + "T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + 1);
    d.setUTCDate(0);
    return iso(d);
  }, [first]);
  const weeks = useMemo(() => {
    const out: string[] = [];
    for (let w = mondayOf(first); w <= lastDay; w = addDays(w, 7)) out.push(w);
    return out;
  }, [first, lastDay]);

  useEffect(() => {
    if (!profile) return;
    supabase.from("report_forms").select("id,name,department,filled_by,allowed_emails,sort_order")
      .like("id", "kpi_wk_%").order("sort_order").then(async ({ data: f }) => {
        const fs = (f as Form[]) || [];
        setForms(fs);
        if (!fs.length) return;
        const { data: s } = await supabase.from("report_sections").select("id,form_id").in("form_id", fs.map((x) => x.id));
        const secs = (s as Section[]) || [];
        setSections(secs);
        const { data: fl } = await supabase.from("report_fields").select("section_id,key,label,help,sort_order")
          .in("section_id", secs.map((x) => x.id));
        setFields((fl as Field[]) || []);
      });
  }, [profile?.id]);

  useEffect(() => {
    if (!profile || !allForms.length) { setLoading(false); return; }
    setLoading(true);
    supabase.from("report_submissions").select("id,form_id,report_date,status,created_by,answers")
      .in("form_id", allForms.map((x) => x.id))
      .not("status", "in", "(draft,archived)")
      .gte("report_date", mondayOf(first)).lte("report_date", lastDay)
      .then(({ data }) => { setSubs((data as Sub[]) || []); setLoading(false); });
  }, [profile?.id, allForms, first, lastDay]);

  // KPI list per form, read from the form's own fields.
  const kpisOf = useMemo(() => {
    const secOf = new Map(sections.map((s) => [s.id, s.form_id]));
    const out = new Map<string, Kpi[]>();
    for (const fd of fields) {
      const m = /^k(\d+)_result$/.exec(fd.key);
      if (!m) continue;
      const fid = secOf.get(fd.section_id);
      if (!fid) continue;
      const list = out.get(fid) || [];
      list.push({
        n: Number(m[1]),
        name: fd.label.replace(/ - Result$/, ""),
        target: (/Target:\s*([^.]*)\./.exec(fd.help || "") || [])[1] || "",
      });
      out.set(fid, list);
    }
    for (const l of out.values()) l.sort((a, b) => a.n - b.n);
    return out;
  }, [fields, sections]);

  const cell = (fid: string, week: string, n: number) => {
    const s = subs.find((x) => x.form_id === fid && mondayOf(x.report_date) === week);
    if (!s) return null;
    const a = s.answers || {};
    return { status: String(a["k" + n + "_status"] ?? ""), result: String(a["k" + n + "_result"] ?? ""), sub: s, ok: s.status === "approved" || s.status === "acknowledged" };
  };

  // Team figures: only Met and Not met count towards the percentage.
  const stats = useMemo(() => {
    const perWeek = weeks.map(() => ({ met: 0, not: 0 }));
    const perForm = new Map<string, { met: number; not: number }>();
    for (const f of forms) {
      perForm.set(f.id, { met: 0, not: 0 });
      for (const k of kpisOf.get(f.id) || []) {
        weeks.forEach((w, i) => {
          const c = cell(f.id, w, k.n);
          if (!c || !c.ok) return;
          if (c.status === "Met") { perWeek[i].met++; perForm.get(f.id)!.met++; }
          if (c.status === "Not met") { perWeek[i].not++; perForm.get(f.id)!.not++; }
        });
      }
    }
    return { perWeek, perForm };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subs, forms, kpisOf, weeks]);

  const thisWeek = mondayOf(iso(new Date()));
  const notFiledNow = weeks.includes(thisWeek)
    ? forms.filter((f) => !subs.some((s) => s.form_id === f.id && mondayOf(s.report_date) === thisWeek))
    : [];
  const pct = (m: number, n: number) => (m + n ? Math.round((m / (m + n)) * 100) : null);

  const reds = useMemo(() => {
    const out: { who: string; week: string; text: string }[] = [];
    for (const s of subs) {
      if (s.status !== "approved" && s.status !== "acknowledged") continue;
      const t = String((s.answers || {})["red_notes"] ?? "").trim();
      if (!t) continue;
      out.push({ who: forms.find((f) => f.id === s.form_id)?.filled_by || s.created_by, week: mondayOf(s.report_date), text: t });
    }
    return out.sort((a, b) => b.week.localeCompare(a.week));
  }, [subs, forms]);

  if (!profile) return null;

  return (
    <div className="max-w-6xl mx-auto pt-6 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-xl font-semibold">KPI Board</h1>
          <p className="text-sm text-slate-500">Week by week, by department. Filled from the Weekly KPI forms. A week counts once the head approves it.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={dept} onChange={(e) => setDept(e.target.value)}
            className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm capitalize">
            <option value="">All departments</option>
            {depts.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm" />
        </div>
      </div>

      {loading ? <div className="text-sm text-slate-400 py-10 text-center">…</div> : forms.length === 0 ? (
        <div className="text-sm text-slate-400 py-10 text-center border border-slate-200 rounded-xl">No KPI forms visible to you.</div>
      ) : (<>
        <div className="grid md:grid-cols-2 gap-4 mb-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-sm font-semibold text-slate-700 mb-4">Team: share of KPIs met, by week</h2>
            <div className="flex items-end gap-3 h-36">
              {weeks.map((w, i) => {
                const p = pct(stats.perWeek[i].met, stats.perWeek[i].not);
                return (
                  <div key={w} className="flex-1 flex flex-col items-center justify-end h-full">
                    <div className="text-xs text-slate-600 mb-1">{p == null ? "-" : p + "%"}</div>
                    <div className={"w-full rounded-t " + (p == null ? "bg-slate-100" : p >= 80 ? "bg-green-500" : p >= 50 ? "bg-amber-400" : "bg-red-500")}
                      style={{ height: p == null ? "4px" : Math.max(4, p) + "%" }} />
                    <div className="text-[11px] text-slate-400 mt-1">W{i + 1} · {short(w)}</div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-sm font-semibold text-slate-700 mb-4">By person: share met this month</h2>
            <div className="space-y-2">
              {forms.map((f) => {
                const s = stats.perForm.get(f.id)!;
                const p = pct(s.met, s.not);
                return (
                  <div key={f.id} className="flex items-center gap-3 text-xs">
                    <div className="w-36 shrink-0 text-slate-600 truncate">{f.filled_by || f.name}</div>
                    <div className="flex-1 h-3 bg-slate-100 rounded">
                      <div className={"h-3 rounded " + (p == null ? "" : p >= 80 ? "bg-green-500" : p >= 50 ? "bg-amber-400" : "bg-red-500")}
                        style={{ width: (p ?? 0) + "%" }} />
                    </div>
                    <div className="w-20 text-right text-slate-500">{p == null ? "no data" : `${p}% · ${s.not} red`}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {subs.some((s) => s.status === "submitted") && (
          <div className="px-3 py-2 rounded-lg bg-orange-50 text-orange-700 text-xs mb-3">
            Waiting for approval (not counted yet): {subs.filter((s) => s.status === "submitted").length} report(s) • {[...new Set(subs.filter((s) => s.status === "submitted").map((s) => forms.find((f) => f.id === s.form_id)?.filled_by || s.created_by))].join(" · ")}
          </div>
        )}
        {notFiledNow.length > 0 && (
          <div className="px-3 py-2 rounded-lg bg-amber-50 text-amber-700 text-xs mb-5">
            Not filed this week: {notFiledNow.map((f) => f.filled_by || f.name).join(" · ")}
          </div>
        )}

        <div className="space-y-5">
          {forms.map((f) => (
            <div key={f.id} className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 bg-slate-50 rounded-t-xl text-sm font-medium">
                {f.filled_by || f.name}
                <span className="text-xs text-slate-400 font-normal ml-2">{f.allowed_emails?.[0]?.split("@")[0]}</span>
                <span className="text-[11px] uppercase tracking-wide text-orange-600 font-medium ml-2">{f.department}</span>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400">
                    <th className="text-left font-medium px-4 py-2">KPI</th>
                    <th className="text-left font-medium px-2 py-2">Target</th>
                    {weeks.map((w, i) => <th key={w} className="text-center font-medium px-2 py-2">W{i + 1}<div className="font-normal">{short(w)}</div></th>)}
                  </tr>
                </thead>
                <tbody>
                  {(kpisOf.get(f.id) || []).map((k) => (
                    <tr key={k.n} className="border-t border-slate-100">
                      <td className="px-4 py-2 text-slate-700">{k.name}</td>
                      <td className="px-2 py-2 text-slate-500">{k.target}</td>
                      {weeks.map((w) => {
                        const c = cell(f.id, w, k.n);
                        return (
                          <td key={w} className="px-2 py-1.5 text-center">
                            {c ? (
                              <button onClick={() => router.push(`/report/${c.sub.id}`)} title="Open the filed form"
                                className={"w-full rounded px-2 py-1 " + (c.ok ? (TONE[c.status] || "bg-slate-50 text-slate-400") : c.sub.status === "submitted" ? "border border-dashed border-amber-300 text-amber-600" : "border border-dashed border-red-300 text-red-500")}>
                                {c.ok ? (<>
                                  <div className="font-medium">{c.status || "-"}</div>
                                  {c.result && <div className="text-[11px] opacity-80">{c.result}</div>}
                                </>) : <div className="font-medium">{c.sub.status === "submitted" ? "Waiting" : c.sub.status.replace("_", " ")}</div>}
                              </button>
                            ) : <span className="text-slate-300">–</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>

        {reds.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 mt-5">
            <h2 className="text-sm font-semibold text-slate-700 mb-3">Red items: Data, Reason, Action, Ask</h2>
            <ul className="space-y-3 text-sm">
              {reds.map((r, i) => (
                <li key={i}>
                  <div className="text-xs text-slate-400">{r.who} · week of {short(r.week)}</div>
                  <div className="whitespace-pre-wrap">{r.text}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </>)}
    </div>
  );
}
