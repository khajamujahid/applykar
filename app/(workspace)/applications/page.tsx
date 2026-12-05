import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { AppliedRowLink, AppliedSearch, LiveRefresh, SubmitNowButton } from "@/components/app/applied-row";
import { CompanyLogo, OpenFinishLink, StatusPill, timeAgo } from "@/components/app/bits";
import { needsCaptchaLabel } from "@/lib/apply/challenge";
import { currentProfile } from "@/lib/current";
import type { ApplicationStatus } from "@/lib/domain";
import { listApplied } from "@/lib/services/applied";

export const dynamic = "force-dynamic";

const TABS: { key: string; label: string; statuses?: ApplicationStatus[]; captcha?: boolean }[] = [
  { key: "all", label: "All" },
  { key: "applied", label: "Applied", statuses: ["applied", "assessment", "interview"] },
  { key: "applying", label: "Applying", statuses: ["queued", "applying", "ready_for_review"] },
  { key: "captcha", label: "Needs you: captcha", statuses: ["needs_info"], captcha: true },
  { key: "needs_info", label: "Needs info", statuses: ["needs_info"], captcha: false },
  { key: "failed", label: "Failed", statuses: ["failed"] },
  { key: "skipped", label: "Skipped", statuses: ["skipped"] },
];

/** Exact time in his zone (America/New_York), e.g. "Dec 1, 2026, 9:42 AM ET". */
function exactTime(iso: string): string {
  return `${new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} ET`;
}

function ResumeLinks({ id, compact = false }: { id: string; compact?: boolean }) {
  const cls = `${compact ? "" : "inline-flex min-h-11 items-center "}text-[12.5px] font-medium text-[#2f2496] hover:underline`;
  return (
    <span className="inline-flex items-center gap-2">
      <a href={`/api/applications/${id}/resume`} target="_blank" rel="noreferrer" className={cls}>
        View PDF
      </a>
      <span className="text-muted-foreground">·</span>
      <a href={`/api/applications/${id}/resume?download=1`} className={cls}>
        Download
      </a>
    </span>
  );
}

export default async function AppliedPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const { status = "all", q = "" } = await searchParams;
  const { profile } = await currentProfile();
  const [all, found] = await Promise.all([listApplied(profile.id), q.trim() ? listApplied(profile.id, q) : null]);
  const rows = all;
  const count = (s: ApplicationStatus[]) => rows.filter((r) => s.includes(r.status)).length;
  const captchaRows = rows.filter((r) => r.status === "needs_info" && needsCaptchaLabel(r.missing)).length;
  const stats = [
    { label: "Applied", value: count(["applied", "assessment", "interview"]) },
    { label: "Applying", value: count(["queued", "applying", "ready_for_review"]) },
    { label: "Needs you: captcha", value: captchaRows },
    { label: "Needs info", value: count(["needs_info"]) - captchaRows },
    { label: "Skipped", value: count(["skipped"]) },
  ];
  const finishList = rows.filter((r) => r.status === "needs_info" && needsCaptchaLabel(r.missing));
  const tab = TABS.find((t) => t.key === status) ?? TABS[0];
  const pool = found ?? rows;
  const visible = tab.statuses
    ? pool.filter((r) => tab.statuses!.includes(r.status) && (tab.captcha === undefined || tab.captcha === needsCaptchaLabel(r.missing)))
    : pool.filter((r) => r.status !== "withdrawn");
  const active = rows.some((r) => r.status === "queued" || r.status === "applying");
  const tabHref = (key: string) => {
    const params = new URLSearchParams();
    if (key !== "all") params.set("status", key);
    if (q.trim()) params.set("q", q.trim());
    const qs = params.toString();
    return qs ? `/applications?${qs}` : "/applications";
  };
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-[1180px] px-4 py-6 sm:px-6">
        {active ? <LiveRefresh /> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[24px] font-semibold tracking-tight">Applications</h1>
          <AppliedSearch initial={q} />
        </div>
        <div className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-5">
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl border border-border bg-white px-5 py-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <p className="text-[13px] text-[#3f3e55]">{s.label}</p>
              <p className="mt-1 text-[28px] font-semibold leading-none">{s.value}</p>
            </div>
          ))}
        </div>
        {finishList.length ? (
          <section id="ready-to-finish" className="mt-6 rounded-xl border border-[#f0d9a6] bg-[#fff8eb] p-4">
            <h2 className="flex items-center gap-2 text-[16px] font-semibold">
              Ready to finish
              <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-[#d89614] px-2 py-0.5 text-[12px] font-semibold text-white">{finishList.length}</span>
            </h2>
            <p className="mt-1 text-[12.5px] text-[#3f3e55]">Filled with your answers and tailored resume. A captcha stopped the submit, and Applykar never bypasses captchas: tap Finish application, tick the captcha and submit.</p>
            <ul className="mt-3 space-y-2">
              {finishList.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 rounded-lg border border-[#f0d9a6] bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                  <Link href={`/applications/${r.id}?tab=details`} className="flex min-w-0 items-center gap-3">
                    <CompanyLogo name={r.companyName} size={36} />
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold">{r.title}</span>
                      <span className="block truncate text-[12.5px] text-[#3f3e55]">
                        {r.companyName}
                        {r.ats ? ` · ${r.ats}` : ""} · {timeAgo(r.updatedAt)}
                      </span>
                    </span>
                  </Link>
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {r.hasTailored ? <ResumeLinks id={r.id} /> : null}
                    <Link href={`/applications/${r.id}?tab=sheet`} className="inline-flex min-h-11 items-center text-[12.5px] font-medium text-[#2f2496] hover:underline">Answer sheet</Link>
                    <OpenFinishLink href={r.formUrl} appId={r.id} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <nav className="mt-6 flex flex-wrap gap-x-1 border-b border-border">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={tabHref(t.key)}
              className={`-mb-px shrink-0 border-b-2 px-3 py-2.5 text-[13.5px] ${t.key === tab.key ? "border-primary font-medium text-[#2f2496]" : "border-transparent text-[#3f3e55] hover:text-foreground"}`}
            >
              {t.label}
              {t.key === "captcha" && finishList.length ? <span className="ml-1.5 rounded-full bg-[#d89614] px-1.5 py-0.5 text-[11px] font-semibold text-white">{finishList.length}</span> : null}
            </Link>
          ))}
        </nav>
        <ul className="mt-4 space-y-3 md:hidden">
          {visible.length === 0 ? (
            <li className="rounded-xl border border-border px-4 py-12 text-center text-muted-foreground">
              {q.trim() ? `No applications match "${q.trim()}".` : "Nothing here yet. Press Apply on any job and it shows up here with its status."}
            </li>
          ) : null}
          {visible.map((r) => (
            <li key={r.id} className="rounded-xl border border-border bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <Link href={`/applications/${r.id}`} className="flex items-start gap-3">
                <CompanyLogo name={r.companyName} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="text-[14.5px] font-semibold leading-snug [overflow-wrap:anywhere]">{r.title}</p>
                  <p className="mt-0.5 text-[12.5px] text-[#3f3e55] [overflow-wrap:anywhere]">{r.companyName}</p>
                  <p className="mt-1 text-[12px] text-[#2b2a3d]">
                    {exactTime(r.appliedAt ?? r.createdAt)} · {timeAgo(r.appliedAt ?? r.createdAt)}
                    {r.ats ? ` · ${r.ats}` : ""}
                  </p>
                </div>
              </Link>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusPill status={r.status} missing={r.missing} />
                {needsCaptchaLabel(r.missing) ? (
                  <>
                    <Link href={`/applications/${r.id}?tab=sheet`} className="inline-flex min-h-11 items-center text-[12.5px] font-medium text-[#2f2496] hover:underline">Answer sheet</Link>
                    <OpenFinishLink href={r.formUrl} appId={r.id} />
                  </>
                ) : r.status === "needs_info" && r.missing.length ? (
                  <Link href={`/applications/${r.id}?tab=details`} className="inline-flex min-h-11 items-center text-[13px] font-medium text-[#2f2496] hover:underline">
                    Answer {r.missing.length} question{r.missing.length > 1 ? "s" : ""}
                  </Link>
                ) : null}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                {r.status === "ready_for_review" || r.status === "failed" ? <SubmitNowButton id={r.id} label={r.status === "failed" ? "Retry" : "Submit now"} /> : null}
                {r.hasTailored ? (
                  <ResumeLinks id={r.id} />
                ) : (
                  <span className="inline-flex min-h-11 items-center text-[12.5px] text-muted-foreground">{r.status === "queued" || r.status === "applying" ? "Tailoring…" : "—"}</span>
                )}
                {needsCaptchaLabel(r.missing) ? (
                  <OpenFinishLink href={r.formUrl} appId={r.id} compact />
                ) : (
                  <a href={r.sourceUrl || r.applyUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-medium text-[#2f2496] hover:underline">
                    <ExternalLink className="size-3.5" /> Original job link
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-4 hidden overflow-hidden rounded-xl border border-border md:block">
          <table className="w-full text-[13px]">
            <thead className="bg-[#fbfbfd] text-left text-[12.5px] text-[#3f3e55]">
              <tr className="border-b border-border">
                <th className="px-4 py-2.5 font-medium">Company &amp; Job</th>
                <th className="px-4 py-2.5 font-medium">ATS</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Tailored resume</th>
                <th className="px-4 py-2.5 font-medium">Job link</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                    {q.trim() ? `No applications match "${q.trim()}".` : "Nothing here yet. Press Apply on any job and it shows up here with its status."}
                  </td>
                </tr>
              ) : null}
              {visible.map((r) => (
                <AppliedRowLink key={r.id} href={`/applications/${r.id}`}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <CompanyLogo name={r.companyName} size={40} />
                      <div className="min-w-0">
                        <p className="truncate text-[14.5px] font-semibold">{r.title}</p>
                        <p className="truncate text-[12.5px] text-[#3f3e55]">{r.companyName}</p>
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[#2b2a3d]">{r.ats ?? "—"}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-[#2b2a3d]" title={timeAgo(r.appliedAt ?? r.createdAt)}>
                    {exactTime(r.appliedAt ?? r.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="inline-flex items-center gap-3">
                      <StatusPill status={r.status} missing={r.missing} />
                      {needsCaptchaLabel(r.missing) ? (
                        <OpenFinishLink href={r.formUrl} appId={r.id} compact />
                      ) : r.status === "needs_info" && r.missing.length ? (
                        <Link href={`/applications/${r.id}?tab=details`} className="text-[12.5px] font-medium text-[#2f2496] hover:underline">
                          Answer {r.missing.length} question{r.missing.length > 1 ? "s" : ""}
                        </Link>
                      ) : null}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="inline-flex items-center gap-3">
                      {r.status === "ready_for_review" || r.status === "failed" ? <SubmitNowButton id={r.id} label={r.status === "failed" ? "Retry" : "Submit now"} /> : null}
                      {r.hasTailored ? (
                        <ResumeLinks id={r.id} compact />
                      ) : (
                        <span className="text-[12.5px] text-muted-foreground">{r.status === "queued" || r.status === "applying" ? "Tailoring…" : "—"}</span>
                      )}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {needsCaptchaLabel(r.missing) ? (
                      <OpenFinishLink href={r.formUrl} appId={r.id} compact />
                    ) : (
                      <a href={r.sourceUrl || r.applyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#2f2496] hover:underline">
                        <ExternalLink className="size-3.5" /> Original job link
                      </a>
                    )}
                  </td>
                </AppliedRowLink>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
