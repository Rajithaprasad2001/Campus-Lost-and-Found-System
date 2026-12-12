# Run the full app locally with Docker (no Node.js needed)

You need only Docker Desktop or Docker Engine with Compose v2.

```bash
# from the repository root
docker compose -f docker-compose.local.yml up --build        # first run: about 5 minutes for the build
# open http://localhost:8088
```

| What | Value |
|---|---|
| App URL | http://localhost:8088 (the client and `/api` share one origin) |
| Demo admin | `admin@engug.ruh.ac.lk` / `LocalAdmin-2026!` (local only) |
| Student accounts | `student.a@engug.ruh.ac.lk` … `student.e@engug.ruh.ac.lk` / `Student-Local-2026!` (local only, already verified) |
| New accounts | Register with any `@engug.ruh.ac.lk` address, then get the verification link from the API logs (below) |

```bash
# verification links for new accounts
docker compose -f docker-compose.local.yml logs api | grep -A1 "DEV ONLY"

docker compose -f docker-compose.local.yml down        # stop and keep the data
docker compose -f docker-compose.local.yml down -v     # stop and delete the database and uploads
docker compose -f docker-compose.local.yml up --build  # rebuild after pulling new code
```

How it works:
- The API runs the production image with `NODE_ENV=development`. Over plain http the session cookie is not marked `Secure`, and verification emails are printed to the logs instead of sent.
- `prisma migrate deploy` and the seed run on every start, and both are safe to repeat.
- Port 8080 is avoided because other local projects often use it. To change the port, set `WEB_PORT=xxxx` in a root `.env` file.
- To override the local defaults (`JWT_SECRET`, `DEMO_ADMIN_PASSWORD`, `ALLOWED_EMAIL_DOMAINS`), put them in a root `.env` file, which is git-ignored.

The existing `docker-compose.yml` (database only, port 5433) is still the setup for `npm run dev:*` when Node is installed.
