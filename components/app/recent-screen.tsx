"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Download, ExternalLink, Search } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { dateTime } from "@/lib/time";
import { exportFileName, recentQuery, RECENT_WINDOWS, type RecentWindow } from "@/lib/recent/windows";

type Row = { id: string; company: string; title: string; url: string; postedAt: string };
type Cursor = { at: string; id: string } | null;
type Filters = { window: RecentWindow; q: string; us: boolean };

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

export function RecentScreen({ filters, initialRows, initialNext, total, capped, historySince, historyShort }: { filters: Filters; initialRows: Row[]; initialNext: Cursor; total: number; capped: boolean; historySince: string | null; historyShort: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [next, setNext] = useState<Cursor>(initialNext);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState(filters.q);
  const [pending, startTransition] = useTransition();
  const sentinel = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);

  const go = (patch: Partial<Filters>) => {
    const merged = { ...filters, q, ...patch };
    startTransition(() => router.push(`/recent?${recentQuery(merged)}`));
  };

  const more = useCallback(async () => {
    if (!next || inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/recent?${recentQuery(filters)}&at=${encodeURIComponent(next.at)}&id=${next.id}`);
      if (res.ok) {
        const data = (await res.json()) as { rows: Row[]; next: Cursor };
        setRows((prev) => [...prev, ...data.rows.filter((r) => !prev.some((p) => p.id === r.id))]);
        setNext(data.next);
      }
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [filters, next]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !next) return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void more(), { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, next]);

  const excelHref = `/api/recent/export?${recentQuery(filters)}`;

  return (
    <div className="scroll-thin h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-5xl px-3 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold text-[#2f2496]">Recent jobs</h1>
            <p className="text-[12px] text-muted-foreground">
              {pending ? "Loading…" : `${total.toLocaleString("en-US")}${capped ? "+" : ""} jobs posted in the ${RECENT_WINDOWS.find((w) => w.value === filters.window)!.label.toLowerCase()}, newest first`}
            </p>
          </div>
          <a
            href={excelHref}
            download={exportFileName(filters)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:bg-primary/85"
          >
            <Download className="size-4" />
            Get an Excel sheet
          </a>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Posted within">
          {RECENT_WINDOWS.map((w) => (
            <button
              key={w.value}
              type="button"
              onClick={() => go({ window: w.value })}
              aria-pressed={filters.window === w.value}
              className={`h-8 whitespace-nowrap rounded-full border px-3 text-[12px] transition-colors ${
                filters.window === w.value ? "border-primary bg-[#f6f4ff] font-medium text-[#2f2496]" : "border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>

        <form
          className="mt-3 flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            go({ q: q.trim() });
          }}
        >
          <label className="relative min-w-[200px] flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search job titles (e.g. data engineer)"
              aria-label="Search job titles"
              className="h-9 w-full rounded-lg border border-border bg-white pl-8 pr-2 text-[13px] outline-none focus:border-primary"
            />
          </label>
          <label className="flex items-center gap-2 text-[12px]">
            <Switch checked={filters.us} onCheckedChange={(checked) => go({ us: Boolean(checked) })} aria-label="US only" />
            US only
          </label>
        </form>

        {historyShort && historySince ? (
          <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
            History only goes back to {dateTime(historySince)} so far; older postings fill in as the archive builds up (up to 30 days).
          </p>
        ) : null}

        <ul className="mt-4 divide-y divide-border rounded-lg border border-border" aria-label="Recently posted jobs">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex min-h-12 items-center gap-3 px-3 py-2 hover:bg-muted/50">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{r.title}</div>
                  <div className="truncate text-[12px] text-muted-foreground">{r.company}</div>
                </div>
                <div className="shrink-0 text-right text-[11px] text-muted-foreground">
                  <div suppressHydrationWarning>{ago(r.postedAt)}</div>
                  <div className="hidden sm:block">{dateTime(r.postedAt)}</div>
                </div>
                <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
              </a>
            </li>
          ))}
          {!rows.length ? <li className="px-3 py-8 text-center text-[13px] text-muted-foreground">No jobs match these filters.</li> : null}
        </ul>
        <div ref={sentinel} className="h-10 text-center text-[12px] text-muted-foreground">
          {loading ? "Loading more…" : next ? "" : rows.length ? "End of list" : ""}
        </div>
      </div>
    </div>
  );
}
