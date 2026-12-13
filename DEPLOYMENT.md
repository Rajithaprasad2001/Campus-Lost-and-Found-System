# UniTrace deployment: Vercel and Neon

## Architecture

```
Browser (phone / desktop)
   │  https://<project>.vercel.app      ← one origin for the page and the API
   ▼
Vercel project (built from the repository root, region sin1 / Singapore)
   ├─ static React build (client/dist), served by Vercel's CDN
   └─ /api/*  →  one Vercel Function (api/index.mjs = the Express app from server/)
                   │  DATABASE_URL: Neon POOLED connection (TLS)
                   ▼
Neon PostgreSQL 16 (free plan, AWS Singapore; also stores uploaded images)
```

- **Same origin, no proxy.** The page and the API are served from the same `*.vercel.app` origin, so the `clfr_session` cookie is first-party. It is not affected by third-party cookie blocking in iOS Safari or Chrome. In production the cookie is `HttpOnly; Secure; SameSite=Lax; Path=/api` (set automatically when `NODE_ENV=production`).
- **How requests are routed** (`vercel.json` at the repository root):
  - Files that exist in `client/dist` are served first.
  - `/api/(.*)` is rewritten to the function `api/index.mjs`. The function exports the compiled Express app (`server/dist/app.js`), which sees the original path such as `/api/v1/reports`.
  - Everything else is rewritten to `/index.html` (React Router).
- **Origin check.** Write requests are accepted only when the `Origin` header matches `CLIENT_URL`, or an origin listed in `CORS_ORIGINS`.
- **Trust proxy.** `TRUST_PROXY=1`: Vercel is the only proxy hop, so `req.ip` is the real client IP and each user gets their own rate limit.
- **Region.** The function runs in `sin1` (Singapore), next to the Neon database (AWS Singapore). A function far from the database would add a long round trip to every query. `vercel.json` sets it both for the project and on the function itself, so it is part of the prebuilt output and overrides the dashboard's default region (Hobby allows one region). To check a deployment, run `curl -sI $PROD_URL/api/v1/health | grep -i x-vercel-id`: the value looks like `<edge>::sin1::<id>`, where the region before the id is where the function ran.
- **Prisma.** `schema.prisma` lists `binaryTargets = ["native", "rhel-openssl-3.0.x"]`: `native` for local, Docker and CI, `rhel-openssl-3.0.x` for the Vercel runtime. `prisma generate` runs in every build, and `vercel.json` includes the generated client folder in the function bundle.
- **Health checks.**
  - `GET /api/v1/health` (alias `/api/health`): liveness, with **no database access**.
  - `GET /api/v1/health/db`: readiness, which pings the database.
  - Both return `version`, the git SHA of the deployed commit. The build writes it into `server/dist/buildInfo.js`, because a CLI deploy has no git metadata at runtime.
- **Images.** Image bytes are stored in PostgreSQL (`ReportImage.data`); a Vercel Function has no persistent disk. Uploads are held in memory only.
  - The browser downscales photos to a maximum of 1600 px.
  - The server caps each image at `MAX_IMAGE_BYTES` (1 MB) and the total at `IMAGE_STORAGE_BUDGET_MB` (500 MB of Neon's 1 GB). Past that, uploads get HTTP 507.
  - Vercel rejects request bodies over 4.5 MB with 413, well above the 1 MB image limit.
- **Local and Docker runs are unchanged.** `server/src/index.ts` (listen and graceful shutdown) and the Dockerfiles are still used locally (`docs/LOCAL_DOCKER.md`), but not on Vercel.

## Free-tier behaviour to expect
| Service | What happens |
|---|---|
| Vercel (Hobby) | Free, no card. For personal or non-commercial use. If usage caps are exceeded, the feature is paused for 30 days; a university demo is far below them. |
| Vercel Function | After a quiet period the first API request starts a new instance (cold start, roughly 1 second including the Prisma engine). Each request may run for at most 30 seconds (`maxDuration` in `vercel.json`). |
| Rate limiting | The login and claim limits are kept in memory **per function instance**, so they reset when Vercel replaces an instance and are not shared between instances. Treat them as best-effort. |
| Neon (free) | Scales to zero after 5 minutes idle and wakes automatically (adds about 0.5–2 seconds to the first query). 1 GB storage and 100 compute-hours a month. The database doesn't expire. |
| Brevo (free) | 300 emails a day, shared by every email the account sends. Registration and "resend verification" are the only emails this app sends; resend is limited to one per account per minute. |

## Neon: two connection strings
| Used by | Where it is set | Connection string |
|---|---|---|
| The running app (Vercel Function) | Vercel → `DATABASE_URL` | **Pooled**: the host contains `-pooler`. Append `&pgbouncer=true&connect_timeout=15` (it already has `?sslmode=require`). |
| `prisma migrate deploy` and the seed (CI) | GitHub → `PROD_DATABASE_URL` | **Direct** (no `-pooler`), with `&connect_timeout=15`. Migrations need a direct connection. |

In Neon: project → **Dashboard → Connect**, then switch **Connection pooling** on for the pooled string and off for the direct string.

## Environment variables

### Vercel project → Settings → Environment Variables (Production)
Mark every secret value as **Sensitive** (it can't be read back after saving).

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon **pooled** connection string (see above) (sensitive) |
| `JWT_SECRET` | At least 48 random characters (sensitive). Changing it signs everyone out. |
| `CLIENT_URL` | `https://<project>.vercel.app`, exact, with no trailing slash |
| `NODE_ENV` | `production` |
| `ALLOWED_EMAIL_DOMAINS` | `engug.ruh.ac.lk,ruh.ac.lk` |
| `TRUST_PROXY` | `1` |
| `EMAIL_PROVIDER` | `brevo`. **Required:** without an email provider, registration returns 503 in production. |
| `BREVO_API_KEY` | Brevo API key (sensitive, starts with `xkeysib-`). See "Brevo" below. |
| `EMAIL_FROM_ADDRESS` | The sender address you verified in Brevo |
| `EMAIL_FROM_NAME` | `Campus Lost and Found` |

Optional, with sensible defaults: `MAX_IMAGE_BYTES` (`1048576`), `IMAGE_STORAGE_BUDGET_MB` (`500`), `EMAIL_TIMEOUT_MS` (`10000`), `CORS_ORIGINS` (empty; list a custom domain here if you add one). Don't set `APP_VERSION` (the build sets it), `PORT`, or any `SMTP_*` variable.

Environment variables are read when a deployment is created. After changing one, redeploy (Actions → re-run the last `main` run, or Vercel → Deployments → **Redeploy**).

The server refuses to start when a required value is missing or invalid (for example `EMAIL_PROVIDER=brevo` without `BREVO_API_KEY`). On Vercel that shows up as HTTP 500 on every `/api/*` request, with the variable names in Vercel → project → **Logs**.

### Brevo (verification email)
Registration sends a verification link. If Brevo rejects the message or doesn't answer within `EMAIL_TIMEOUT_MS`, the API returns **502** with the code `EMAIL_DELIVERY_FAILED`, and the new account is deleted again, so the student can simply retry. "Resend verification email" (login page, registration page and expired-link page) sends a fresh link at most once a minute per account. Failures are logged as `[email] brevo rejected the message: status=… code=…`; the API key, recipient and message body are never logged.

1. **Create a free account** at https://www.brevo.com (no card needed).
2. **Add and verify the sender:** Brevo → **Senders, Domains & Dedicated IPs → Senders → Add a sender**. Enter the name and address to send from, then open the confirmation email and enter the code. This address is `EMAIL_FROM_ADDRESS`.
   - **Best: an address on a domain you control**, and authenticate that domain in Brevo (**Domains → Add a domain**, then add the DNS records Brevo shows: Brevo code, DKIM, DMARC). Authenticated mail is much less likely to land in spam.
   - **A Gmail address works, with a catch:** free webmail domains can't be authenticated, so Brevo rewrites the visible sender to one of its own domains (such as `@brevosend.com`). Mail still arrives, but more often in spam. Tell students to check their spam folder.
3. **Create an API key:** Brevo → **SMTP & API → API keys → Generate a new API key**. Copy it once into Vercel's `BREVO_API_KEY` (it isn't shown again). Never commit it or paste it into an issue or PR.
4. **Turn off IP blocking for API keys:** Brevo can block API calls from IP addresses it hasn't seen before (**Settings → Security → Authorised IPs**). Vercel Functions don't have fixed outbound IPs on the free plan, so IP blocking must be deactivated for API keys. Otherwise sends fail with `code=unauthorized` in Vercel's logs.
5. **Test:** after the first deploy, register with a real university address, then check Brevo → **Transactional → Logs** for the message.

A restricted key is enough: **Transactional emails: All** (sending) and **Account: Read** (only used for the manual check below). No other permissions are needed.

#### Brevo API key expiry and rotation
A Brevo API key stops working in two cases:
- **On its expiry date**, if one was set when it was created. Note the date in your calendar a few weeks ahead.
- **After 90 days without any API call.** This app only calls Brevo when someone registers or asks for a new link, so a quiet period such as a semester break can be enough to expire the key.

When the key stops working, registration fails with 502 and Vercel's logs show `[email] brevo rejected the message: status=401 code=unauthorized`.

To rotate the key (no code change or GitHub change; the key only lives in Vercel):
1. Brevo → **Settings → SMTP & API → API Keys & MCP → Generate a new API key**, with the same restrictions (Transactional emails: All, Account: Read). Copy it into your password manager.
2. Vercel → project → **Settings → Environment Variables** → edit `BREVO_API_KEY` (Production) → paste the new key → **Save**. Then Vercel → **Deployments** → the current production deployment → **⋯ → Redeploy**, because environment variables are read when a deployment is created.
3. Check it: register a test account, or use "Resend verification email" on an unverified one, then look for the message in Brevo → **Transactional → Logs**.
4. Delete the old key in Brevo (**API Keys & MCP** → the old key → **Delete**).

To check a key from your own machine without printing it, load it with `read -rsp "Brevo API key: " BREVO_API_KEY && export BREVO_API_KEY`, then call `GET https://api.brevo.com/v3/account` with the `api-key` header taken from that variable. HTTP 200 means the key works.

### Vercel project
Create the project in **your own** Vercel Hobby account, so you keep control of its environment variables. The old project `campus-lost-and-found-system` in the team `abcd-e029` is not used. Its owner should disconnect Git there (Settings → Git → **Disconnect**) or delete it, so that pushes stop creating preview builds of the `server` folder.

1. Vercel → **Add New… → Project → Import** this GitHub repository.
   - **Root Directory:** leave empty (the repository root).
   - **Framework Preset:** `Other`.
   - Leave Build Command, Output Directory and Install Command as they are. The root `vercel.json` sets them.
   - Add the environment variables from the table above before the first deploy, or right after it.
2. **Settings → Git → Disconnect.** GitHub Actions is the only deployer, so production is deployed only after the tests pass. The root `vercel.json` also sets `"git": {"deploymentEnabled": false}`.
3. **Settings → Deployment Protection:** the production URL (`PROD_URL`) must be public. Vercel Authentication on previews only is fine.
4. Note these values for the GitHub `production` environment. Never put them in an issue or PR:
   - **Team ID** (`team_…`): your team → Settings → General. This is `VERCEL_ORG_ID`.
   - **Project ID** (`prj_…`): project → Settings → General. This is `VERCEL_PROJECT_ID`.
   - **An access token:** Account Settings → Tokens, scoped to your team, with an expiry date. This is `VERCEL_TOKEN`.
   - **The production URL**, for example `https://<project>.vercel.app`. This is `PROD_URL` and also `CLIENT_URL`.

### GitHub → Settings → Environments → `production`
| Name | Type | Value |
|---|---|---|
| `PROD_DATABASE_URL` | Secret | Neon **direct** connection string (used by `prisma migrate deploy` and the seed) |
| `VERCEL_TOKEN` | Secret | Vercel access token (see "Vercel project" above) |
| `VERCEL_ORG_ID` | Secret | Your Vercel Team ID (`team_…`) |
| `VERCEL_PROJECT_ID` | Secret | The project's ID (`prj_…`) |
| `DEMO_ADMIN_EMAIL`, `DEMO_ADMIN_PASSWORD` | Secret (optional) | Creates the first admin on the next deploy. **Delete both after the first successful deploy**, because the seed resets that admin's password on every deploy while they are set. |
| `PROD_URL` | Variable | `https://<project>.vercel.app` |

Local development needs none of these. See `server/.env.example`, `client/.env.example` and `docs/LOCAL_DOCKER.md`. Never commit a `.env` file; `.gitignore` already excludes them, and `.vercel/` too.

## CI/CD (`.github/workflows/ci-cd.yml`)
- **`test`** runs on every push and PR to `main`:
  1. Postgres 16 service, `npm ci`, then lint (TypeScript type check) for server and client.
  2. `prisma migrate deploy` on the CI database, then all tests, then both builds.
  3. API smoke test.
- **`deploy`** runs only on a push to `main`, after `test` passes. Deploys never run in parallel.
  1. Check that all secrets and variables exist.
  2. **`prisma migrate deploy` on Neon (direct URL), before the new version goes live.** Migrations are additive, so the running version keeps working.
  3. Seed the reference data (categories and locations). This is safe to repeat.
  4. `vercel pull` and `vercel build --prod` on the runner: installs, runs `prisma generate`, builds the server and client, and writes the commit SHA into the build.
  5. `vercel deploy --prebuilt --prod`: uploads exactly what was built and makes it the production deployment.
  6. Smoke-test `PROD_URL/api/v1/health/db`. It must report `database: connected` and the new SHA.

## Redeploy
- **Normal:** merge a PR into `main`.
- **Same commit again** (for example after changing an environment variable): Actions → the last `main` run of *UniTrace CI/CD* → **Re-run all jobs**. Or Vercel → Deployments → the current production deployment → **Redeploy**.

## Roll back
- **App (frontend and API together):** Vercel → project → **Deployments**, pick the previous production deployment → **Instant Rollback**.
- **Database:** migrations only add columns or indexes, so an older version runs fine on the newer schema. You don't need to roll back migrations. To recover from bad data, Neon's free plan can restore to a point within the last 6 hours (Branches → Restore).

## Troubleshooting
- **Every `/api/*` request returns 500:** open Vercel → project → **Logs**.
  - `Invalid environment` / a list of variable names: a required variable is missing or invalid. Fix it, then redeploy.
  - `Query engine library for current platform "rhel-openssl-3.0.x" could not be found`: the Prisma engine wasn't bundled. Check `binaryTargets` in `schema.prisma` and `includeFiles` in `vercel.json`.
  - `prepared statement "s0" already exists`: the pooled `DATABASE_URL` is missing `pgbouncer=true`.
- **The deploy job fails at "Check deployment configuration":** a secret or variable from the tables above is missing.
- **The smoke test shows the old SHA:** the deployment didn't become production. Check the "Deploy to Vercel" step output and Vercel → Deployments.
- **The smoke test or the site gets a redirect to vercel.com/login:** Deployment Protection covers production. Set it to previews only.
- **Login works but every write returns 403 "Request origin not allowed":** `CLIENT_URL` doesn't exactly match the URL in the browser.
- **Everyone gets "Too many requests" together:** `TRUST_PROXY` isn't `1`, so every request looks like it comes from the same IP.
- **Registration returns 503:** no email provider is set. Set `EMAIL_PROVIDER=brevo` and the Brevo variables, then redeploy.
- **Registration returns 502 "could not send the verification email":** Brevo refused or timed out. Vercel's logs show `[email] brevo …` with the HTTP status and Brevo's error code:
  - `status=401 code=unauthorized`: the API key is wrong or expired (its expiry date, or 90 days unused; see "Brevo API key expiry and rotation"), or Brevo's IP blocking is on (Brevo step 4).
  - `status=400`: the sender isn't verified in Brevo, or `EMAIL_FROM_ADDRESS` doesn't match it.
  - `timeout`: Brevo didn't answer in time; retry, or check https://status.brevo.com.
- **Verification emails go to spam:** use a sender on your own authenticated domain (Brevo step 2).
- **Uploads return 507:** the image budget is used up. Raise `IMAGE_STORAGE_BUDGET_MB` carefully (Neon free is 1 GB in total).
- **Uploads return 413:** the request was over Vercel's 4.5 MB body limit. The client shrinks photos first, so this only happens with modified clients.
