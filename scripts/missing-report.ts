/** Prints the top recurring missing questions (last 14 days, skipped / needs info) for the active profile. No secrets. */
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

(async () => {
  const { getSettings } = await import("../lib/apply/pipeline");
  const { getAnswers } = await import("../lib/services/profiles");
  const { topMissingQuestions } = await import("../lib/services/missing-report");
  const settings = await getSettings();
  const profileId = settings?.activeProfileId;
  if (!profileId) throw new Error("No active profile");
  const answers = await getAnswers(profileId);
  const rows = await topMissingQuestions(profileId, answers, Number(process.argv[2] || 14), Number(process.argv[3] || 20));
  for (const r of rows) console.log(`${String(r.count).padStart(3)}  ${r.answered ? "[saved] " : ""}${r.question}${r.key ? `  (${r.key})` : ""}`);
  process.exit(0);
})();
