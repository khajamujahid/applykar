/**
 * Sets the app's base resume (profiles.resume_text) from data/base-resume/khaja-reference.txt, the text of Khaja's
 * reference resume PDF (data/base-resume/khaja-reference.pdf). Never touches the uploaded resume file.
 * Usage: PROFILE=<profile id> npx tsx scripts/set-base-resume.ts
 */
import { config } from "dotenv";
config({ path: ".env.local" });
process.env.DB_WS = "1";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import { parseResumeText } from "@/lib/resume/parse-text";

async function main() {
  const id = process.env.PROFILE;
  if (!id) throw new Error("PROFILE required");
  const text = readFileSync("data/base-resume/khaja-reference.txt", "utf8");
  if (!parseResumeText(text)) throw new Error("reference text does not parse");
  const before = (await getDb().select({ t: profiles.resumeText, d: profiles.resumeData }).from(profiles).where(eq(profiles.id, id)))[0];
  if (before?.d) throw new Error("profile has structured resumeData; not overwriting");
  await getDb().update(profiles).set({ resumeText: text }).where(eq(profiles.id, id));
  console.log("updated", id, "old length", before?.t?.length, "new length", text.length);
  process.exit(0);
}
main();
