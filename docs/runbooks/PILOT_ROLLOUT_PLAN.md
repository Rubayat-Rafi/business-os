# BusinessOS Pilot Store Rollout Plan (Phase 0 -> Phase 3)

1. **Tenant Onboarding & Metadata Verification**:
   - Founder (`platform_admin`) configures organization, store locations (`Location`), inventory authority mode (`businessos_ledger` vs `external_authority`), and published metadata schema (`ConfigurationVersion`).
   - Verify non-founder roles cannot mutate configuration or workflow definitions (`403`).
2. **Parallel Synthetic -> Shadow Pilot (Weeks 1-2)**:
   - Connect read-only forwarding email address with `allowedSenders` restricted to verified vendor domains.
   - Route incoming invoices/BOLs to Review Center; monitor `ReviewCorrection` rate and extraction warnings.
3. **Human-Verified Live Operations (Weeks 3-4)**:
   - Store managers review AI extractions in Review Center and approve posting into `FuelDelivery` and `Obligation`.
   - Staff test attendance clock-in/out online and via Capacitor offline buffer sync.
4. **Go/No-Go Production Signoff**:
   - Zero unresolved cross-tenant test failures, passing backup/restore drill, confirmed POS read-only reconciliation accuracy, and founder signoff.
