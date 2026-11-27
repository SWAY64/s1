# S1

Sam's CRM. A modular monolith: a small core plus isolated modules. The full plan is in `../ARCHITECTURE.md`.

## Run it locally (made-up data only)

```bash
npm install
npm run db        # local Postgres on 127.0.0.1:54329; first run writes .env with random secrets
npm run migrate   # in a second terminal
npm run seed      # fictional clients from the mockup
npm run api       # API on 127.0.0.1:4000
npm run web       # app on http://127.0.0.1:5173
```

## Checks

```bash
npm run check     # module boundaries + type checks
npm test          # security tests: sign-in, row-level security, module isolation, audit log, encryption
```

## How it's built

- **Modules** live in `apps/api/src/modules/<name>`. Each one has:
  - its own Postgres schema and its own database login, so it can't read another module's data
  - its own routes
- **Modules never import each other.** They share data through `core/events.ts` and `core/services.ts`, and `tools/check-boundaries.mjs` enforces this.
- **Core** (`apps/api/src/core`):
  - sessions and sign-in (`auth.ts`)
  - per-user transactions for row-level security (`db.ts`)
  - the append-only audit log (`audit.ts`)
  - Initial Call notes encryption, AES-256-GCM (`crypto.ts`)
- **Migrations** are plain SQL in `apps/api/migrations`, applied once each. A file that has already been applied is never edited; add a new one instead.

## Going online

- `npm run stack` regenerates `infra/s1-stack.json`, the AWS setup file. Sam loads it in the AWS console.
- `npm run release` builds a release package in `release/` and prints its SHA-256.
- The launch steps are in `infra/LAUNCH.md`.
- Production refuses to start unless notes are encrypted with AWS KMS, the address is https, Google sign-in is configured, and the app has no database owner login.

## Rules

- **No real client data in development.** Sam imports it himself, after go-live.
- **No referrer bank details, TFNs or documents** are stored, ever.
- `.env` and `.data/` are git-ignored and must never be committed.
