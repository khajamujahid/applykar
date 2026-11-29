import { expect, test } from "@playwright/test";

// Runs against a Vercel preview (PREVIEW_URL) whose DB is the throwaway E2E branch seeded by /workspace/applykar-resume/devtools/_e2e_seed.mjs (run from repo root).
const token = process.env.E2E_TOKEN ?? "";

test.beforeEach(async ({ page }) => {
  await page.goto(`/api/test/session?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL(/\/feed|\/onboarding|\/applications/);
});

test("applications: tabs, search, tailored link, no View proof, captcha Open & finish", async ({ page }) => {
  await page.goto("/applications");
  await expect(page.getByText("Captcha Corp").first()).toBeVisible();
  await expect(page.getByText("View proof")).toHaveCount(0);
  // Captcha row offers Open & finish.
  await expect(page.getByRole("link", { name: /Open & finish/ }).first()).toBeVisible();
  // Tailored resume link on the row that has one, and it opens the resume tab.
  const tailored = page.getByRole("link", { name: "Tailored resume" }).first();
  await expect(tailored).toBeVisible();
  await tailored.click();
  await expect(page).toHaveURL(/tab=resume/);
  await expect(page.getByRole("link", { name: /download/i }).first()).toBeVisible();
  // Search (server-side, debounced).
  await page.goto("/applications");
  const box = page.getByPlaceholder(/search/i);
  await box.fill("searchable");
  await expect(page).toHaveURL(/q=searchable/, { timeout: 5_000 });
  await expect(page.getByText("Searchable Labs").first()).toBeVisible();
  await expect(page.getByText("Captcha Corp")).toHaveCount(0);
  await box.fill("PLATFORM");
  await expect(page.getByText("Applied Inc").first()).toBeVisible();
  // Tabs keep the query.
  await page.goto("/applications?q=engineer");
  await page.getByRole("link", { name: /^Failed/ }).first().click();
  await expect(page).toHaveURL(/status=failed/);
  await expect(page).toHaveURL(/q=engineer/);
  await expect(page.getByText("Failure LLC").first()).toBeVisible();
  await expect(page.getByText("Applied Inc")).toHaveCount(0);
  await page.getByRole("link", { name: /^Needs info/ }).first().click();
  await expect(page.getByText("Captcha Corp").first()).toBeVisible();
  await expect(page.getByText("Failure LLC")).toHaveCount(0);
  await page.screenshot({ path: "/workspace/applykar-proofs/ui/applications-needs-info.png", fullPage: true });
});
