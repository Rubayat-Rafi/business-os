# BusinessOS Staging & Production Deployment Runbook

## Architecture Components
- `api` (`infra/deploy/Dockerfile.api`): NestJS REST API (`/api/v1/*`, `/api/v1/health`, `/api/v1/docs`)
- `worker` (`infra/deploy/Dockerfile.worker`): BullMQ + PostgreSQL document extraction & automation worker
- `web` (`infra/deploy/Dockerfile.web` + `infra/deploy/nginx.conf`): React/Vite SPA served over Nginx with security headers & reverse proxy
- Managed PostgreSQL 16 (encrypted storage + automated daily snapshots)
- Managed Redis 7 (TLS enabled in staging/production)
- Private Object Storage (S3/GCS bucket with private ACL, signed short-lived URLs only)

## Pre-Deployment Checklist
1. Verify required secrets are injected via vault / secret manager (never committed to Git):
   - `DATABASE_URL`
   - `REDIS_URL`
   - `AUTH_TOKEN_SECRET` (minimum 32 chars)
   - `STORAGE_SIGNING_SECRET` (minimum 32 chars)
   - `EMAIL_WEBHOOK_SECRET` (minimum 32 chars)
2. Ensure external AI or email/POS providers remain disabled (`AI_PROVIDER=mock`, `EMAIL_INGESTION_PROVIDER=mock`) unless authorized credentials are explicitly provisioned.
3. Verify CI checks (`pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`) are green on the release commit.

## Release Procedure
1. Build and push container images tagged with immutable Git SHA.
2. Run schema migrations before rolling workers/API:
   ```bash
   pnpm exec prisma migrate deploy
   ```
3. Deploy `api`, verify `GET /api/v1/health` returns `200 OK`, then deploy `worker` and `web`.
4. Smoke test founder login, health check, Review Center load, and read-only chatbot query.

## Rollback Plan
1. Re-point traffic / redeploy prior immutable image tags (`api`, `worker`, `web`).
2. Only roll back schema changes using forward fix migrations (never drop transactional financial/audit columns blindly).
