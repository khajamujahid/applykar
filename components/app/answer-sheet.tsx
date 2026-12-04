"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, Download, Puzzle } from "lucide-react";
import { OpenFinishLink } from "@/components/app/bits";

type QA = { question: string; answer: string };

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy answer"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-[#2f2496] hover:bg-muted"
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

function useExtension() {
  const [state, setState] = useState<"checking" | "missing" | "unpaired" | "ready">("checking");
  useEffect(() => {
    let n = 0;
    const read = () => {
      const root = document.documentElement;
      if (root.dataset.applykarExt) setState(root.dataset.applykarPaired === "1" ? "ready" : "unpaired");
      else if (n > 6) setState("missing");
    };
    read();
    const t = window.setInterval(() => {
      n++;
      read();
      if (n > 40) window.clearInterval(t);
    }, 700);
    return () => window.clearInterval(t);
  }, []);
  return state;
}

export function ExtensionStatus({ finishUrl, appId }: { finishUrl: string; appId: string }) {
  const state = useExtension();
  if (state === "checking") return null;
  if (state === "missing") {
    return (
      <div className="rounded-lg border border-[#f0d9a6] bg-[#fff8eb] p-4 text-[13px]">
        <p className="flex items-center gap-2 font-semibold">
          <Puzzle className="size-4" /> Install the Applykar extension to skip the typing
        </p>
        <p className="mt-1 text-[12.5px] text-[#3f3e55]">Without it the employer form opens empty. Use the answer sheet below, or install it once (2 minutes) and Finish fills the form for you.</p>
        <Link href="/extension" className="mt-2 inline-block font-medium text-[#2f2496] underline">
          Install the Applykar extension
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#c9e7d4] bg-[#f1faf4] p-4 text-[13px]">
      <p className="font-medium text-[#1f7a45]">{state === "ready" ? "Extension is on and paired." : "Extension found. Pairing…"} Finish fills the form; you tick the captcha and press Submit.</p>
      <OpenFinishLink href={finishUrl} appId={appId} />
    </div>
  );
}

export function AnswerSheet({
  appId,
  answers,
  fallback,
  resumeAvailable,
  coverLetter,
  finishUrl,
}: {
  appId: string;
  answers: QA[];
  fallback: QA[];
  resumeAvailable: boolean;
  coverLetter: string;
  finishUrl: string;
}) {
  const rows = answers.length ? answers : fallback;
  return (
    <section className="mt-5 space-y-4">
      <ExtensionStatus finishUrl={finishUrl} appId={appId} />
      <div className="rounded-xl border border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold">Answer sheet</h3>
          <div className="flex flex-wrap gap-2">
            {resumeAvailable ? (
              <a href={`/api/applications/${appId}/resume?download=1`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-input px-3 text-[13px] font-medium text-[#2f2496] hover:bg-muted">
                <Download className="size-4" /> Tailored resume (PDF)
              </a>
            ) : null}
            <a href={`/api/applications/${appId}/cover-letter`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-input px-3 text-[13px] font-medium text-[#2f2496] hover:bg-muted">
              <Download className="size-4" /> Cover letter
            </a>
          </div>
        </div>
        <p className="mt-1 text-[12.5px] text-[#3f3e55]">
          {answers.length ? "The answers Applykar entered on this form." : "Applykar did not get far enough to record this form's questions, so these are your saved profile answers."} Copy any answer into the employer form.
        </p>
        <dl className="mt-3 divide-y divide-border text-[13px]">
          {rows.map((a, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-3 py-2">
              <dt className="text-[#3f3e55]">{a.question}</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">{a.answer}</dd>
              <CopyButton text={a.answer} />
            </div>
          ))}
          {rows.length === 0 ? <p className="py-2 text-muted-foreground">No saved answers yet.</p> : null}
        </dl>
        <details className="mt-4">
          <summary className="cursor-pointer text-[13px] font-medium text-[#2f2496]">Cover letter text</summary>
          <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-muted p-3 text-[12.5px]">{coverLetter}</pre>
          <div className="mt-2">
            <CopyButton text={coverLetter} />
          </div>
        </details>
      </div>
    </section>
  );
}
