# portal-backend

Backend for the client portal, behind the API gateway. Two modules:

- **auth**: signup, login, refresh, logout, me. Issues the RS256 JWTs the gateway verifies.
- **feeds**: workspaces, feeds, CSV upload, background runs, draft rules with live preview,
  versioned publish and restore, Google Shopping XML export. The engine is the TypeScript port of
  `feedengine.py` (`src/modules/feeds/engine`, parity-tested on the Lenora feed) and runs in a
  worker thread with a time limit.

Fastify 5, TypeScript (strict, ESM), PostgreSQL via `pg` (no ORM, explicit SQL), Argon2id passwords.

## Run it locally

Needs Node 24, PostgreSQL and the gateway (`../ApiGateway/feed-apigateway`).

```sh
npm ci
cp .env.example .env          # fill in DB_USER / DB_PASSWORD, key path, admin key
npm run db:create             # creates DB_NAME (default "portal") if missing
npm run migrate               # applies migrations/*.sql
npm run seed:dev              # Lenora Diamonds workspace + feed, demo@rulecraft.app / Demo1234!
npm run dev                   # http://127.0.0.1:4000
npm run gateway:register      # once, with the gateway running: registers the routes below
```

Then the portal (`FrontEnd/feed-clientportal`, `VITE_USE_MOCKS=false`, `VITE_API_BASE_URL=/api`) calls
`/api/...`, which Vite forwards to the gateway on :3000, which forwards to this service on :4000.

## How auth works

| Step | What happens |
| --- | --- |
| `POST /auth/signup` `{name,email,company,password}` | Creates the user, a workspace named after the company (role `client_admin`), returns `{user, session}` (201). |
| `POST /auth/login` `{email,password,remember}` | Returns `{user, session}`. Wrong email or password give the same 401 message. 5 failures lock the account for 15 min (429). |
| `session` | `accessToken` (RS256 JWT, 15 min, claims `iss aud sub exp iat jti scope="portal feeds:read"`), `refreshToken` (opaque, 30 days with Remember me, else 12 h). |
| `POST /auth/refresh` `{refreshToken}` | Rotates: the old token is used up, a new pair is returned. Replaying a used token after 10 s revokes the whole session family. |
| `POST /auth/logout` `{refreshToken}` | Revokes the session family (204). |
| `GET /auth/me` (Bearer) | `{user}` |

The portal keeps the access token in memory and the refresh token in localStorage (Remember me) or
sessionStorage, and refreshes automatically on a 401. Refresh tokens are stored only as SHA-256.
This service verifies the Bearer token itself on protected routes instead of trusting the gateway's
`x-user-id` header, so it stays safe if reached directly.

The gateway must use the matching public key and claims (`.env` of the gateway):
`JWT_PUBLIC_KEY_PATH=<keys>/jwt-public.pem`, `JWT_ISSUER=rulecraft-portal-backend`,
`JWT_AUDIENCE=feed-apigateway`, `JWT_ALGORITHMS=RS256`.

## Feed endpoints (Bearer, scope `feeds:read`, workspace members only; others get 404)

Viewers can read; every other role can edit (403 `FORBIDDEN` otherwise).

| Endpoint | What it does |
| --- | --- |
| `GET/POST /workspaces` | Workspaces the user belongs to (with role); create one (you become `client_admin`). |
| `GET/POST /workspaces/{id}/feeds` | Feeds in a workspace, with source file, last run, published version; create a feed. |
| `GET /feeds/{feedId}` | One feed. |
| `PUT /feeds/{feedId}/source?filename=` | Body is the raw CSV/TSV (`text/csv`, up to 10 MB, 100k rows, needs an id column, named `id` or mapped, e.g. `sku`). Stores it, matches its column names to Google fields (keeping the saved mapping) and queues a run. Returns columns, 10 sample rows and the mapping. |
| `GET /feeds/{feedId}/mapping` | Each file column with example values, the Google field it is used as and the suggested one; required fields still missing. |
| `PUT /feeds/{feedId}/mapping` | `{ map: { <file column>: <google field> } }`. Saves the mapping and re-runs the audit. Uploaded rows are never changed; runs apply the mapping and record which one they used. |
| `GET/POST /feeds/{feedId}/runs`, `GET /runs/{runId}` | Run history; start a run (202). |
| `GET /feeds/{feedId}/audit`, `/products[/{id}]` | Results of the latest finished run (404 `NO_RUN` before the first). |
| `GET /feeds/{feedId}/rules` | Draft, live version, whether the draft differs. |
| `PUT /feeds/{feedId}/rules/draft`, `POST .../draft/discard` | Save the draft (validated); throw it away. |
| `POST /feeds/{feedId}/rules/suggestions` | Rules proposed from the audit for the rules sent (saved or not), each tested to fix products and break none; checks with no safe fix. |
| `POST /feeds/{feedId}/rules/preview` | Runs unsaved rules on the latest file: per-rule counts and warnings, totals after, before/after samples for one rule. |
| `POST /feeds/{feedId}/rules/publish` `{note?}` | Publishes the draft as the next version and queues a run (409 if nothing changed). |
| `GET /feeds/{feedId}/rules/versions`, `POST .../versions/{n}/restore` | History; copy a version into the draft. |
| `GET /feeds/{feedId}/export.xml` | Google Shopping RSS of the latest run, as a download. |
| `GET /public/feeds/{token}` | No auth: the same XML at a secret URL for the channel's scheduled fetch. |

Uploads: the file is parsed in memory and not kept as a file. Its rows go into PostgreSQL (`feed_import_rows.rows`, JSONB, one row per upload) with the filename, columns and size in `feed_imports`. Each run stores its audit in `runs.audit` and the cleaned rows in `run_outputs`. The parser (`engine/upload.ts`) reads UTF-8, UTF-16 and Windows-1252, comma/tab/semicolon/pipe separators, `g:` headers, and returns warnings (ragged rows, missing or repeated ids, Excel scientific notation, missing columns). Old uploads are kept; there is no clean-up yet.

Runs are rows in `runs`, picked up by an in-process queue (`FOR UPDATE SKIP LOCKED`), so a restart
fails any run that was mid-way and carries on with queued ones. Gateway body limit must allow the
uploads: `BODY_LIMIT_BYTES=10485760` in the gateway's `.env`.

## Tests

`npm test`: engine parity with `feedengine.py` (every rule count, audit before/after, idempotency,
source unchanged, variant link fix) and API tests against a real `<DB_NAME>_test` database (dropped and
recreated each run): auth, workspaces, upload, runs, preview, publish, restore, export, viewer rights.
`npm run typecheck`.

## Notes

- `data/feeds/*/products.csv` is client data and is git-ignored.
- User-supplied regexes run in a worker thread that is killed after 10 s (preview) or 120 s (runs).
