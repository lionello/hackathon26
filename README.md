# Flyer Watch

Multi-user supermarket flyer watcher for Vancouver BC. The web app renders
cached flyer data only; the worker owns scraping, cache warming, vision
extraction, and SMTP email digests.

Everything is stored in a single SQLite file (`node:sqlite`, no native build). Flyerping is
**single-instance by design**: the worker loop runs inside the web server process
(`apps/web/src/instrumentation.ts`), and job wake-ups / live page refreshes use an in-memory
event bus instead of Postgres `LISTEN/NOTIFY`. Do not run more than one replica.

<img width="1128" height="610" alt="image" src="https://github.com/user-attachments/assets/ca2c2261-9905-42d0-b70f-61920198d337" />

## Local setup

```sh
corepack enable
pnpm install
pnpm build
```

Without Docker, run the web app directly (it also starts the worker). Needs Node 22.13+
(24 in the Docker image):

```sh
export DATABASE_PATH=$PWD/data/flyerping.db SESSION_SECRET=dev PUBLIC_BASE_URL=http://localhost:3000
pnpm --filter @flyer-watch/web dev
```

Or with Docker:

```sh
docker compose -f compose.yaml -f compose.local.yaml up --build
```

The web app runs on port `3000`; the in-process worker handles warm jobs and runs a
periodic sweep. The schema is created on first start.

## Required environment

- `DATABASE_PATH` (SQLite file, default `data/flyerping.db`; `/data/flyerping.db` in compose)
- `SQLITE_JOURNAL_MODE` (optional: `wal` (default), `delete` or `truncate`). WAL needs a local/block disk;
  if the file lives on a network filesystem (EFS, Filestore, NFS) set `delete`. Exactly one process may use the file.
- `PUBLIC_BASE_URL`
- `SESSION_SECRET`
- `CONSENTKEYS_ISSUER_URL`
- `CONSENTKEYS_CLIENT_ID`
- `CONSENTKEYS_CLIENT_SECRET`
- `MAIL_FROM`
- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USER`
- `SMTP_PASSWORD`

Optional SMTP environment:

- `SMTP_SECURE`

Optional vision environment for Sungiven:

- `VISION_BASE_URL`
- `VISION_MODEL`
- `OPENAI_API_KEY`

Production uses Defang's `x-defang-llm` model provider, which deploys an
OpenAI-compatible gateway to Bedrock. The default production model is
`qwen.qwen3-vl-235b-a22b`; `OPENAI_API_KEY` defaults to the gateway token and
does not need to be a Bedrock API key.

## Notes

Flipp support uses an unofficial endpoint. It is isolated behind the shared
`FlyerSource` interface, cached, and treated as best-effort because it may change
or stop working without notice.
