import { config as loadEnv } from "dotenv";
import { defineConfig, devices } from "@playwright/test";

loadEnv({ path: ".env.local" });

const port = 4317;
const preview = process.env.PREVIEW_URL;
const baseURL = preview || `http://localhost:${port}`;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  timeout: 60_000,
  use: { ...devices["Desktop Chrome"], baseURL, trace: "retain-on-failure" },
  webServer: preview ? undefined : {
    command: "pnpm dev --port 4317",
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      ...process.env,
      E2E_AUTH: "1",
      PORT: String(port),
    },
  },
});
