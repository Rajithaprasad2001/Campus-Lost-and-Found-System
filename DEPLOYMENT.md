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
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Your SMTP provider. **Required:** in production, registration returns 503 without SMTP. `SMTP_PASS` is a secret. |
| `CORS_ORIGINS` | Leave empty unless you add a custom domain (then list it, comma-separated) |

Render sets `PORT` itself, and the image sets `APP_VERSION`.

### Vercel project
No environment variables are needed. The client defaults to `/api/v1`, and the backend origin is injected into the rewrite by CI from the `RENDER_API_URL` variable.

### GitHub → Settings → Environments → `production`
| Name | Type | Value |
|---|---|---|
| `PROD_DATABASE_URL` | Secret | Same value as Render's `DATABASE_URL` (used by `prisma migrate deploy` and the seed) |
| `RENDER_DEPLOY_HOOK_URL` | Secret | Render → service → Settings → Deploy Hook |
| `VERCEL_TOKEN` | Secret | Vercel → Account Settings → Tokens |
| `VERCEL_ORG_ID` | Secret | Vercel → Settings → General → your Team ID or Vercel ID |
| `VERCEL_PROJECT_ID` | Secret | Vercel project → Settings → General → Project ID |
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
- **Registration returns 503:** the SMTP variables are missing on Render.
- **The deploy job fails at "Check deployment configuration":** a secret or variable from the tables above is missing.
- **Uploads return 507:** the image budget is used up. Raise `IMAGE_STORAGE_BUDGET_MB` carefully (Neon free is 1 GB in total).
