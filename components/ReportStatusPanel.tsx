"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";

type Cadence = "daily" | "weekly" | "monthly";
type Fil = "on_time" | "late" | "not_submitted" | "not_due_yet";

type Row = {
  form_id: string; form_name: string; cadence: Cadence; department: string | null;
  period_date: string; due_at: string; person: string;
  submitted_at: string | null; approved_at: string | null; fil_status: Fil; sub_id: string | null; ack_at: string | null; ack_by: string | null;
};

type Settings = { daily_due_time: string; weekly_due_days: number; monthly_due_days: number };

const TABS: { key: Cadence; label: string }[] = [
  { key: "daily", label: "Daily" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
];

const STATUS: { key: Fil; label: string; tone: string }[] = [
  { key: "on_time", label: "On time", tone: "bg-green-100 text-green-700" },
  { key: "late", label: "Late", tone: "bg-amber-100 text-amber-700" },
  { key: "not_submitted", label: "Not submitted", tone: "bg-red-100 text-red-700" },
  { key: "not_due_yet", label: "Not due yet", tone: "bg-slate-100 text-slate-600" },
];

const ADMIN_EMAILS = ["itadmin@edu.com", "adm@edu.com"];

function periodFor(cadence: Cadence, date: string): string {
  const d = new Date(date + "T00:00:00Z");
  if (cadence === "weekly") {
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    d.setUTCDate(d.getUTCDate() - dow);
  } else if (cadence === "monthly") {
    d.setUTCDate(1);
  }
  return d.toISOString().slice(0, 10);
}

function fmt(ts: string | null): string {
  if (!ts) return "–";
  return new Date(ts).toLocaleString("en-GB", {
    timeZone: "Asia/Yangon", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function shiftDay(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function ReportStatusPanel({ date }: { date: string }) {
  const { profile } = useAuth();
  const router = useRouter();
  const [cadence, setCadence] = useState<Cadence>("daily");
  const [from, setFrom] = useState(date);
  const [to, setTo] = useState(date);
  const [depts, setDepts] = useState<string[]>([]);
  const [deptOpen, setDeptOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [filter, setFilter] = useState<Fil | null>(null);
  const [open, setOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [msg, setMsg] = useState("");

  const isAdmin = !!profile?.email && ADMIN_EMAILS.includes(profile.email);

  // The page's date picker still sets the whole range to one day.
  useEffect(() => { setFrom(date); setTo(date); }, [date]);

  useEffect(() => {
    if (!from || !to || from > to) return;
    let live = true;
    setLoading(true);
    (async () => {
      const all: Row[] = [];
      for (let a = 0; a < 20000; a += 1000) {
        const { data } = await supabase.from("report_status_dash").select("*")
          .eq("cadence", cadence)
          .gte("period_date", periodFor(cadence, from)).lte("period_date", to)
          .order("period_date", { ascending: false }).order("form_name")
          .range(a, a + 999);
        const part = (data as Row[]) || [];
        all.push(...part);
        if (part.length < 1000) break;
      }
      if (!live) return;
      setRows(all);
      setLoading(false);
    })();
    return () => { live = false; };
  }, [cadence, from, to]);

  useEffect(() => {
    supabase.from("report_due_settings").select("*").eq("id", true).maybeSingle()
      .then(({ data }) => { if (data) setSettings(data as Settings); });
  }, []);

  const deptOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.department || "other"))).sort(),
    [rows]
  );

  const inDept = useMemo(
    () => (depts.length ? rows.filter((r) => depts.includes(r.department || "other")) : rows),
    [rows, depts]
  );

  const counts = useMemo(() => {
    const c: Record<Fil, number> = { on_time: 0, late: 0, not_submitted: 0, not_due_yet: 0 };
    for (const r of inDept) c[r.fil_status]++;
    return c;
  }, [inDept]);

  const shown = useMemo(() => {
    const list = filter ? inDept.filter((r) => r.fil_status === filter) : inDept;
    const rank: Record<Fil, number> = { not_submitted: 0, late: 1, not_due_yet: 2, on_time: 3 };
    return [...list].sort((a, b) =>
      rank[a.fil_status] - rank[b.fil_status]
      || b.period_date.localeCompare(a.period_date)
      || a.form_name.localeCompare(b.form_name));
  }, [inDept, filter]);

  async function saveSettings() {
    if (!settings) return;
    const { error } = await supabase.from("report_due_settings").update({
      daily_due_time: settings.daily_due_time,
      weekly_due_days: settings.weekly_due_days,
      monthly_due_days: settings.monthly_due_days,
      updated_by: profile?.email,
      updated_at: new Date().toISOString(),
    }).eq("id", true);
    setMsg(error ? "❌ " + error.message : "Saved");
    setTimeout(() => setMsg(""), 3000);
  }

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Yangon" });
  const btn = (on: boolean) =>
    `px-2.5 py-1 rounded text-xs ${on ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`;

  return (
    <div className="bg-white border border-slate-200 rounded-xl mb-5">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-4 py-3 text-left">
        <span className="text-slate-400 w-3">{open ? "\u2212" : "+"}</span>
        <span className="text-sm font-semibold">Report status</span>
        <span className="ml-auto flex gap-1.5 flex-wrap justify-end">
          {STATUS.map((s) => (
            <span key={s.key} className={`px-2 py-0.5 rounded text-xs font-medium ${s.tone}`}>
              {counts[s.key]} {s.label}
            </span>
          ))}
        </span>
      </button>

      {open && (
        <div className="border-t border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            {TABS.map((t) => (
              <button key={t.key} onClick={() => { setCadence(t.key); setFilter(null); }}
                className={`px-3 py-1 rounded-lg text-sm ${cadence === t.key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}>
                {t.label}
              </button>
            ))}
            {isAdmin && (
              <button onClick={() => setShowSettings(!showSettings)} className="ml-auto text-xs text-blue-600 font-medium">
                Due-time settings
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 mb-3 flex-wrap text-xs">
            <input type="date" value={from} max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
              className="border border-slate-200 rounded px-2 py-1" />
            <span className="text-slate-400">to</span>
            <input type="date" value={to} min={from}
              onChange={(e) => e.target.value && setTo(e.target.value)}
              className="border border-slate-200 rounded px-2 py-1" />
            <button className={btn(from === today && to === today)} onClick={() => { setFrom(today); setTo(today); }}>Today</button>
            <button className={btn(from === shiftDay(today, -1) && to === shiftDay(today, -1))}
              onClick={() => { setFrom(shiftDay(today, -1)); setTo(shiftDay(today, -1)); }}>Yesterday</button>
            <button className={btn(from === shiftDay(today, -6) && to === today)}
              onClick={() => { setFrom(shiftDay(today, -6)); setTo(today); }}>Last 7 days</button>

            <div className="relative ml-auto">
              <button onClick={() => setDeptOpen(!deptOpen)}
                className="border border-slate-200 rounded px-2.5 py-1 bg-white">
                Department: {depts.length === 0 ? "All" : depts.length === 1 ? cap(depts[0]) : `${depts.length} selected`} ▾
              </button>
              {deptOpen && (
                <div className="absolute right-0 z-20 mt-1 w-52 bg-white border border-slate-200 rounded-lg shadow-lg p-2 max-h-72 overflow-y-auto">
                  <button onClick={() => setDepts([])} className="w-full text-left px-2 py-1 text-blue-600 font-medium">
                    All departments
                  </button>
                  {deptOptions.map((d) => (
                    <label key={d} className="flex items-center gap-2 px-2 py-1 hover:bg-slate-50 rounded cursor-pointer">
                      <input type="checkbox" checked={depts.includes(d)}
                        onChange={() => setDepts(depts.includes(d) ? depts.filter((x) => x !== d) : [...depts, d])} />
                      {cap(d)}
                    </label>
                  ))}
                  <button onClick={() => setDeptOpen(false)} className="w-full text-center mt-1 py-1 bg-slate-900 text-white rounded">
                    Done
                  </button>
                </div>
              )}
            </div>
          </div>

          {showSettings && settings && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 mb-3 flex flex-wrap items-end gap-3 text-sm">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-slate-500">Daily late after (Yangon)</span>
                <input type="time" className="border border-slate-200 rounded px-2 py-1"
                  value={String(settings.daily_due_time).slice(0, 5)}
                  onChange={(e) => setSettings({ ...settings, daily_due_time: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-slate-500">Weekly: days after week end</span>
                <input type="number" min={0} className="border border-slate-200 rounded px-2 py-1 w-24"
                  value={settings.weekly_due_days}
                  onChange={(e) => setSettings({ ...settings, weekly_due_days: Number(e.target.value) })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-slate-500">Monthly: days after month end</span>
                <input type="number" min={0} className="border border-slate-200 rounded px-2 py-1 w-24"
                  value={settings.monthly_due_days}
                  onChange={(e) => setSettings({ ...settings, monthly_due_days: Number(e.target.value) })} />
              </label>
              <button onClick={saveSettings} className="px-4 py-1.5 bg-slate-900 text-white rounded-lg text-sm">Save</button>
              {msg && <span className="text-xs">{msg}</span>}
            </div>
          )}

          <div className="flex gap-1.5 flex-wrap mb-3">
            <button onClick={() => setFilter(null)} className={btn(filter === null)}>
              All {inDept.length}
            </button>
            {STATUS.map((s) => (
              <button key={s.key} onClick={() => setFilter(filter === s.key ? null : s.key)}
                className={`px-2.5 py-1 rounded text-xs font-medium ${s.tone} ${filter === s.key ? "ring-2 ring-slate-900" : ""}`}>
                {s.label} {counts[s.key]}
              </button>
            ))}
          </div>

          {loading ? (
            <p className="text-sm text-slate-400 py-6 text-center">…</p>
          ) : shown.length === 0 ? (
            <p className="text-sm text-slate-400 py-6 text-center">Nothing for this period</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-400">
                    <th className="py-1.5 pr-3 font-normal">Report</th>
                    <th className="py-1.5 pr-3 font-normal">Dept</th>
                    <th className="py-1.5 pr-3 font-normal">Who</th>
                    <th className="py-1.5 pr-3 font-normal">Report date</th>
                    <th className="py-1.5 pr-3 font-normal">Submitted</th>
                    <th className="py-1.5 pr-3 font-normal">Approved</th>
                    <th className="py-1.5 pr-3 font-normal">Acknowledged</th>
                    <th className="py-1.5 font-normal">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map((r) => {
                    const st = STATUS.find((s) => s.key === r.fil_status)!;
                    return (
                      <tr key={r.form_id + r.person + r.period_date}
                        onClick={() => (r.sub_id ? router.push(`/report/${r.sub_id}`) : undefined)}
                        className={r.sub_id ? "cursor-pointer hover:bg-slate-50" : ""}>
                        <td className="py-1.5 pr-3">
                          {r.sub_id ? (
                            <Link href={`/report/${r.sub_id}`} onClick={(e) => e.stopPropagation()}
                              className="text-blue-600 hover:underline">{r.form_name}</Link>
                          ) : r.form_name}
                        </td>
                        <td className="py-1.5 pr-3 text-xs text-slate-500">{cap(r.department || "other")}</td>
                        <td className="py-1.5 pr-3 text-slate-500 text-xs">{r.person}</td>
                        <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{r.period_date}</td>
                        <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmt(r.submitted_at)}</td>
                        <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmt(r.approved_at)}</td>
                        <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmt(r.ack_at)}{r.ack_by ? <div className="text-slate-400">{r.ack_by}</div> : null}</td>
                        <td className="py-1.5">
                          <span className={`px-2 py-0.5 rounded text-xs font-medium whitespace-nowrap ${st.tone}`}>{st.label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
