## Why

The CET Innovation Centre (CET IIC) needs a reliable, secure, and institutional-grade system to manage approvals, certificate issuance, email distribution, and public QR-based verification for the **100-Hour OpenStreetMap (OSM) Student Leadership & Master Trainer Camp** across two batches (`OSM-CET Batch 1` and `OSM-CET Batch 2`). Manual certificate preparation from the existing `Certificate Format.docx` template is error-prone, does not enforce concurrency-safe sequential numbering, and lacks tamper-resistant public verification and auditability.

## What Changes

- Build a Google Apps Script (V8) application managed locally with `clasp` that integrates non-destructively with the existing Google Form response sheet (`Form Responses`, exact 14 headers) and preserves the authoritative `Certificate Format.docx` template without altering its design.
- Add `Certificate Registry` and `Audit Log` sheets to the existing spreadsheet to separate authoritative verification records and administrative audit trails from raw form submissions.
- Implement concurrency-safe global sequential certificate numbering (`CET/IIC/OSM/2026/0001`, shared across both batches, never reused) using `LockService` and persisted sequence state.
- Implement direct OOXML (`.docx` ZIP) template population and in-memory QR code PNG generation to replace the 4 text placeholders and existing QR placeholder image (`word/media/image4.png`) without redesigning the certificate, followed by PDF export to batch-organized Google Drive folders.
- Implement an idempotent generation state machine (`NOT_GENERATED`, `QUEUED`, `GENERATING`, `GENERATED`, `EMAIL_FAILED`, `FAILED`, `REVOKED`), institutional email delivery with independent retry, certificate revocation, and interrupted-operation reconciliation.
- Provide two separate Apps Script Web App interfaces using HTML Service: a restricted Administrative Dashboard (with overview metrics, participant/certificate management, and batch-wise reporting) and a publicly accessible Verification Web App (no login required, strict PII redaction).
- Add automated unit/integration tests with Google service mocks and comprehensive operational documentation (`ARCHITECTURE.md`, `SETUP.md`, `DEPLOYMENT.md`, `SECURITY.md`, `OPERATIONS.md`).

## Capabilities

### New Capabilities

- `spreadsheet-schema-integration`: Header-based mapping and startup validation for the existing 14-column `Form Responses` sheet, plus managed `Certificate Registry` and `Audit Log` sheets and batch validation (`OSM-CET Batch 1`, `OSM-CET Batch 2`).
- `approval-and-audit-workflow`: Participant review lifecycle (`Pending`, `Approved`, `Rejected`), eligibility screenshot access, internal admin notes, search/batch filtering, and structured audit logging without sensitive token exposure.
- `certificate-issuance-and-templating`: Concurrency-safe global numbering (`CET/IIC/OSM/2026/0001`), idempotent generation workflow, direct OOXML population of `Certificate Format.docx` with locally generated QR PNG replacement, Drive PDF storage by batch, and registry recording.
- `email-delivery-and-recovery`: Professional institutional email delivery with PDF attachment and verification link, duplicate-send protection, independent email retry without regenerating PDFs, certificate revocation, and reconciliation/recovery for interrupted runs.
- `public-verification-webapp`: Publicly accessible verification endpoint (`?id=...&token=...`) validating certificate number and cryptographically secure token against `Certificate Registry` (`VALID`, `REVOKED`, `NOT VERIFIED`) while preventing PII and internal metadata leakage.
- `admin-dashboard-ui`: Apps Script HTML Service administrative dashboard providing overview statistics, participant search/filter/approval, certificate issuance/revocation/retry actions, reconciliation controls, and batch-wise downloadable reports.

### Modified Capabilities

<!-- None: greenfield implementation in an existing repository containing only Certificate Format.docx. -->

## Impact

- **Existing Repository Assets**: `Certificate Format.docx` remains untouched as the authoritative template (referenced/copied into Drive `Templates/` without altering the original).
- **External Google Services**: Integrates with existing Google Form & `Form Responses` Google Sheet (read/write by header name only), Google Drive (template read, temporary conversion, batch PDF storage), Gmail/MailApp (certificate delivery), Apps Script `LockService` & `PropertiesService`, and Apps Script Web App deployments (separate Admin and Public Verification deployments for least-privilege isolation).
- **Local Tooling**: Adds `clasp` configuration template (`.clasp.json.example`), `appsscript.json`, `package.json` for local testing/linting, `src/` modular `.gs` and `.html` files, `tests/`, and `docs/`.
