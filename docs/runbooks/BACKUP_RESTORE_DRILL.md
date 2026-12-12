# BusinessOS Backup & Restore Drill Runbook

## Recovery Objectives
- **RPO Target**: <= 15 minutes (continuous WAL archiving + automated snapshots)
- **RTO Target**: <= 60 minutes for staging/production database + private blob storage recovery

## Production PostgreSQL Backup & Restore Steps
1. Create checksummed dump from managed Postgres:
   ```bash
   pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --file=businessos-backup.dump
   sha256sum businessos-backup.dump > businessos-backup.dump.sha256
   ```
2. Restore to an isolated recovery target database (NEVER overwrite active primary directly):
   ```bash
   sha256sum -c businessos-backup.dump.sha256
   pg_restore --dbname="$RECOVERY_DATABASE_URL" --clean --if-exists --no-owner businessos-backup.dump
   ```
3. Reconcile row counts across `Organization`, `Document`, `DocumentVersion`, `FuelDelivery`, `ReviewTask`, and `AuditEvent`, and verify blob SHA-256 digests against private object storage.

## Automated Local/CI Drill Verification
`scripts/backup-restore-drill.ts` (`runBackupRestoreDrill`) executes an automated snapshot + SHA-256 verification + isolated database restore verification inside `tests/integration/step3_4.e2e.spec.ts`.
