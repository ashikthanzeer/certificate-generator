# Operations & Incident Recovery Runbook

## 1. Standard Administrative Workflow

1. **Review Submissions**: Open the Admin Dashboard → **Participants** tab. Filter by `OSM-CET Batch 1` or `OSM-CET Batch 2` and status `Pending`.
2. **Inspect Eligibility**: Click **View** in the Evidence column to verify the participant's uploaded 100-hour OSM screenshot.
3. **Approve or Reject**: Click **Approve** or **Reject** and optionally record an internal note (stored in `Admin Notes`; `Form Responses` columns are never altered).
4. **Issue Certificates**:
   - Single participant: Click **Generate** on an `Approved` row.
   - Bulk issuance: Filter by batch and click **Generate Next Approved Batch (Max 5)**. Bounded to 5 per click to stay well within Apps Script's 6-minute execution limit. Repeat until all approved participants are issued.
5. **Batch Reporting**: Open **Batch Reports & Recovery** to view batch-wise totals and download formula-safe CSV reports (`All`, `Batch 1`, or `Batch 2`).

## 2. Handling Email Delivery Failures (`EMAIL_FAILED`)

- If Gmail quota is exhausted or a transient delivery error occurs, the certificate PDF and `Certificate Registry` record are **already safely saved**.
- **Never regenerate** the certificate. Simply click **Retry Email** on the participant row once quota resets or the transient issue clears.
- The system reuses the existing Drive PDF (`PDF File ID`) and original verification link, updating `Generation Status` back to `GENERATED`.

## 3. Revoking an Issued Certificate

1. Open **Issued Certificates**, locate the certificate by number or participant name, and click **Revoke**.
2. Enter a clear, mandatory revocation reason.
3. The system marks `Validity Status = REVOKED` in `Certificate Registry`, sets `Generation Status = REVOKED` in `Form Responses`, logs `CERTIFICATE_REVOKED` in `Audit Log`, and immediately updates the public verification page to show **REVOKED**.
4. **Never** delete revoked rows or reuse revoked certificate numbers.

## 4. Recovery & Reconciliation After Timeouts or Crashes

If a browser tab closes mid-generation or Apps Script times out:
1. Open **Batch Reports & Recovery** → click **Run Reconciliation Now**.
2. `RecoveryService.reconcile()` automatically:
   - Synchronizes any `Certificate Registry` entry whose `Form Responses` row was not updated before a crash.
   - Resets rows stuck in `QUEUED` or `GENERATING` for more than 10 minutes (with no registry entry) to `FAILED` so they can be safely retried.
   - Re-aligns `CERT_SEQUENCE_COUNTER` if it ever lags behind the highest certificate number in `Certificate Registry`.
   - Logs a `RECOVERY_RUN` entry in `Audit Log`.
