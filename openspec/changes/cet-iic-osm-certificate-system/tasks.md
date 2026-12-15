## 1. Project Scaffolding & Specification Docs

- [x] 1.1 Create project structure (`src/`, `src/admin/`, `src/verification/`, `tests/`, `docs/`), `appsscript.json` (V8 runtime, Drive API v3 advanced service, least-privilege OAuth scopes), `.clasp.json.example`, `.gitignore`, and `package.json` without modifying `Certificate Format.docx`
- [x] 1.2 Create Stage 2 architecture and governance documentation (`docs/PROJECT_ANALYSIS.md`, `docs/ARCHITECTURE.md`, `docs/DATA_SCHEMA.md`, `docs/SECURITY.md`, `docs/IMPLEMENTATION_PLAN.md`)

## 2. Configuration, Schema Validation & Spreadsheet Layer

- [x] 2.1 Implement `src/Config.gs` with Script Properties keys, constants for the 14 exact `Form Responses` headers, supported batch IDs (`OSM-CET Batch 1`, `OSM-CET Batch 2`), status enums, and email template defaults
- [x] 2.2 Implement `src/SpreadsheetService.gs` with whitespace-normalized header-based column mapping, strict startup validation for all 14 headers (fail fast on missing/duplicate headers), and read/write helpers for `Form Responses`, `Certificate Registry`, `Audit Log`, and `Admin Notes`
- [x] 2.3 Implement `src/AuditService.gs` for append-only structured logging to `Audit Log` with PII/token redaction guards
- [x] 2.4 Implement `initializeSystem()` and `onFormSubmit(e)` trigger handler in `src/Code.gs` to create auxiliary sheets and default new submissions to `Pending` / `NOT_GENERATED`

## 3. Approval Workflow & Concurrency-Safe Numbering

- [x] 3.1 Implement `src/ApprovalService.gs` supporting participant listing, batch/status filtering, search (name, KTU ID, email), `Approve` / `Reject` transitions, internal notes in `Admin Notes`, and audit logging
- [x] 3.2 Implement `src/NumberingService.gs` using `LockService.getScriptLock()`, `PropertiesService` counter persistence, and `Certificate Registry` max-sequence cross-check for globally sequential, non-reusable `CET/IIC/OSM/2026/NNNN` numbering across both batches

## 4. In-Memory QR Generation, DOCX Templating & Drive Storage

- [x] 4.1 Implement `src/QrCodeService.gs` with pure-JS QR code matrix encoding (Byte mode, EC Level M) and PNG Blob generation (zero external HTTP calls)
- [x] 4.2 Implement `src/TemplateService.gs` using `Utilities.unzip()` / `Utilities.zip()` to XML-escape and replace the 4 exact placeholders (`CET/IIC/OSM/2026/[XXXX]`, `[DD/MM/YYYY]`, `[PARTICIPANT FULL NAME]`, `[KTU Register No.]`) in `word/document.xml` and replace `word/media/image4.png` with the generated QR PNG while preserving `Certificate Format.docx` untouched
- [x] 4.3 Implement `src/DriveService.gs` to manage the `CET IIC OSM Certificate Management/` folder structure, convert populated `.docx` blobs to PDF (primary Drive PDF export + Drive API v3 temporary Google Doc fallback with temporary file cleanup), and store PDFs in batch-specific folders

## 5. Certificate Issuance, Email Delivery, Revocation & Recovery

- [x] 5.1 Implement `src/VerificationService.gs` for cryptographically secure token generation, verification URL construction, constant-time `id` + `token` validation against `Certificate Registry`, and PII-free verification payloads (`VALID`, `REVOKED`, `NOT VERIFIED`)
- [x] 5.2 Implement `src/EmailService.gs` with configurable institutional email template, PDF attachment, verification link, daily quota check, duplicate-send guard, and independent `retryEmail()` using existing Drive PDF & Registry record
- [x] 5.3 Implement `src/CertificateService.gs` orchestrating the locked, idempotent issuance pipeline (`NOT_GENERATED` → `QUEUED` → `GENERATING` → `GENERATED` / `EMAIL_FAILED` / `FAILED`), batch issuance with execution-time budget guards, and `revokeCertificate()` (`REVOKED` status, mandatory reason, no number reuse)
- [x] 5.4 Implement `src/RecoveryService.gs` to detect and reconcile stuck `QUEUED`/`GENERATING` rows, registry-to-response drift, and orphaned PDFs

## 6. Administrative Dashboard & Public Verification Web Apps

- [x] 6.1 Implement server-side admin access guard (`assertAuthorizedAdmin()` checking `ADMIN_EMAILS`) and endpoint routing in `src/Code.gs` with strict separation between Admin mode and Public Verification mode
- [x] 6.2 Implement `src/admin/Admin.html`, `src/admin/Admin.css.html`, and `src/admin/Admin.js.html` with overview KPI cards, participant management (search, batch filter, evidence link, approve/reject, generate, retry email), certificate management (search by number, open PDF, revoke), reconciliation trigger, and CSV batch report export (with formula-injection escaping)
- [x] 6.3 Implement `src/verification/Verify.html`, `src/verification/Verify.css.html`, and `src/verification/Verify.js.html` displaying `VALID`, `REVOKED`, or `NOT VERIFIED` states with HTML escaping and zero PII/token/internal-ID exposure

## 7. Automated Testing (All 20 Required Scenarios)

- [x] 7.1 Build Node.js test harness with Google Apps Script service mocks (`SpreadsheetApp`, `DriveApp`, `MailApp`, `LockService`, `PropertiesService`, `Utilities` with real ZIP/SHA-256/Base64) in `tests/`
- [x] 7.2 Implement and pass automated tests covering all 20 scenarios: new submission, missing fields, missing headers, invalid batch, pending/rejected/approved issuance gating, duplicate request idempotency, concurrent numbering locks, cross-batch global sequence, real `Certificate Format.docx` OOXML population & XML escaping, PDF conversion flow, QR PNG validity, valid/invalid/revoked verification, email failure, independent email retry, interrupted-run recovery, and audit log redaction

## 8. Operational Documentation & Deployment Readiness

- [x] 8.1 Create `README.md`, `docs/SETUP.md`, `docs/DEPLOYMENT.md`, and `docs/OPERATIONS.md` covering `clasp` setup, Drive folders, Script Properties, dual Web App deployment (Public Verification vs. Restricted Admin), `onFormSubmit` trigger installation, PDF border visual verification checklist, and incident recovery runbook
- [x] 8.2 Verify full test suite passes (`npm test`) and confirm `Certificate Format.docx` is unmodified (`git diff`)
