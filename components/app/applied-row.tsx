"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import { submitNowAction } from "@/app/actions";

/** Table row that opens the full-screen application page (inner links/buttons keep their own behaviour). */
export function AppliedRowLink({ href, children }: { href: string; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <tr
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a,button")) return;
        router.push(href);
      }}
      className="cursor-pointer border-b border-border last:border-0 hover:bg-[#fbfaff]"
    >
      {children}
    </tr>
  );
}

/** Search by company or job title; updates ?q= after a short pause (server filters all applications). */
export function AppliedSearch({ initial }: { initial: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [value, setValue] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <label className="relative block w-full max-w-[320px]">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        aria-label="Search applications by company or job title"
        placeholder="Search company or job title"
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            const sp = new URLSearchParams(params.toString());
            if (next.trim()) sp.set("q", next.trim());
            else sp.delete("q");
            const qs = sp.toString();
            router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
          }, 250);
        }}
        className="h-9 w-full rounded-lg border border-border bg-white pl-9 pr-3 text-[13px] outline-none focus:border-primary"
      />
    </label>
  );
}

/** Keeps statuses live while an application is queued or submitting. */
export function LiveRefresh({ everyMs = 3000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(id);
  }, [router, everyMs]);
  return null;
}

/** Submit a filled application now (or retry a failed one); shows Submitting right away. */
export function SubmitNowButton({ id, label = "Submit now", className = "" }: { id: string; label?: string; className?: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await submitNowAction(id);
          router.refresh();
        })
      }
      className={`inline-flex h-11 items-center gap-1.5 rounded-md bg-primary px-3 text-[13px] font-medium text-white disabled:opacity-70 md:h-7 md:px-2.5 md:text-[12px] ${className}`}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {pending ? "Submitting…" : label}
    </button>
  );
}
