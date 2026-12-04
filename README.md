# Applykar

Personal job search for one owner. It ingests public career-page JSON from Greenhouse, Lever, Ashby, SmartRecruiters, and Workable, scores roles against a profile, and can submit Greenhouse, Lever, and Ashby applications from saved answers only.

LinkedIn and Indeed are not ingested and are not submitted by the server. The Chrome extension can save a page you already have open and autofill it. You submit that page yourself.

## Local setup

```bash
pnpm install
cp .env.example .env.local
pnpm db:migrate
pnpm db:seed
pnpm ingest -- --slugs=netlify,figma,sonarsource,notion,huggingface --limit=8
pnpm dev
```

The app listens on [http://127.0.0.1:4317](http://127.0.0.1:4317).

Sign-in is Google OAuth, limited to `ALLOWED_EMAILS`. There is no public sign-up.

## Environment

| Name | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres with pgvector. Use Neon’s pooled URL on Vercel. |
| `AUTH_SECRET` | yes | Auth.js session secret. |
| `AUTH_URL` | yes | Public origin, including the extension and Google redirects. |
| `AUTH_GOOGLE_ID` | yes, to sign in | Google OAuth client id. |
| `AUTH_GOOGLE_SECRET` | yes, to sign in | Google OAuth client secret. |
| `ALLOWED_EMAILS` | yes | Comma-separated Google accounts that may sign in. |
| `MCP_BEARER_TOKEN` | for MCP | Bearer token for `POST /api/mcp`. |
| `CRON_SECRET` | for cron | Vercel Cron sends `Authorization: Bearer`. |
| `APPLY_SUBMIT` | worker | `1` submits forms. `0` fills them and stops. |
| `APPLY_CONCURRENCY` | worker | Parallel browser contexts. Default 3. |
| `INBOX_DOMAIN` | optional | Profile addresses become `{name}@domain`. |
| `INBOX_WEBHOOK_SECRET` | optional | `POST /api/inbox/webhook`. |
| `INBOX_IMAP_HOST` `INBOX_IMAP_USER` `INBOX_IMAP_PASSWORD` | optional | Generic IMAP poll. |
| `OPENAI_API_KEY` | optional | Embeddings and gap-fill enrichment. Set `LLM_ENRICH=true` to allow the model pass. |
| `ADZUNA_APP_ID` `ADZUNA_APP_KEY` `USAJOBS_API_KEY` `JSEARCH_API_KEY` | optional | Extra public job sources. |

Google redirect URIs:

- `{AUTH_URL}/api/auth/callback/google`
- `{AUTH_URL}/api/auth/callback/gmail` if you connect Gmail (`gmail.readonly`)

Gmail is read-only. Applykar uses it for confirmations, codes, interview mail, and rejections.

## Companies

Boards live in `data/companies.json` as `{ "name", "slug", "source" }`. `source` is `greenhouse`, `lever`, `ashby`, `smartrecruiters`, or `workable`. Add a row and run `pnpm db:seed`.

## Apply worker

Vercel cannot run the browser. GitHub Actions runs `pnpm apply:worker -- --once` every 10 minutes (`.github/workflows/apply-worker.yml`) on the free public-runner minutes. The workflow needs a repository secret named `DATABASE_URL` (the same Neon pooled URL as the Vercel project). Until that secret exists, the scheduled run logs the gap and does not submit. `APPLY_SUBMIT=1` submits. Set it to `0` to fill forms and stop.

You can also run it on any machine with Playwright:

```bash
pnpm exec playwright install chromium
pnpm apply:worker
```

The worker claims queued Greenhouse, Lever, and Ashby items, fills known questions from saved answers and the owner name and email, uploads the resume text, reads a verification code from the inbox when the form asks, screenshots the result, and stores the confirmation as proof. A required question with no saved answer is left blank and the application is not submitted. It does not invent answers, and it does not click submit when a CAPTCHA is on the page. It does not submit on LinkedIn or Indeed.

`pnpm exec tsx scripts/apply-dry-run.ts` fills one live Greenhouse, Lever, and Ashby posting and does not submit. Proof screenshots land in `data/proofs/`.

## Chrome extension

1. `pnpm extension:zip`
2. Chrome → `chrome://extensions` → Developer mode → Load unpacked.
3. Choose the `extension` folder, or unzip `extension/applykar-extension.zip` and choose that folder.
4. In Applykar Settings, create a pairing token.
5. Open the extension popup, set the app URL (`http://127.0.0.1:4317` locally), paste the token, and pair.

On a job posting the page shows **Apply with Applykar** and **Autofill this page**.

- Apply sends the URL, title, company, location, and description to `POST /api/extension/capture`.
- Greenhouse, Lever, and Ashby are queued for the worker. A toast reports that.
- Every other site, including LinkedIn and Indeed, is only saved. Autofill writes saved answers into the open form and leaves unknown fields blank. You click submit.

The popup shows the pairing state, the active profile, and recent applications.

### Finish a captcha job (v0.3)

The bot fills the form in its own browser, which closes at the captcha. **Finish application** opens the employer form in your browser with `#applykar=<application id>` (a hash, never sent to the employer). The extension keeps that id for the tab, loads `GET /api/extension/finish/:id` (stored answers, tailored resume, cover letter; token-protected) and `/resume` (PDF), and fills the form: text, selects, radios, checkboxes, custom dropdowns, yes/no buttons and the resume upload. It never touches the captcha, password fields or Submit. A banner says "Filled by Applykar — tick the captcha and press Submit." After you submit, the confirmation page is detected and `POST /api/extension/finish/:id/applied` marks it applied, or press **Mark as applied**. The site pairs the extension automatically (the bridge only runs on Applykar's own origins). Without the extension, each application has an **Answer sheet** tab (copy buttons, resume and cover letter downloads) and `/extension` has the install steps.

## MCP

Point a client at `POST {AUTH_URL}/api/mcp` with header `Authorization: Bearer $MCP_BEARER_TOKEN` and `Accept: application/json, text/event-stream`.

Tools: `search_jobs`, `get_job`, `list_saved`, `save_job`, `hide_job`, `queue_application`, `list_applications`, `update_application_status`, `get_profile`, `update_profile_answers`, `list_profiles`, `set_active_profile`, `get_verification_code`, `trigger_ingest`.

The server lets an AI client operate this account. It does not call other job products.

## Deploy

```bash
pnpm db:migrate   # against the Neon DATABASE_URL
```

Set the env vars above in the Vercel project. Ingestion cron hits `/api/cron/ingest` once a day at 11:00 UTC, which is the Hobby limit. On Pro, change `vercel.json` to `0 */6 * * *`. Submitting applications is the GitHub Actions worker, not a Vercel function. IMAP stays off until `INBOX_IMAP_HOST`, `INBOX_IMAP_USER`, and `INBOX_IMAP_PASSWORD` are set. `imapflow` is a dependency.

## Tests

```bash
pnpm test
pnpm test:e2e
```

## Operations (live)

- **Site:** https://applykar-khajamujahids-projects.vercel.app (Vercel project `applykar`, team `khajamujahids-projects`).
- **Source of truth:** `github.com/khajamujahid/applykar` (`main`). Redeploy production after a push with the Vercel MCP
  `create_deployment` using `gitSource: { type: "github", org: "khajamujahid", repo: "applykar", ref: "main" }`, `target: "production"`.
  (The Vercel project is not Git-linked, so pushes do not auto-deploy; connect the repo under Project → Settings → Git to enable that.)
- **Background jobs:** `github.com/khajamujahid/applykar-worker` Actions:
  - `ingest.yml` hourly at :05 — `pnpm ingest:mass`: re-polls every US-hiring board older than 50 min first (freshness), then the long tail
    of `data/boards.tsv.gz` (~73k public ATS boards: Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Workday, iCIMS, Recruitee,
    BambooHR, Breezy, Rippling, JazzHR). US jobs only, 500-char snippets, closed jobs marked stale and pruned after 3 days, dedupe, vacuum,
    storage guard for Neon's 1 GB free branch: at most 600k live job rows (and 950 MB on disk), only jobs posted in the last
    7 days are kept (older postings are pruned every run and never stored); over budget it compacts, tightens retention to 3 days, then refreshes hiring
    boards only. A quarter of every batch goes to never-synced boards so new discoveries start polling within the hour.
  - `apply-worker.yml` at :12 and :24 (inside the ingest window so Neon is already awake) — processes the Apply-20 queue with Playwright.
    Never guesses: required questions without a saved answer are flagged, not submitted.
  - `smoke.yml` — signed-in smoke test against a Neon test branch (needs a `SMOKE_DATABASE_URL` secret).
- **Mail:** Settings → Connect Gmail (read-only). While a form waits for a code/link the worker calls `POST /api/worker/inbox-sync`
  (Bearer `WORKER_SECRET`) to pull fresh mail, then reads the code/link from the inbox table.
- **MCP:** `POST /api/mcp` with `Authorization: Bearer <MCP_BEARER_TOKEN>` (token shown in Settings to the signed-in owner).
  - `discover.yml` daily at 06:40 UTC (01:40 ET) — `pnpm discover`: finds boards that aren't in `companies` yet and adds the
    ones that answer on the ATS's public API (new boards are polled by the next hourly ingest). Paths: board links inside
    ingested postings, public board lists on GitHub (curated + repository/code search, re-read when they change), the
    Common Crawl URL index (newest crawl + two older ones in rotation), Workable's public US job search (companies hiring
    now), and every known company name tried as a slug on the other ATS (~200k checks/day, rotating). Rejects are
    remembered for 30 days; each run is logged in `discovery_runs` and in the Actions run summary. It stops adding boards
    if the database is above 950 MB; the ingest's job-row guard (above) is unchanged.
