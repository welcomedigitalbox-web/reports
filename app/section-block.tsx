"use client";
import { useRef, useState, useEffect } from "react";

import { Trash2, Plus, ExternalLink, Maximize2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import type { FormField, FormSection } from "@/lib/supabase";

// Figures the form can work out for itself. Typing a percentage that the
// two numbers beside it already imply is an invitation to a wrong one,
// and a difference column is a subtraction nobody should be doing by eye.
//
// Ratios: target = round(of / per * 100, 1)
// Comparison Period ရွေးထားတာနဲ့ အတိုင်းအတာ လိုက်ညှိ
const UNIT_BY_CMP: Record<string, [string, string]> = {
  "1 Day": ["ယခုရက်", "ယခင်ရက်"],
  "1 Week": ["ယခုအပတ်", "ယခင်အပတ်"],
  "1 Month": ["ယခုလ", "ယခင်လ"],
};

const DERIVED: Record<string, { of: string; per: string }> = {
  achievement_pct: { of: "actual_sale", per: "daily_target" },
  conversion_rate: { of: "invoice_count", per: "customer_entrance" },
  dealer_conv_pct: { of: "purchase_dealer", per: "potential_dealer" },
  attendance_pct:  { of: "present", per: "total_employees" },
  roas:            { of: "sale_amount", per: "ad_spend" },
};

// Quotients: target = round(of / per) — a money figure, not a percentage.
const QUOTIENT: Record<string, { of: string; per: string }> = {
  avg_invoice: { of: "actual_sale", per: "invoice_count" },
  cost_per_result: { of: "amount_spent", per: "result" },
};

// Differences: target = a - b. Warehouse counts what arrived against what
// was sent; stock counts the shelf against the system.
const DIFFERENCE: Record<string, [string, string]> = {
  difference:       ["received_qty", "quantity"],
  cash_difference:  ["physical_closing", "expected_closing"],
  variance:         ["received", "pos_sale"],
};

// Sums: target = the fields listed, added up.
const SUM_OF: Record<string, string[]> = {
  total_received:   ["cash", "kbz", "aya", "kpay", "wave", "other_bank"],
  expected_closing: ["opening_balance", "cash_in"],
};

// The stock exception table subtracts one way and values the result the
// other, so it gets its own pass rather than a third generic rule.
const STOCK_DIFF = { key: "difference", ground: "ground_qty", system: "system_qty" };

type Props = {
  section: FormSection;
  answers: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  readOnly: boolean;
  stores: { id: string; name: string }[];
  people: { id: string; email: string }[];
  // The shop this account works from, so a new row starts where they are.
  defaultStore?: string | null;
  // A manager writes his review while the report is still open. Once it is
  // approved the report is a signed document, so the box closes with it.
  reviewOpen?: boolean;
};


// Everything a row can work out from what it now holds. Runs on every
// edit rather than on the fields that happen to feed a formula, so a
// value pasted in from anywhere still lands the derived ones.
function recompute(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  const num = (k: string) => Number(out[k]);

  for (const [target, src] of Object.entries(DERIVED)) {
    const top = num(src.of);
    const bottom = num(src.per);
    out[target] =
      Number.isFinite(top) && Number.isFinite(bottom) && bottom > 0
        ? Math.round((top / bottom) * 1000) / 10
        : "";
  }

  for (const [target, src] of Object.entries(QUOTIENT)) {
    const top = num(src.of);
    const bottom = num(src.per);
    out[target] =
      Number.isFinite(top) && Number.isFinite(bottom) && bottom > 0
        ? Math.round(top / bottom)
        : "";
  }

  for (const [target, [a, b]] of Object.entries(DIFFERENCE)) {
    const x = num(a);
    const y = num(b);
    out[target] = Number.isFinite(x) && Number.isFinite(y) ? x - y : "";
  }

  for (const [target, parts] of Object.entries(SUM_OF)) {
    const vals = parts.map(num).filter(Number.isFinite);
    // An untouched section should stay blank rather than reading zero.
    out[target] = vals.length ? vals.reduce((a, b) => a + b, 0) : "";
  }

  // Stock exceptions: the shelf against the books, and what that is worth.
  const ground = num(STOCK_DIFF.ground);
  const system = num(STOCK_DIFF.system);
  if (Number.isFinite(ground) && Number.isFinite(system)) {
    out[STOCK_DIFF.key] = ground - system;
  }

  return out;
}


// TikTok does not report an engagement rate, so the sheet works it out from
// the rows above it: what people did with a post, over how many saw it.
function withEngagement(list: Record<string, unknown>[]) {
  const pick = (name: string, col: string) => {
    const r = list.find((x) => String(x.kpi || "").trim().toLowerCase() === name);
    const v = r ? r[col] : null;
    return v === "" || v == null ? null : Number(v);
  };
  const rate = (col: string) => {
    const views = pick("post views", col);
    const parts = ["likes", "comments", "shares"].map((k) => pick(k, col));
    if (!views || views <= 0 || parts.every((x) => x == null)) return null;
    const sum = parts.reduce<number>((a, b) => a + (b || 0), 0);
    return Math.round((sum / views) * 1000) / 10;
  };
  const now = rate("this_period");
  const was = rate("last_period");
  return list.map((r) =>
    /engagement rate/i.test(String(r.kpi || ""))
      ? {
          ...r,
          ...(now == null ? {} : { this_period: now }),
          ...(was == null ? {} : { last_period: was }),
        }
      : r
  );
}

const COMPUTED = new Set([
  ...Object.keys(DERIVED),
  ...Object.keys(QUOTIENT),
  ...Object.keys(DIFFERENCE),
  ...Object.keys(SUM_OF),
  "target",
]);

// One control per field type. Everything is stored as a string except
// numbers and yes/no, because the answers are jsonb and the form
// definition - not the column - is what says how to read them back.
function Field({
  field,
  value,
  onChange,
  readOnly,
  stores,
  people,
}: {
  field: FormField;
  value: unknown;
  onChange: (v: unknown) => void;
  readOnly: boolean;
  stores: Props["stores"];
  people: Props["people"];
}) {
  const base =
    "w-full bg-white text-slate-900 border border-slate-300 rounded-lg px-3 py-2 "
    + "text-[16px] sm:text-sm outline-none focus:border-blue-500 focus:ring-2 "
    + "focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-500";
  const v = value ?? "";

  // A link that has been pasted into a report is there to be followed. The
  // box stays a box — people still edit it — with the arrow beside it.
  const asUrl = /^https?:\/\/\S+$/i.test(String(v).trim()) ? String(v).trim() : null;
  if (asUrl && field.field_type !== "image" && field.field_type !== "photo") {
    return (
      <div className="flex items-center gap-2">
        <input
          type="text"
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
        <a
          href={asUrl}
          target="_blank"
          rel="noreferrer"
          title={asUrl}
          className="shrink-0 px-2 py-2 text-blue-600 hover:text-blue-700"
        >
          <ExternalLink size={16} />
        </a>
      </div>
    );
  }

  switch (field.field_type) {
    case "textarea":
      return (
        <BigText label={field.label} multiline base={base}
                 value={String(v)} readOnly={readOnly} onChange={onChange} />
      );

    case "number":
    case "money":
    case "percent": {
      // A money box is typed into, not nudged. type="number" put stepper
      // arrows under the MMK label - people were clicking them by accident -
      // and it silently refused "2,292,000", which is how the amounts arrive.
      // So this takes text, keeps only the digits, and shows them grouped.
      const digits = String(v).replace(/[^0-9.]/g, "");
      const shown =
        digits === ""
          ? ""
          : field.field_type === "money"
          ? Number(digits).toLocaleString("en-US")
          : digits;
      return (
        <div className="relative">
          <input
            type="text"
            inputMode="decimal"
            className={base + (field.field_type === "number" ? "" : " pr-12")}
            value={shown}
            disabled={readOnly}
            onChange={(e) => {
              const raw = e.target.value.replace(/[^0-9.]/g, "");
              onChange(raw === "" ? "" : Number(raw));
            }}
          />
          {field.field_type !== "number" && (
            <span className="absolute right-3 top-2 text-xs text-slate-400 pointer-events-none">
              {field.field_type === "money" ? "MMK" : "%"}
            </span>
          )}
        </div>
      );
    }

    case "date":
      return (
        <input
          type="date"
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
      );

    case "time":
      return (
        <input
          type="time"
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
      );

    case "select":
      return (
        <select
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {(field.options || []).map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      );

    case "yesno":
      // Three states, not two: unanswered is different from "no", and a
      // blank tickbox hides that difference.
      return (
        <div className="flex gap-2">
          {[["yes", "Yes"], ["no", "No"]].map(([val, label]) => (
            <button
              key={val}
              type="button"
              disabled={readOnly}
              onClick={() => onChange(v === val ? "" : val)}
              className={`px-4 py-2 rounded-lg text-sm font-medium border ${
                v === val
                  ? val === "yes"
                    ? "bg-green-600 text-white border-green-600"
                    : "bg-red-600 text-white border-red-600"
                  : "border-slate-200 text-slate-600"
              } disabled:opacity-60`}
            >
              {label}
            </button>
          ))}
        </div>
      );

    case "store":
      return (
        <select
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {stores.filter((s) => s.id !== "ONLINE_YGN" || String(v) === "ONLINE_YGN").map((s) => (
            <option key={s.id} value={s.id}>{s.id === "ONLINE_MDY" ? "Online" : s.name}</option>
          ))}
        </select>
      );

    case "user":
      return (
        <select
          className={base}
          value={String(v)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {people.map((p) => (
            <option key={p.id} value={p.email}>{p.email}</option>
          ))}
        </select>
      );

    case "image":
    case "photo":
    case "file":
      return (
        <FileField value={String(v)} readOnly={readOnly} onChange={onChange}
                   image={field.field_type !== "file"} />
      );

    default:
      return (
        <BigText label={field.label} multiline={false} base={base}
                 value={String(v)} readOnly={readOnly} onChange={onChange} />
      );
  }
}

// In a column a remark box is a few characters wide, and people on a phone
// give up and write nothing. The box stays where it is; the arrow beside it
// opens the same answer full size.
function BigText({
  value, onChange, readOnly, label, multiline, base,
}: {
  value: string;
  onChange: (v: unknown) => void;
  readOnly: boolean;
  label: string;
  multiline: boolean;
  base: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-start gap-1">
        {multiline ? (
          <textarea rows={3} className={base} value={value} disabled={readOnly}
                    onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input type="text" className={base} value={value} disabled={readOnly}
                 onChange={(e) => onChange(e.target.value)} />
        )}
        {!readOnly && (
          <button type="button" onClick={() => setOpen(true)} title={label}
                  className="shrink-0 px-2 py-2 text-slate-400 hover:text-slate-600">
            <Maximize2 size={14} />
          </button>
        )}
      </div>
      {open && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center sm:p-4">
          <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 shadow-lg">
            <h3 className="font-medium text-sm mb-2">{label}</h3>
            <textarea
              autoFocus
              rows={8}
              className="w-full bg-white text-slate-900 border border-slate-300 rounded-lg px-3 py-2 text-[16px] outline-none focus:border-blue-500"
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
            <button type="button" onClick={() => setOpen(false)}
              className="w-full mt-3 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold">
              ပြီးပြီ
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// A photo of a new product says more than a line of description, so the box
// takes the picture itself instead of asking for a link to one. The file goes
// to a private bucket and the answer keeps its path; the picture is fetched
// with a signed link each time it is shown.
function FileField({
  value, readOnly, onChange, image,
}: {
  value: string;
  readOnly?: boolean;
  onChange: (v: string) => void;
  image: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");

  // One field, several files: a shelf photographed from both ends, a
  // short clip beside the picture. The answer holds a list when there is
  // more than one and a bare path when there is one, so everything filed
  // before today still reads.
  const paths: string[] = (() => {
    const raw = (value || "").trim();
    if (!raw) return [];
    if (raw.startsWith("[")) {
      try {
        const list = JSON.parse(raw);
        return Array.isArray(list) ? list.filter(Boolean).map(String) : [];
      } catch {
        return [];
      }
    }
    return [raw];
  })();

  function write(list: string[]) {
    onChange(list.length === 0 ? "" : list.length === 1 ? list[0] : JSON.stringify(list));
  }

  useEffect(() => {
    let alive = true;
    const want = paths.filter((x) => x && !x.startsWith("http"));
    const direct = paths.filter((x) => x && x.startsWith("http"));
    if (direct.length) {
      setUrls((m) => {
        const next = { ...m };
        for (const d of direct) next[d] = d;
        return next;
      });
    }
    if (!want.length) return;
    Promise.all(
      want.map((path) =>
        supabase.storage
          .from("report-photos")
          .createSignedUrl(path, 3600)
          .then(({ data, error }) => ({ path, url: data?.signedUrl || "", error }))
      )
    ).then((rows) => {
      if (!alive) return;
      const bad = rows.find((r) => r.error);
      // Saying why a photo is missing is the difference between "the
      // upload lost it" and "ask whoever runs the database".
      if (bad?.error) setErr(bad.error.message);
      setUrls((m) => {
        const next = { ...m };
        for (const r of rows) if (r.url) next[r.path] = r.url;
        return next;
      });
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  async function uploadMany(files: File[]) {
    setErr("");
    // A phone camera file is several megabytes; anything past ten is a
    // mistake rather than a photo.
    const capMb = image ? 10 : 50;
    const added: string[] = [];
    setBusy(true);
    for (const file of files) {
      if (file.size > capMb * 1024 * 1024) {
        setErr(`${file.name} is larger than ${capMb}MB`);
        continue;
      }
      const ext = file.name.split(".").pop() || "jpg";
      const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;
      const { error } = await supabase.storage.from("report-photos").upload(path, file);
      if (error) { setErr(error.message); continue; }
      added.push(path);
    }
    setBusy(false);
    if (added.length) write([...paths, ...added]);
  }

  const shown = paths.map((path) => ({ path, url: urls[path] || "" }));

  if (readOnly) {
    if (!paths.length) {
      return (
        <span className={`text-sm ${err ? "text-red-600" : "text-slate-400"}`}>
          {err ? `\\u26a0\\ufe0f ${err}` : "-"}
        </span>
      );
    }
    return (
      <div className="flex flex-wrap gap-2">
        {shown.map(({ path, url }) =>
          !url ? (
            <span key={path} className="text-sm text-slate-400">{"\\u23f3"}</span>
          ) : image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <a key={path} href={url} target="_blank" rel="noreferrer">
              <img src={url} alt="" className="h-24 rounded-lg border border-slate-200 object-cover" />
            </a>
          ) : (
            <a key={path} href={url} target="_blank" rel="noreferrer" className="text-sm text-blue-600">
              open
            </a>
          )
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {shown.map(({ path, url }) => (
            <div key={path} className="relative">
              {image && url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt="" className="h-24 rounded-lg border border-slate-200 object-cover" />
              ) : (
                <a href={url || "#"} target="_blank" rel="noreferrer"
                   className="inline-block text-xs text-blue-600 border border-slate-200 rounded-lg px-3 py-2">
                  {url ? "open" : "\\u23f3"}
                </a>
              )}
              <button
                type="button"
                onClick={() => write(paths.filter((x) => x !== path))}
                title="remove"
                className="absolute -top-2 -right-2 bg-white border border-slate-300 rounded-full w-5 h-5 text-xs text-red-600 leading-none"
              >
                x
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          type="file"
          multiple
          accept={image ? "image/*" : "video/*,image/*"}
          className="text-sm"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = "";
            if (files.length) uploadMany(files);
          }}
        />
        {busy && <span className="text-xs text-slate-400">{"\\u2026"}</span>}
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  );
}

// A photo field holds a storage path. Over the life of these forms it has
// also held several at once — as a JSON array when the form allowed more
// than one, and as a comma- or newline-separated list when somebody pasted
// them in. Anything reading photos back has to cope with all three, so the
// coping lives here rather than in each page that shows them.
export function photoPaths(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap(photoPaths);
  const t = String(v).trim();
  if (!t) return [];
  if (t.startsWith("[")) {
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) return parsed.flatMap(photoPaths);
    } catch {
      // Not JSON after all; fall through and treat it as plain text.
    }
  }
  return t
    .split(/[\n,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export default function SectionBlock({
  section: sectionIn, answers, onChange, readOnly, stores: allStores, people, defaultStore, reviewOpen,
}: Props) {
  // An online report is one line: the channel is Online, nothing else.
  const onlineReport = !!defaultStore && defaultStore.startsWith("ONLINE_");
  const ordersFrom = /where orders came from/i.test(sectionIn.title || "");
  const stores = onlineReport
    ? allStores.filter((s) => s.id === defaultStore)
    : allStores;
  // Showrooms are retail: no credit sales, but they report returns by amount.
  const isShowroom = !!defaultStore &&
    ["BAK_STORE", "MDY_STORE", "NOKL_STORE", "WZYT_STORE"].includes(defaultStore);
  const hadCredit = ((answers[sectionIn.id] as Record<string, unknown>[]) || []).some(
    (r) => r.credit_sale !== undefined && r.credit_sale !== null && r.credit_sale !== "");
  const section = {
    ...sectionIn,
    fields: sectionIn.fields.filter((f) =>
      f.key === "credit_sale" ? !(isShowroom && !hadCredit)
      : f.key === "return_amount" ? isShowroom : true),
  };
  // A table section keeps its rows as an array under the section id, so
  // adding a supplier does not need a schema change.
  const rows = (answers[section.id] as Record<string, unknown>[]) || [];
  const targetCache = useRef(new Map<string, number | null>());
  const [dept, setDept] = useState<string>("");
  const [role, setRole] = useState<string>("");
  useEffect(() => {
    supabase.from("profiles").select("department").eq("id", "").maybeSingle();
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return;
      const { data: p } = await supabase.from("profiles").select("department").eq("id", data.user.id).maybeSingle();
      setDept(String((p as { department?: string } | null)?.department || ""));
      const { data: pr } = await supabase.from("profiles").select("role").eq("id", data.user.id).maybeSingle();
      setRole(String((pr as { role?: string } | null)?.role || ""));
    });
  }, []);

  // Facebook numbers are already synced nightly, so the marketing table can
  // start filled in rather than being copied across by hand.
  const [pulling, setPulling] = useState(false);
  const sectionKind = /platform activity/i.test(section.title || "")
    ? "daily"
    : /facebook performance/i.test(section.title || "")
    ? "fbperf"
    : /facebook.*kpi tracker/i.test(section.title || "")
    ? "kpi"
    : "";
  const canPull = !!sectionKind;
  const compactTable =
    /kpi tracker/i.test(section.title || "") ||
    // Long enough that the person is reading rather than typing — but only
    // when the row will fit across the screen. A section of paragraphs is
    // unreadable squeezed into columns, however many rows it has, so those
    // keep a block per row.
    (section.is_table && rows.length > 5 &&
      section.fields.filter((f) => f.field_type === "textarea").length <= 2);
  // A checklist that is the same every day — every shop against the same few
  // things — belongs in a grid, not in rows the person has to add one at a
  // time. The title says so, and the first column's options say which rows.
  const gridTable =
    section.is_table && (/\bgrid\b|status check|ဇယား/i.test(section.title || "") ||
      (onlineReport && ordersFrom));
  const rowSeed = gridTable ? section.fields[0] : undefined;
  const facebookSection = /facebook/i.test(section.title || "");
  // How far back the comparison looks, in days.
  function backDays(label: string) {
    if (/year/i.test(label)) return 365;
    if (/month/i.test(label)) return 30;
    if (/week/i.test(label)) return 7;
    return 1;
  }
  function shift(day: string, days: number) {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  }

  async function pullWeekly() {
    const from = String(answers["period_start"] || "");
    const to = String(answers["period_end"] || "");
    if (!from || !to) {
      alert("Report Period · စ နဲ့ ဆုံး ကို အရင်ရွေးပါ");
      return;
    }
    const { data } = await supabase.rpc("mkt_fb_period", { p_from: from, p_to: to });
    const cur = (data as Record<string, unknown>) || {};

    if (sectionKind === "fbperf") {
      for (const k of Object.keys(cur)) {
        if (k !== "kpi") onChange(k, cur[k]);
      }
      return;
    }

    // KPI rows: this period from the range, last period from the same length before it.
    const back = backDays(String(answers["comparison_period"] || "1 Week"));
    const [{ data: withTargets }, { data: prevData }] = await Promise.all([
      supabase.rpc("mkt_kpi_rows", { p_from: from, p_to: to, p_platform: "Facebook" }),
      supabase.rpc("mkt_kpi_rows", {
        p_from: shift(from, back), p_to: shift(to, back), p_platform: "Facebook",
      }),
    ]);
    const prev = (prevData as { kpi: string; this_period: number | null }[]) || undefined;
    type KRow = {
      kpi: string; this_period: number | null; target: number | null;
      good: number | null; lower_is_better: boolean;
    };
    const rowsIn = ((withTargets as KRow[]) || []).length
      ? (withTargets as KRow[])
      : ((cur.kpi as KRow[]) || []);
    const cmpLabel = String(answers["comparison_period"] || "");
    const units = UNIT_BY_CMP[cmpLabel];
    const filled = rowsIn.map((r) => {
      const was = (prev || []).find((x) => x.kpi === r.kpi)?.this_period ?? null;
      const now = r.this_period;
      const pct = was != null && Number(was) !== 0 && now != null
        ? Math.round(((Number(now) - Number(was)) / Number(was)) * 1000) / 10
        : null;
      // Above / On Track / Below, read the right way round for cost metrics.
      let status = "";
      if (now != null && r.target != null) {
        const n = Number(now), t = Number(r.target), g = r.good == null ? null : Number(r.good);
        status = r.lower_is_better
          ? (g != null && n <= g ? "Above Target" : n <= t ? "On Track" : "Below Target")
          : (g != null && n >= g ? "Above Target" : n >= t ? "On Track" : "Below Target");
      }
      return {
        kpi: r.kpi, target: r.target ?? null, this_period: now, last_period: was,
        change_pct: pct,
        this_period_unit: units ? units[0] : "",
        last_period_unit: units ? units[1] : "",
        status,
      };
    });
    const seen = new Set(rows.map((r) => String(r.kpi ?? "")));
    onChange(section.id, [...rows, ...filled.filter((r) => !seen.has(r.kpi))]);
  }

  async function pullDaily() {
    {
      const id = window.location.pathname.split("/").filter(Boolean).pop() || "";
      const { data: sub } = await supabase
        .from("report_submissions").select("report_date").eq("id", id).maybeSingle();
      const day = (sub as { report_date?: string } | null)?.report_date;
      if (!day) return;
      const { data } = await supabase.rpc("mkt_day_prefill", { p_date: day });
      const pulled = (data as Record<string, unknown>[]) || [];
      if (!pulled.length) return;
      // Keep whatever was typed by hand; add only campaigns not already listed.
      const seen = new Set(rows.map((r) => String(r.campaign ?? r.platform ?? "")));
      const add = pulled.filter((r) => !seen.has(String(r.campaign ?? r.platform ?? "")));
      onChange(section.id, [...rows, ...add]);
    }
  }

  // A KPI row works out its own change and verdict, whether the numbers were
  // pulled from Facebook or typed in by hand for TikTok.
  const kpiPlatform = /tiktok/i.test(section.title || "") ? "TikTok" : "Facebook";
  function periodName() {
    const a = String(answers["period_start"] || "");
    const b = String(answers["period_end"] || "");
    if (!a || !b) return "weekly";
    const days = Math.round(
      (new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 86400000
    );
    return days >= 27 ? "monthly" : days >= 5 ? "weekly" : "daily";
  }
  function verdict(now: number | null, target: number | null, good: number | null, lower: boolean) {
    if (now == null || target == null) return "";
    if (lower) return good != null && now <= good ? "Above Target" : now <= target ? "On Track" : "Below Target";
    return good != null && now >= good ? "Above Target" : now >= target ? "On Track" : "Below Target";
  }
  function kpiMath(r: Record<string, unknown>, t?: { target: number | null; good: number | null; lower_is_better: boolean }) {
    const now = r.this_period == null || r.this_period === "" ? null : Number(r.this_period);
    const was = r.last_period == null || r.last_period === "" ? null : Number(r.last_period);
    const target = t ? t.target : (r.target == null || r.target === "" ? null : Number(r.target));
    const good = t ? t.good : null;
    const lower = t ? t.lower_is_better : /cost/i.test(String(r.kpi || ""));
    const pct = was != null && was !== 0 && now != null
      ? Math.round(((now - was) / was) * 1000) / 10
      : r.change_pct ?? null;
    return {
      ...r,
      ...(target == null ? {} : { target }),
      change_pct: pct,
      status: verdict(now, target, good, lower) || r.status || "",
    };
  }

  // Lay the grid out the moment it is opened, so the first thing on screen is
  // the list of places to check rather than an empty box and an Add button.
  useEffect(() => {
    if (!gridTable || readOnly) return;
    if (rows.length > 0) return;
    const opts = (rowSeed?.options || []) as string[];
    if (!rowSeed || !opts.length) return;
    onChange(section.id, opts.map((o) => ({ [rowSeed.key]: o })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridTable, readOnly, rows.length]);

  // Which shop the person is looking at. Kept as a label, not an index,
  // so it survives the rows being re-read from a new file.
  const shopField = section.fields.find((f) => f.field_type === "store");
  const [shopFilter, setShopFilter] = useState("");

  function setRow(i: number, key: string, value: unknown) {
    const next = rows.map((r, idx) =>
      idx === i ? recompute({ ...r, [key]: value }) : r
    );

    if (compactTable) {
      // KPI rows: redo the sums here rather than waiting for a pull.
      {
        const done = next.map((r, idx) =>
          (idx === i ? kpiMath(r) : r)) as Record<string, unknown>[];
        const eng = kpiPlatform === "TikTok" ? withEngagement(done) : done;
        onChange(
          section.id,
          eng.map((r) => (/engagement rate/i.test(String(r.kpi || "")) ? kpiMath(r) : r))
        );
      }
      if (key === "kpi" && value) {
        supabase
          .from("report_targets")
          .select("target_value, good_value, lower_is_better, effective_from")
          .eq("department", "marketing")
          .eq("scope", kpiPlatform)
          .eq("period", periodName())
          .eq("metric_key", String(value))
          .lte("effective_from", String(answers["period_end"] || new Date().toISOString().slice(0, 10)))
          .order("effective_from", { ascending: false })
          .limit(1)
          .maybeSingle()
          .then(({ data }) => {
            const row = data as { target_value: number | null; good_value: number | null; lower_is_better: boolean } | null;
            if (!row) return;
            const t = { target: row.target_value, good: row.good_value, lower_is_better: row.lower_is_better };
            onChange(section.id, next.map((r, idx) => (idx === i ? kpiMath(r, t) : r)));
          });
      }
      return;
    }

    onChange(section.id, next);

    // Picking a KPI pulls the target the manager set, so nobody types it in.
    if (key === "kpi" && value) {
      const metric = String(value);
      const cached = targetCache.current.get(metric);
      const apply = (v: number | null) => {
        if (v == null) return;
        onChange(section.id, next.map((r, idx) =>
          idx === i ? recompute({ ...r, target: v }) : r
        ));
      };
      if (cached !== undefined) { apply(cached); return; }
      supabase.rpc("get_target", { p_metric: metric, p_department: dept || null })
        .then(({ data }) => {
          const v = data == null ? null : Number(data);
          targetCache.current.set(metric, v);
          apply(v);
        });

      // Comparison Period က အတိုင်းအတာကို ပြောပြီးသား, ပြီးတော့ အရင်ကာလ data ကို ဆွဲ
      const cmp = String(answers["comparison_period"] || "");
      const units = UNIT_BY_CMP[cmp];
      const unit = units ? units[0] : String((next[i] || {}).this_period_unit || "");
      const prevUnit = units ? units[1] : String((next[i] || {}).last_period_unit || "");
      supabase
        .rpc("get_prev_kpi", {
          p_form_id: section.form_id,
          p_kpi: metric,
          p_before: String(answers["period_start"] || new Date().toISOString().slice(0, 10)),
          p_unit: prevUnit || unit,
        })
        .then(({ data }) => {
          onChange(section.id, next.map((r, idx) => idx !== i ? r : recompute({
            ...r,
            ...(units ? { this_period_unit: units[0], last_period_unit: units[1] } : {}),
            ...(data == null ? {} : { last_period: Number(data) }),
          })));
        });
    }
  }

  // The manager writes his review inside the same report; nobody else sees it
  // while it is still blank. Once he has written something it belongs to the
  // person who filed the report, read-only.
  const managerOnly = /manager review/i.test(section.title || "");
  const isManager = /manager|director|owner|admin|^om$/i.test(role);

  const reviewMode = managerOnly && isManager && reviewOpen !== false;
  const [reviewDraft, setReviewDraft] = useState<Record<string, unknown>>({});
  const [savingReview, setSavingReview] = useState(false);
  const [reviewMsg, setReviewMsg] = useState("");
  async function saveReview() {
    setSavingReview(true);
    setReviewMsg("");
    try {
      const id = window.location.pathname.split("/").filter(Boolean).pop() || "";
      const { data: sub } = await supabase
        .from("report_submissions").select("answers").eq("id", id).maybeSingle();
      const merged = {
        ...(((sub as { answers?: Record<string, unknown> } | null)?.answers) || {}),
        ...reviewDraft,
      };
      const { error } = await supabase
        .from("report_submissions").update({ answers: merged }).eq("id", id);
      setReviewMsg(error ? error.message : "သိမ်းပြီး");
    } finally {
      setSavingReview(false);
    }
  }

  const reviewWritten = section.fields.some((f) => {
    const a = answers[f.key];
    return a !== undefined && a !== null && a !== "";
  });
  if (managerOnly && !isManager && !reviewWritten) return null;
  // Only the online report breaks orders down by where they came from.
  if (ordersFrom && !onlineReport && rows.length === 0) return null;

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden mb-4">
      <div className="px-4 py-3 border-b border-slate-100">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-sm">{section.title}</h3>
          {canPull && !readOnly && (
            <button type="button" disabled={pulling}
              onClick={async () => {
                setPulling(true);
                try { await (sectionKind === "daily" ? pullDaily() : pullWeekly()); }
                finally { setPulling(false); }
              }}
              className="px-2 py-1 text-xs border border-slate-200 rounded-lg whitespace-nowrap">
              {pulling ? "..." : "Facebook ကနေ ဆွဲယူ"}
            </button>
          )}
        </div>
        {section.title_mm && (
          <p className="text-xs text-slate-500 mt-0.5">{section.title_mm}</p>
        )}
      </div>

      {section.is_table && (compactTable || gridTable) ? (
        <div className="p-4 overflow-x-auto">
          {rows.length === 0 && (
            <p className="text-sm text-slate-400 mb-3">No rows yet</p>
          )}

          {/* Shop by shop, because that is how the count was taken and how
              it will be answered for. */}
          {shopField && rows.length > 1 && (() => {
            const shops = [...new Set(rows.map((r) => String(r[shopField.key] ?? "")).filter(Boolean))];
            if (shops.length < 2) return null;
            return (
              <div className="flex flex-wrap gap-1.5 mb-3">
                <button type="button" onClick={() => setShopFilter("")}
                  className={`px-2.5 py-1 rounded-lg text-xs ${
                    shopFilter === "" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}>
                  အားလုံး ({rows.length})
                </button>
                {shops.map((sh) => {
                  const n = rows.filter((r) => String(r[shopField.key] ?? "") === sh).length;
                  return (
                    <button key={sh} type="button" onClick={() => setShopFilter(sh)}
                      className={`px-2.5 py-1 rounded-lg text-xs ${
                        shopFilter === sh ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}>
                      {stores?.find((st) => st.id === sh)?.name || sh} ({n})
                    </button>
                  );
                })}
              </div>
            );
          })()}

          {gridTable && rows.length > 0 && (
            <div className="md:hidden space-y-3">
              {rows.map((row, i) => (
                <div key={i} className="border border-slate-200 rounded-lg p-3">
                  <div className="font-medium text-sm mb-2">
                    {String(row[section.fields[0].key] ?? "")}
                  </div>
                  <div className="space-y-2">
                    {section.fields.slice(1).map((f) => (
                      <div key={f.id}>
                        <label className="text-xs text-slate-500 block mb-1">
                          {f.label}
                          {f.label_mm && (
                            <span className="text-slate-400"> · {f.label_mm}</span>
                          )}
                        </label>
                        <Field
                          field={f}
                          value={row[f.key]}
                          onChange={(v) => setRow(i, f.key, v)}
                          readOnly={readOnly || COMPUTED.has(f.key)}
                          stores={stores}
                          people={people}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {rows.length > 0 && (
            <table className={`w-full text-sm ${gridTable ? "hidden md:table" : ""}`}>
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  {section.fields.map((f) => (
                    <th key={f.id} className="py-2 pr-2 font-normal whitespace-nowrap">{f.label}</th>
                  ))}
                  {!readOnly && !gridTable && <th className="w-8" />}
                </tr>
              </thead>
              <tbody>
                {rows
                  .map((row, i) => ({ row, i }))
                  .filter(({ row }) =>
                    !shopFilter || !shopField ||
                    String(row[shopField.key] ?? "") === shopFilter)
                  .map(({ row, i }) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0 align-top">
                    {section.fields.map((f, fi) => (
                      <td key={f.id} className="py-1.5 pr-2 min-w-[7rem]">
                        {gridTable && fi === 0 ? (
                          <span className="whitespace-nowrap font-medium text-slate-700">
                            {String(row[f.key] ?? "")}
                          </span>
                        ) : (
                          <Field
                            field={f}
                            value={row[f.key]}
                            onChange={(v) => setRow(i, f.key, v)}
                            readOnly={readOnly || COMPUTED.has(f.key)}
                            stores={stores}
                            people={people}
                          />
                        )}
                      </td>
                    ))}
                    {!readOnly && !gridTable && (
                      <td className="py-1.5">
                        <button
                          type="button"
                          onClick={() => onChange(section.id, rows.filter((_, x) => x !== i))}
                          className="text-red-600"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!readOnly && !gridTable && (
            <button
              type="button"
              onClick={() => onChange(section.id, [...rows, {}])}
              className="flex items-center gap-1.5 text-sm text-blue-600 font-medium mt-3"
            >
              <Plus size={14} /> Add row
            </button>
          )}
        </div>
      ) : section.is_table ? (
        <div className="p-4">
          {rows.length === 0 && (
            <p className="text-sm text-slate-400 mb-3">No rows yet</p>
          )}

          {rows.map((row, i) => (
            <div key={i} className="border border-slate-200 rounded-lg p-3 mb-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-slate-400">#{i + 1}</span>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => onChange(section.id, rows.filter((_, x) => x !== i))}
                    className="text-red-600"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                {section.fields.map((f) => (
                  <div key={f.id}>
                    <label className="text-xs text-slate-600 block mb-1">
                      {f.label}
                      {f.required && <span className="text-red-500 ml-0.5">*</span>}
                    </label>
                    <Field
                      field={f}
                      value={row[f.key]}
                      onChange={(v) => setRow(i, f.key, v)}
                      readOnly={readOnly || COMPUTED.has(f.key)}
                      stores={stores}
                      people={people}
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}

          {!readOnly && (
            <button
              type="button"
              onClick={() => {
                const seed: Record<string, unknown> = {};
                const storeField = section.fields.find((f) => f.field_type === "store");
                if (storeField && defaultStore) seed[storeField.key] = defaultStore;
                onChange(section.id, [...rows, seed]);
              }}
              className="flex items-center gap-1.5 text-sm text-blue-600 font-medium"
            >
              <Plus size={14} /> Add row
            </button>
          )}
        </div>
      ) : (
        <div className="p-4 grid sm:grid-cols-2 gap-4">
          {section.fields.map((f) => (
            <div key={f.id}>
              <label className="text-sm text-slate-600 block mb-1">
                {f.label}
                {f.required && <span className="text-red-500 ml-0.5">*</span>}
                {f.label_mm && (
                  <span className="text-xs text-slate-400 block">{f.label_mm}</span>
                )}
              </label>
              <Field
                field={f}
                value={reviewMode ? (reviewDraft[f.key] ?? answers[f.key]) : answers[f.key]}
                onChange={(v) => {
                  if (reviewMode) {
                    // The report is filed; only this card is still being written.
                    setReviewDraft((d) => ({ ...d, [f.key]: v }));
                    if (!readOnly) onChange(f.key, v);
                    return;
                  }
                  // A plain section is one flat set of answers, so the
                  // recompute runs across the whole submission.
                  const next = recompute({ ...answers, [f.key]: v });
                  for (const k of [f.key, ...COMPUTED]) {
                    if (next[k] !== answers[k]) onChange(k, next[k]);
                  }
                }}
                readOnly={reviewMode ? false : readOnly || COMPUTED.has(f.key)}
                stores={stores}
                people={people}
              />
            </div>
          ))}
          {reviewMode && readOnly && (
            <div className="sm:col-span-2 flex items-center gap-3 pt-1">
              <button type="button" onClick={saveReview} disabled={savingReview}
                className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-sm">
                {savingReview ? "..." : "သုံးသပ်ချက် သိမ်း"}
              </button>
              {reviewMsg && <span className="text-sm text-slate-600">{reviewMsg}</span>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
