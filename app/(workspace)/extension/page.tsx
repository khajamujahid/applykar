import { Download } from "lucide-react";

export const dynamic = "force-dynamic";

const STEPS = [
  "Tap Download below and unzip the file. You get a folder called applykar-extension.",
  "Open Chrome on your Dell or MacBook (the extension does not run on phones) and go to chrome://extensions.",
  "Turn on Developer mode (top right).",
  "Click Load unpacked and pick the inner applykar-extension folder (the one with manifest.json directly inside it).",
  "Open Applykar once in the same Chrome. It pairs by itself.",
  "Open any job posting or application page, click the Applykar icon, then Tailor & Fill. It reads the job, tailors your resume, opens the form, fills it and presses Submit when everything required is complete.",
  "If there is a captcha, you tick it. The extension never touches it; it presses Submit right after you finish it.",
  "Start Queue (in the popup) opens your captcha and Workday / SmartRecruiters jobs one by one. Workday: it signs in or creates the account with the password saved in Settings and clicks Next on each step, stopping when a step shows an error or needs your answer. After each confirmation it marks the job applied and opens the next.",
  "Updating from an older version: remove the old Applykar on chrome://extensions first, then Load unpacked with the new folder.",
];

export default function ExtensionPage() {
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-[720px] px-6 py-8">
        <h1 className="text-[24px] font-semibold tracking-tight">Install the Applykar extension</h1>
        <p className="mt-2 text-[13.5px] text-[#3f3e55]">Version 0.6.0: Tailor & Fill, Queue Mode and the form agent. It tailors your resume to the job, fills the employer form from your saved answers, and Applykar's AI agent works through multi-step forms (Workday included) and fields the rules can't fill. It types emailed verification codes from your connected Gmail, shows a badge and a notification when an application needs your captcha click (click it to jump to the captcha), presses Submit when the form is complete and saves a confirmation screenshot on the application. It never solves or clicks a captcha or the final Submit before everything is filled, and it waits for you whenever a personal answer is missing. Chrome, Edge or Brave on a computer.</p>
        <a href="/applykar-extension.zip" download className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-[#2f2496] px-4 text-[13.5px] font-medium text-white hover:bg-[#251c78]">
          <Download className="size-4" /> Download applykar-extension.zip
        </a>
        <ol className="mt-6 list-decimal space-y-2 pl-5 text-[14px]">
          {STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p className="mt-6 text-[12.5px] text-[#3f3e55]">Works on JazzHR, BambooHR, Ashby, Lever, Greenhouse, iCIMS and Workable forms. If the extension is not installed, each application has an Answer sheet with copy buttons.</p>
      </div>
    </div>
  );
}
