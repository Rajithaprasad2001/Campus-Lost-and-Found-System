# UniTrace deployment: Vercel, Render and Neon

## Architecture

```
Browser (phone / desktop)
   │  https://<project>.vercel.app      ← the only origin the browser talks to
   ▼
Vercel (static React build)
   │  rewrite: /api/*  →  https://<service>.onrender.com/api/*
   ▼
Render free web service (Docker image ghcr.io/krishan252/campus-lost-and-found-system-api:sha-<commit>)
   │  DATABASE_URL (TLS)
   ▼
Neon PostgreSQL 16 (free plan; also stores uploaded images)
```

- **Same-origin cookie.** The browser only sees `*.vercel.app`, so the `clfr_session` cookie is first-party. It is not affected by third-party cookie blocking in iOS Safari or Chrome. In production the cookie is `HttpOnly; Secure; SameSite=Lax; Path=/api` (set automatically when `NODE_ENV=production`).
- **Origin check.** Write requests are accepted only when the `Origin` header matches `CLIENT_URL`, or an origin listed in `CORS_ORIGINS`. Vercel preview URLs are therefore read-only, which is intentional.
- **Trust proxy.** `TRUST_PROXY=2` covers the two hops (Vercel, then Render's load balancer), so `req.ip` is the real client IP and each user gets their own rate limit.
- **Health checks.**
  - `GET /api/v1/health` (alias `/api/health`): liveness, with **no database access**, so Render's health checks don't keep Neon awake.
  - `GET /api/v1/health/db`: readiness, which pings the database.
  - Both return `version`, the git SHA of the running image.
- **Images.** Image bytes are stored in PostgreSQL (`ReportImage.data`) because Render's free disk is wiped on every deploy.
  - The browser downscales photos to a maximum of 1600 px.
  - The server caps each image at `MAX_IMAGE_BYTES` (1 MB) and the total at `IMAGE_STORAGE_BUDGET_MB` (500 MB of Neon's 1 GB). Past that, uploads get HTTP 507.

## Free-tier behaviour to expect
| Service | What happens |
|---|---|
| Render (free) | Sleeps after 15 minutes without traffic. The first request afterwards takes about 1 minute, which Vercel waits for (proxy timeout 120 seconds). Render may also restart the service at any time. |
| Neon (free) | Scales to zero after 5 minutes idle and wakes automatically. 1 GB storage and 100 compute-hours a month. The database doesn't expire. |
| Vercel (Hobby) | For personal or non-commercial use. If usage caps are exceeded, the feature is paused for 30 days. |
| Render (free): **SMTP blocked** | Free web services can't open outbound connections on SMTP ports **25, 465 and 587** (since September 2025). Gmail or any other SMTP server can't be used from Render Free, so production sends email through the **Brevo HTTPS API** (port 443) instead. |
| Brevo (free) | 300 emails a day, shared by every email the account sends. Registration and "resend verification" are the only emails this app sends; resend is limited to one per account per minute. |

## Environment variables

### Render web service (Environment tab)
| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon **direct** (non-pooled) connection string with `&connect_timeout=15` appended (secret) |
| `JWT_SECRET` | At least 48 random characters (secret). Changing it signs everyone out. |
| `CLIENT_URL` | `https://<project>.vercel.app`, exact, with no trailing slash |
| `ALLOWED_EMAIL_DOMAINS` | `engug.ruh.ac.lk,ruh.ac.lk` |
| `TRUST_PROXY` | `2` |
| `MAX_IMAGE_BYTES` | `1048576` |
| `IMAGE_STORAGE_BUDGET_MB` | `500` |
| `EMAIL_PROVIDER` | `brevo`. **Required:** without an email provider, registration returns 503 in production. |
| `BREVO_API_KEY` | Brevo API key (secret, starts with `xkeysib-`). See "Brevo" below. |
| `EMAIL_FROM_ADDRESS` | The sender address you verified in Brevo |
| `EMAIL_FROM_NAME` | `Campus Lost and Found` (optional; this is the default) |
| `EMAIL_TIMEOUT_MS` | Optional, default `10000`. How long to wait for Brevo before registration fails with 502. |
| `CORS_ORIGINS` | Leave empty unless you add a custom domain (then list it, comma-separated) |

Render sets `PORT` itself, and the image sets `APP_VERSION`. Don't set any `SMTP_*` variable on Render: SMTP ports are blocked on the free plan. `SMTP_*` is only for local or self-hosted setups.

The server refuses to start when `EMAIL_PROVIDER=brevo` is set without `BREVO_API_KEY` or `EMAIL_FROM_ADDRESS`, so a missing value shows up as a failed deploy in Render's logs, not as broken registrations later.

### Brevo (verification email)
Registration sends a verification link. If Brevo rejects the message or doesn't answer within `EMAIL_TIMEOUT_MS`, the API returns **502** with the code `EMAIL_DELIVERY_FAILED`, and the new account is deleted again, so the student can simply retry. "Resend verification email" (login page, registration page and expired-link page) sends a fresh link at most once a minute per account. Failures are logged as `[email] brevo rejected the message: status=… code=…`; the API key, recipient and message body are never logged.

1. **Create a free account** at https://www.brevo.com (no card needed).
2. **Add and verify the sender:** Brevo → **Senders, Domains & Dedicated IPs → Senders → Add a sender**. Enter the name and address to send from, then open the confirmation email and enter the code. This address is `EMAIL_FROM_ADDRESS`.
   - **Best: an address on a domain you control**, and authenticate that domain in Brevo (**Domains → Add a domain**, then add the DNS records Brevo shows: Brevo code, DKIM, DMARC). Authenticated mail is much less likely to land in spam.
   - **A Gmail address works, with a catch:** free webmail domains can't be authenticated, so Brevo rewrites the visible sender to one of its own domains (such as `@brevosend.com`). Mail still arrives, but more often in spam. Tell students to check their spam folder.
3. **Create an API key:** Brevo → **SMTP & API → API keys → Generate a new API key**. Copy it once into Render's `BREVO_API_KEY` (it isn't shown again). Never commit it or paste it into an issue or PR.
4. **Allow Render's IP addresses:** Brevo can block API calls from IP addresses it hasn't seen before (**Settings → Security → Authorised IPs**). Render's outbound IPs aren't fixed per service, so either add your Render region's outbound IP ranges (Render → service → **Connect → Outbound**) as authorised ranges, or turn off IP blocking for API keys on that page. If you skip this, sends fail with `code=unauthorized` in Render's logs.
5. **Test:** after the first deploy, register with a real university address, then check Brevo → **Transactional → Logs** for the message.

A restricted key is enough: **Transactional emails: All** (sending) and **Account: Read** (only used for the manual check below). No other permissions are needed.

#### Brevo API key expiry and rotation
A Brevo API key stops working in two cases:
- **On its expiry date**, if one was set when it was created. Note the date in your calendar a few weeks ahead.
- **After 90 days without any API call.** This app only calls Brevo when someone registers or asks for a new link, so a quiet period such as a semester break can be enough to expire the key.

When the key stops working, registration fails with 502 and Render's logs show `[email] brevo rejected the message: status=401 code=unauthorized`.

To rotate the key (no code change or GitHub change; the key only lives on Render):
1. Brevo → **Settings → SMTP & API → API Keys & MCP → Generate a new API key**, with the same restrictions (Transactional emails: All, Account: Read). Copy it into your password manager.
2. Render → service → **Environment** → edit `BREVO_API_KEY` → paste the new key → **Save and deploy**. Render restarts the running image with the new value. The image is unchanged, because CI keeps `latest` on the last deployed commit.
3. Check it: register a test account, or use "Resend verification email" on an unverified one, then look for the message in Brevo → **Transactional → Logs**.
4. Delete the old key in Brevo (**API Keys & MCP** → the old key → **Delete**).

To check a key from your own machine without printing it, load it with `read -rsp "Brevo API key: " BREVO_API_KEY && export BREVO_API_KEY`, then call `GET https://api.brevo.com/v3/account` with the `api-key` header taken from that variable. HTTP 200 means the key works.

### Vercel project
**The project already exists.** It is called `campus-lost-and-found-system`, in the Vercel team `abcd-e029`, and is connected to this repo through Vercel for GitHub. Do **not** import the repo again. Ask the owner of that project to do the following. Changing these settings needs the Owner (or a Member) role on the team.

1. **Settings → Git → Disconnect.** GitHub Actions must be the only deployer, so that production is deployed only after the tests pass. While Git stays connected, every push to `main` would also deploy without waiting for the tests, and every PR would get a preview deployment.
2. **Settings → Build and Deployment:**
   - Set **Root Directory** to empty (the repository root, `./`). It is currently `server`. CI uploads only the prebuilt `client/dist` folder, so a Root Directory of `server` would not exist inside the upload.
   - Set **Framework Preset** to `Other`.
   - Leave the Build Command and Output Directory empty, because CI uploads files that are already built.
3. Give you these three values for the GitHub `production` environment below. Send them privately, never in an issue or PR:
   - **Team ID** (`team_…`): Team → Settings → General. This is `VERCEL_ORG_ID`.
   - **Project ID** (`prj_…`): Project → Settings → General. This is `VERCEL_PROJECT_ID`.
   - **An access token scoped to that team:** Account Settings → Tokens. This is `VERCEL_TOKEN`. The token belongs to whoever creates it, so the owner creates it, or invites you to the team so you can create your own.
4. Check **Settings → Deployment Protection.** Vercel Authentication normally protects preview URLs only. The production URL (`PROD_URL`) must stay public, or the CI smoke test and real users will get a 302 redirect to the Vercel login page.

No Vercel environment variables are needed. The client defaults to `/api/v1`. The `/api/*` rewrite comes from `client/vercel.json`: CI fills in the backend origin (from the `RENDER_API_URL` variable) and copies the file to `client/dist/vercel.json`, the root of the uploaded deployment, where Vercel reads it.

### GitHub → Settings → Environments → `production`
| Name | Type | Value |
|---|---|---|
| `PROD_DATABASE_URL` | Secret | Same value as Render's `DATABASE_URL` (used by `prisma migrate deploy` and the seed) |
| `RENDER_DEPLOY_HOOK_URL` | Secret | Render → service → Settings → Deploy Hook |
| `VERCEL_TOKEN` | Secret | Token scoped to team `abcd-e029` (see "Vercel project" above) |
| `VERCEL_ORG_ID` | Secret | Team ID of `abcd-e029`, from the project owner |
| `VERCEL_PROJECT_ID` | Secret | Project ID of `campus-lost-and-found-system`, from the project owner |
| `DEMO_ADMIN_EMAIL`, `DEMO_ADMIN_PASSWORD` | Secret (optional) | Creates the first admin on the next deploy. **Delete both after the first successful deploy**, because the seed resets that admin's password on every deploy while they are set. |
| `RENDER_API_URL` | Variable | `https://<service>.onrender.com` |
| `PROD_URL` | Variable | `https://<project>.vercel.app` |

Local development needs none of these. See `server/.env.example`, `client/.env.example` and `docs/LOCAL_DOCKER.md`. Never commit a `.env` file; `.gitignore` already excludes them.

## CI/CD (`.github/workflows/ci-cd.yml`)
- **`test`** runs on every push and PR to `main`:
  1. Postgres 16 service, `npm ci`, then lint (TypeScript type check) for server and client.
  2. `prisma migrate deploy` on the CI database, then all tests, then both builds.
  3. API smoke test.
- **`deploy`** runs only on a push to `main`, after `test` passes. Deploys never run in parallel.
  1. Check that all secrets and variables exist.
  2. **`prisma migrate deploy` on Neon, before the new backend starts.** Migrations are additive, so the running version keeps working.
  3. Seed the reference data (categories and locations). This is safe to repeat.
  4. Build the API image for this exact commit and push it to GHCR (`sha-<commit>` and `latest`).
  5. Call the Render deploy hook with `imgURL=…:sha-<commit>`, then wait until `/api/v1/health` reports that SHA.
  6. Build the client, write the Render origin into `vercel.json`, and run `vercel deploy --prod`.
  7. Smoke-test `PROD_URL/api/v1/health/db` through the Vercel rewrite. It must report `database: connected` and the new SHA.

## Redeploy
- **Normal:** merge a PR into `main`.
- **Same commit again:** Actions → the last `main` run of *UniTrace CI/CD* → **Re-run all jobs**.

## Roll back
- **Backend:** Render → service → **Events**, pick the previous successful deploy → **Rollback**. Or redeploy a specific image:
  ```bash
  curl -X POST "$RENDER_DEPLOY_HOOK_URL&imgURL=ghcr.io%2Fkrishan252%2Fcampus-lost-and-found-system-api%3Asha-<oldsha>"
  ```
- **Frontend:** Vercel → project → **Deployments**, pick the previous production deployment → **Instant Rollback**.
- **Database:** migrations only add columns or indexes, so an older backend runs fine on the newer schema. You don't need to roll back migrations. To recover from bad data, Neon's free plan can restore to a point within the last 6 hours (Branches → Restore).

## Troubleshooting
- **The first request is slow:** Render was asleep. Wait up to a minute.
- **Login works but every write returns 403 "Request origin not allowed":** `CLIENT_URL` on Render doesn't exactly match the URL in the browser.
- **Everyone gets "Too many requests" together:** the proxy hop count is wrong. Try `TRUST_PROXY=1`, then redeploy.
- **Registration returns 503:** no email provider is set on Render. Set `EMAIL_PROVIDER=brevo` and the Brevo variables.
- **Registration returns 502 "could not send the verification email":** Brevo refused or timed out. Render's logs show `[email] brevo …` with the HTTP status and Brevo's error code:
  - `status=401 code=unauthorized`: the API key is wrong, expired (its expiry date, or 90 days unused; see "Brevo API key expiry and rotation"), or Render's IP isn't authorised in Brevo (step 4 above).
  - `status=400`: the sender isn't verified in Brevo, or `EMAIL_FROM_ADDRESS` doesn't match it.
  - `timeout`: Brevo didn't answer in time; retry, or check https://status.brevo.com.
- **Verification emails go to spam:** use a sender on your own authenticated domain (Brevo step 2).
- **The deploy job fails at "Check deployment configuration":** a secret or variable from the tables above is missing.
- **Uploads return 507:** the image budget is used up. Raise `IMAGE_STORAGE_BUDGET_MB` carefully (Neon free is 1 GB in total).
