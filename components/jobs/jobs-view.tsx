"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Bookmark, ChevronDown, ExternalLink, Loader2, Search, SlidersHorizontal, X, Zap } from "lucide-react";
import { saveJobAction } from "@/app/actions";
import { AiPanel, type ChatMessageView } from "@/components/jobs/ai-panel";
import { JobDetail } from "@/components/jobs/job-detail";
import { AllFilters } from "@/components/jobs/all-filters";
import { CompanyLogo, MatchRing, StatusPill, Tag, timeAgo } from "@/components/app/bits";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ApplicationStatus, JobFilters, JobType, Workplace } from "@/lib/domain";
import type { FeedCard } from "@/lib/feed/card";
import { JOB_TYPE_LABEL } from "@/lib/domain";
import { POSTED_OPTIONS, filtersToQuery } from "@/lib/filters";
import { nextFeedLimit, shouldShowMore } from "@/lib/feed/pagination";

export type CardStatus = { id?: string; status: ApplicationStatus; missing?: number };

export function salaryText(job: Pick<FeedCard, "salaryLabel" | "salaryInterval">): string | null {
  if (!job.salaryLabel) return null;
  return job.salaryInterval === "hour" || /\/hr/.test(job.salaryLabel) ? job.salaryLabel : `${job.salaryLabel.replace(/\s*-\s*/, "–")}/yr`;
}

export function locationText(job: Pick<FeedCard, "locationRaw" | "workplace" | "city" | "region">): string {
  if (job.workplace === "remote") return job.region || job.city ? `Remote · ${[job.city, job.region].filter(Boolean).join(", ")}` : "Remote, US";
  return job.locationRaw || [job.city, job.region].filter(Boolean).join(", ") || "United States";
}

export function useApply(initial: Record<string, CardStatus>) {
  const [statuses, setStatuses] = useState<Record<string, CardStatus>>(initial);
  const apply = useCallback(async (jobIds: string[]) => {
    setStatuses((s) => ({ ...s, ...Object.fromEntries(jobIds.map((id) => [id, { status: "queued" as const }])) }));
    const res = await fetch("/api/apply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobIds }) });
    const body = (await res.json().catch(() => ({}))) as { queued?: { jobId: string; id: string; status: ApplicationStatus }[] };
    setStatuses((s) => ({ ...s, ...Object.fromEntries((body.queued ?? []).map((q) => [q.jobId, { id: q.id, status: q.status }])) }));
  }, []);
  const active = Object.entries(statuses).filter(([, v]) => v.status === "queued" || v.status === "applying").map(([k]) => k);
  const key = active.join(",");
  useEffect(() => {
    if (!key) return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/apply/status?jobs=${key}`);
      if (!res.ok) return;
      const body = (await res.json()) as Record<string, CardStatus>;
      setStatuses((s) => ({ ...s, ...body }));
    }, 3500);
    return () => clearInterval(timer);
  }, [key]);
  return { statuses, apply, merge: (more: Record<string, CardStatus>) => setStatuses((s) => ({ ...more, ...s })) };
}

export function JobsView({
  jobs,
  total,
  totalCapped,
  newSinceVisit,
  filters,
  selectedId,
  firstName,
  initialMessages,
  loading = false,
}: {
  jobs: FeedCard[];
  total: number;
  totalCapped?: boolean;
  newSinceVisit: number;
  filters: JobFilters;
  selectedId: string | null;
  firstName: string;
  initialMessages: ChatMessageView[];
  loading?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<string | null>(selectedId);
  const [saved, setSaved] = useState<Record<string, boolean>>(() => Object.fromEntries(jobs.map((j) => [j.id, j.saved])));
  const [q, setQ] = useState(filters.q ?? "");
  const [allOpen, setAllOpen] = useState(false);
  const initial = useMemo(
    () => Object.fromEntries(jobs.filter((j) => j.applicationStatus).map((j) => [j.id, { id: j.applicationId ?? undefined, status: j.applicationStatus! }])),
    [jobs],
  );
  const { statuses, apply, merge } = useApply(initial);
  useEffect(() => {
    merge(initial);
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps
  const [closedIds, setClosedIds] = useState<Record<string, true>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const visibleJobs = useMemo(() => jobs.filter((j) => !closedIds[j.id]), [jobs, closedIds]);

  const dropClosed = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setClosedIds((s) => {
      const next = { ...s };
      for (const id of ids) next[id] = true;
      return next;
    });
    setSelected((cur) => (cur && ids.includes(cur) ? null : cur));
  }, []);

  const checkClosed = useCallback(async (ids: string[]) => {
    const jobIds = ids.filter((id) => id && !closedIds[id]);
    if (!jobIds.length) return [] as string[];
    try {
      const res = await fetch("/api/jobs/closed", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobIds }) });
      if (!res.ok) return [];
      const body = (await res.json()) as { closed?: string[] };
      const closed = body.closed ?? [];
      if (closed.length) dropClosed(closed);
      return closed;
    } catch {
      return [];
    }
  }, [closedIds, dropClosed]);

  const visibleKey = visibleJobs.map((j) => j.id).join(",");
  useEffect(() => {
    const ids = visibleKey.split(",").filter(Boolean).slice(0, 12);
    if (!ids.length) return;
    void checkClosed(ids);
  }, [visibleKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const push = useCallback(
    (next: JobFilters) => {
      startTransition(() => router.push(`${pathname}${filtersToQuery({ ...next, limit: undefined })}`, { scroll: false }));
      listRef.current?.scrollTo({ top: 0 });
    },
    [pathname, router],
  );

  const postedLabel = POSTED_OPTIONS.find((o) => o.hours === filters.postedWithinHours)?.label ?? "Past week";
  const selectedJob = jobs.find((j) => j.id === selected) ?? null;

  return (
    <div className="flex h-full">
      <AiPanel firstName={firstName} newCount={newSinceVisit} initialMessages={initialMessages} onOpenJob={setSelected} onNavigate={(href) => startTransition(() => router.push(href))} onQueued={() => router.refresh()} />
      <section className="flex min-w-0 flex-1 flex-col bg-[#fbfbfd] max-lg:pb-20">
        <div className="space-y-3 border-b border-border bg-white px-5 pb-3 pt-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              push({ ...filters, q: q.trim() || undefined });
            }}
            className="flex h-9 max-w-[420px] items-center gap-2 rounded-lg border border-input bg-white px-3 focus-within:ring-2 focus-within:ring-primary/20"
          >
            <Search className="size-4 text-muted-foreground" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job title or keyword" className="h-full flex-1 bg-transparent text-[13px] outline-none" />
            {q ? (
              <button type="button" onClick={() => (setQ(""), push({ ...filters, q: undefined }))} aria-label="Clear search">
                <X className="size-3.5 text-muted-foreground" />
              </button>
            ) : null}
          </form>
          <div className="flex flex-wrap items-center gap-2">
            <Dropdown label={`Date posted: ${postedLabel.replace("Past ", "Past ")}`} active={Boolean(filters.postedWithinHours)}>
              {POSTED_OPTIONS.map((o) => (
                <Choice key={o.value} active={(filters.postedWithinHours ?? 168) === o.hours} onClick={() => push({ ...filters, postedWithinHours: o.hours === 168 ? undefined : o.hours })}>
                  {o.label}
                </Choice>
              ))}
            </Dropdown>
            <Dropdown label={filters.yoeMax ? `Experience: ${filters.yoeMax}${filters.yoeMax >= 10 ? "+" : ""} years` : "Experience"} active={Boolean(filters.yoeMax)}>
              <Choice active={!filters.yoeMax} onClick={() => push({ ...filters, yoeMax: undefined })}>
                Any experience
              </Choice>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <Choice key={n} active={filters.yoeMax === n} onClick={() => push({ ...filters, yoeMax: n })}>
                  {n === 10 ? "10+ years" : `${n} year${n > 1 ? "s" : ""}`}
                </Choice>
              ))}
            </Dropdown>
            <Dropdown label={filters.jobTypes?.length ? `Job type: ${filters.jobTypes.map((t) => JOB_TYPE_LABEL[t]).join(", ")}` : "Job type"} active={Boolean(filters.jobTypes?.length)}>
              {(Object.keys(JOB_TYPE_LABEL) as JobType[]).map((t) => {
                const on = filters.jobTypes?.includes(t) ?? false;
                const next = on ? (filters.jobTypes ?? []).filter((x) => x !== t) : [...(filters.jobTypes ?? []), t];
                return (
                  <Choice key={t} active={on} onClick={() => push({ ...filters, jobTypes: next.length ? next : undefined })}>
                    {JOB_TYPE_LABEL[t]}
                  </Choice>
                );
              })}
            </Dropdown>
            <Dropdown label={filters.workplace?.length ? `Remote: ${filters.workplace.map(cap).join(", ")}` : "Remote"} active={Boolean(filters.workplace?.length)}>
              {(["remote", "hybrid", "onsite"] as Workplace[]).map((w) => {
                const on = filters.workplace?.includes(w) ?? false;
                const next = on ? (filters.workplace ?? []).filter((x) => x !== w) : [...(filters.workplace ?? []), w];
                return (
                  <Choice key={w} active={on} onClick={() => push({ ...filters, workplace: next.length ? next : undefined })}>
                    {w === "onsite" ? "On-site" : cap(w)}
                  </Choice>
                );
              })}
            </Dropdown>
            <LocationDropdown value={filters.near} onChange={(near) => push({ ...filters, near, radiusMiles: undefined })} />
            <button type="button" onClick={() => setAllOpen(true)} className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-input bg-white px-3 text-[12.5px] hover:bg-muted md:h-8">
              <SlidersHorizontal className="size-3.5" /> All filters
            </button>
            {pending ? <Loader2 className="size-4 animate-spin text-primary" /> : null}
          </div>
          <p className="text-[13px] text-muted-foreground">
            <span className="font-semibold text-foreground">Jobs</span> · {loading ? "Loading results" : `${total.toLocaleString("en-US")}${totalCapped ? "+" : ""} results`} ·{" "}
            {loading ? <span>Finding matches…</span> : <span className="font-medium text-primary">{newSinceVisit.toLocaleString("en-US")} new since last visit</span>}
          </p>
        </div>
        <div ref={listRef} className="scroll-thin min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 pb-24 pt-4 lg:pb-4">
          {loading ? <FeedCardSkeleton /> : null}
          {!loading && visibleJobs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-white p-10 text-center text-muted-foreground">No jobs match these filters. Try a longer date range.</div>
          ) : null}
          {visibleJobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              active={job.id === selected}
              saved={saved[job.id] ?? false}
              status={statuses[job.id]}
              onOpen={() => {
                setSelected(job.id);
                void checkClosed([job.id]);
              }}
              onSave={() => {
                const next = !(saved[job.id] ?? false);
                setSaved((s) => ({ ...s, [job.id]: next }));
                void saveJobAction(job.id, next);
              }}
              onApply={() => {
                void checkClosed([job.id]).then((closed) => {
                  if (!closed.includes(job.id)) void apply([job.id]);
                });
              }}
            />
          ))}
          {shouldShowMore(jobs.length, filters.limit, total, totalCapped) ? (
            <div className="flex justify-center py-3">
              <button
                type="button"
                onClick={() => startTransition(() => router.push(`${pathname}${filtersToQuery({ ...filters, limit: nextFeedLimit(filters.limit) })}`, { scroll: false }))}
                className="rounded-lg border border-input bg-white px-4 py-2 text-[12.5px] hover:bg-muted"
              >
                Show more jobs
              </button>
            </div>
          ) : null}
        </div>
      </section>
      {selected ? (
        <JobDetail
          key={selected}
          jobId={selected}
          initial={selectedJob}
          status={statuses[selected]}
          onClose={() => setSelected(null)}
          onApply={() => {
            void checkClosed([selected]).then((closed) => {
              if (!closed.includes(selected)) void apply([selected]);
            });
          }}
        />
      ) : null}
      <AllFilters key={allOpen ? JSON.stringify(filters) : "closed"} open={allOpen} onOpenChange={setAllOpen} filters={filters} onApply={(next) => (setAllOpen(false), push(next))} />
    </div>
  );
}

function FeedCardSkeleton() {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="h-[106px] animate-pulse rounded-xl border border-border bg-white px-4 py-3.5">
          <div className="flex gap-3">
            <div className="size-[46px] rounded-lg bg-muted" />
            <div className="flex-1 space-y-2 pt-1">
              <div className="h-3.5 w-2/3 rounded bg-muted" />
              <div className="h-3 w-1/3 rounded bg-muted" />
              <div className="h-3 w-1/2 rounded bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </>
  );
}


function cap(s: string) {
  return s[0].toUpperCase() + s.slice(1);
}

export function ApplyControl({ status, onApply, applicationId, full = false }: { status?: CardStatus; onApply: () => void; applicationId?: string | null; full?: boolean }) {
  const base = full ? "h-11 w-full justify-center text-[14px] md:h-10" : "h-11 px-3.5 text-[13px] md:h-8";
  if (!status || status.status === "withdrawn")
    return (
      <button
        type="button"
        onClick={(e) => (e.stopPropagation(), onApply())}
        className={`inline-flex items-center gap-1.5 rounded-lg bg-primary font-medium text-white shadow-sm transition hover:bg-[#3d2fc0] ${base}`}
      >
        <Zap className="size-3.5 fill-white" /> Apply
      </button>
    );
  if (status.status === "queued" || status.status === "applying")
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-lg border border-[#d9d4fb] bg-[#f4f2fe] font-medium text-[#3d30b8] ${base}`}>
        <Loader2 className="size-3.5 animate-spin" /> {status.status === "queued" ? "Starting…" : "Submitting…"}
      </span>
    );
  const href = status.id || applicationId ? `/applications/${status.id ?? applicationId}` : "/applications";
  return (
    <a href={href} onClick={(e) => e.stopPropagation()} className={full ? "flex justify-center" : ""}>
      <StatusPill status={status.status} />
    </a>
  );
}

function JobCard({
  job,
  active,
  saved,
  status,
  onOpen,
  onSave,
  onApply,
}: {
  job: FeedCard;
  active: boolean;
  saved: boolean;
  status?: CardStatus;
  onOpen: () => void;
  onSave: () => void;
  onApply: () => void;
}) {
  const salary = salaryText(job);
  return (
    <article
      onClick={onOpen}
      className={`group relative flex cursor-pointer flex-col gap-3 rounded-xl border bg-white px-4 py-3.5 transition hover:border-[#cfc9f5] hover:shadow-[0_2px_10px_rgba(74,59,212,0.06)] sm:flex-row sm:items-start sm:gap-4 ${
        active ? "border-[#bdb4f4] shadow-[0_2px_12px_rgba(74,59,212,0.10)]" : "border-border"
      }`}
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <CompanyLogo name={job.companyName} size={46} />
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold leading-snug [overflow-wrap:anywhere] sm:truncate">{job.title}</h3>
          <p className="mt-0.5 text-[12.5px] text-[#3f3e55] [overflow-wrap:anywhere] sm:truncate">{job.companyName}</p>
          <div className="mt-0.5 flex flex-wrap gap-x-8 gap-y-0.5 text-[12.5px] text-[#3f3e55]">
            <span className="min-w-0 [overflow-wrap:anywhere]">{locationText(job)}</span>
            {salary ? <span className="font-medium text-foreground">{salary}</span> : null}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {job.isNew ? <Tag tone="green">New</Tag> : null}
            {job.yoeMin != null ? <Tag>{job.yoeMin}+ yrs</Tag> : null}
            <Tag>{JOB_TYPE_LABEL[job.jobType]}</Tag>
            {job.postedAt ? <span suppressHydrationWarning className="text-[12px] text-muted-foreground">posted {timeAgo(job.postedAt).replace("Yesterday", "1 day ago")}</span> : null}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end sm:gap-5">
        <MatchRing score={job.score} />
        <div className="flex items-center gap-1 sm:w-[132px] sm:flex-col sm:items-end sm:gap-3">
          <button
            type="button"
            aria-label={saved ? "Remove bookmark" : "Bookmark"}
            onClick={(e) => (e.stopPropagation(), onSave())}
            className="grid size-11 shrink-0 place-items-center rounded-lg text-[#3f3e55] hover:bg-muted hover:text-primary"
          >
            <Bookmark className={`size-[17px] ${saved ? "fill-primary text-primary" : ""}`} strokeWidth={1.8} />
          </button>
          <ApplyControl status={status} onApply={onApply} applicationId={job.applicationId} />
        </div>
      </div>
    </article>
  );
}

function Dropdown({ label, active, children }: { label: string; active?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={`inline-flex h-11 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition hover:bg-muted md:h-8 ${
          active ? "border-[#bdb4f4] bg-[#f6f4ff] text-[#2f2496]" : "border-input bg-white"
        }`}
      >
        {label}
        <ChevronDown className="size-3.5 opacity-70" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 gap-0 p-1" onClick={() => setOpen(false)}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

function Choice({ active, onClick, children }: { active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[12.5px] hover:bg-muted ${active ? "font-medium text-primary" : ""}`}>
      {children}
      {active ? <span className="size-1.5 rounded-full bg-primary" /> : null}
    </button>
  );
}

const CITY_CHOICES = ["Remote", "New York", "San Francisco", "Seattle", "Austin", "Boston", "Chicago", "Dallas", "Atlanta", "Denver", "Los Angeles", "Connecticut", "New Jersey", "Texas", "California"];

function LocationDropdown({ value, onChange }: { value?: string; onChange: (value?: string) => void }) {
  const [text, setText] = useState(value ?? "");
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={`inline-flex h-11 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] hover:bg-muted md:h-8 ${value ? "border-[#bdb4f4] bg-[#f6f4ff] text-[#2f2496]" : "border-input bg-white"}`}
      >
        {value ? `Location: ${value}` : "Location"}
        <ChevronDown className="size-3.5 opacity-70" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 gap-1 p-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setOpen(false);
            onChange(text.trim() || undefined);
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="City, state…" className="h-8 w-full rounded-md border border-input px-2 text-[12.5px] outline-none focus:border-primary" />
        </form>
        <div className="max-h-56 overflow-y-auto">
          <Choice active={!value} onClick={() => (setOpen(false), setText(""), onChange(undefined))}>
            Anywhere in the US
          </Choice>
          {CITY_CHOICES.map((c) => (
            <Choice key={c} active={value === c} onClick={() => (setOpen(false), setText(c), onChange(c))}>
              {c}
            </Choice>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export { ExternalLink };
