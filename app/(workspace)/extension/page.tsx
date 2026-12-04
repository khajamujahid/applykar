import { Download } from "lucide-react";

export const dynamic = "force-dynamic";

const STEPS = [
  "Tap Download below and unzip the file. You get a folder called applykar-extension.",
  "Open Chrome on your Dell or MacBook (the extension does not run on phones) and go to chrome://extensions.",
  "Turn on Developer mode (top right).",
  "Click Load unpacked and pick the unzipped folder.",
  "Open Applykar once in the same Chrome. It pairs by itself.",
  "Applications > Ready to finish > Finish application. The form opens already filled. You tick the captcha and press Submit.",
];

export default function ExtensionPage() {
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-[720px] px-6 py-8">
        <h1 className="text-[24px] font-semibold tracking-tight">Install the Applykar extension</h1>
        <p className="mt-2 text-[13.5px] text-[#3f3e55]">It fills the employer form from your saved answers and tailored resume. It never solves a captcha and never presses Submit. Chrome, Edge or Brave on a computer.</p>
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
