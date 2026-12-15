# System Architecture — CET IIC OSM Certificate Management System

## 1. High-Level Workflow

```text
Google Form Submission
  └─▶ Form Responses (14 immutable columns)
        └─▶ onFormSubmit trigger → Approval Status = Pending, Generation Status = NOT_GENERATED, Audit Log
              └─▶ Admin Dashboard (restricted + ADMIN_EMAILS allowlist)
                    ├─▶ Approve / Reject (+ optional note in Admin Notes)
                    └─▶ Generate Certificate (Approved only, under LockService)
                          ├─▶ NumberingService → CET/IIC/OSM/2026/NNNN (global across Batch 1 & 2)
                          ├─▶ VerificationService → 256-bit URL-safe token + verify URL
                          ├─▶ QrCodeService → in-memory pure-JS PNG Blob (zero external calls)
                          ├─▶ TemplateService → OOXML unzip → XML-escaped replace + image4.png swap → zip
                          ├─▶ DriveService → PDF export → Generated Certificates/<Batch ID>/
                          ├─▶ Certificate Registry → authoritative ACTIVE record
                          ├─▶ Form Responses → Cert No, Issue Date, PDF URL, GENERATED, Generated At
                          ├─▶ EmailService → institutional email + PDF attachment + verify link
                          │     └─▶ on failure: EMAIL_FAILED (PDF & Registry preserved for retryEmail)
                          └─▶ AuditService → append-only event record (no tokens/mobile numbers)

Public Verifier (no Google login)
  └─▶ Public Verification Web App (?id=...&token=...)
        └─▶ VerificationService (constant-time token check against Certificate Registry)
              └─▶ VALID | REVOKED | NOT VERIFIED (zero PII or internal IDs exposed)
```

## 2. Modular Service Structure (`src/`)

| Module | Responsibility |
|---|---|
| `Config.gs` | Script Properties keys, 14 exact header constants, batch IDs, status enums, email defaults |
| `SpreadsheetService.gs` | Header-based column mapping, 14-header schema validation, CRUD for `Form Responses`, `Certificate Registry`, `Audit Log`, `Admin Notes` |
| `AuditService.gs` | Append-only audit logging with token/PII redaction guards |
| `ApprovalService.gs` | Participant listing, search/batch filtering, `Approve`/`Reject` transitions, internal admin notes |
| `NumberingService.gs` | `LockService`-guarded global sequential counter persisted in `PropertiesService` and cross-checked with `Certificate Registry` |
| `QrCodeService.gs` | Pure-JS QR Code encoder (Byte mode, EC Level M) + PNG encoder |
| `TemplateService.gs` | Direct OOXML `.docx` unzip, XML-escaped text replacement, `word/media/image4.png` swap, re-zip |
| `DriveService.gs` | Folder provisioning, `.docx` → PDF conversion (primary Drive PDF export + Drive API v3 fallback), temp cleanup, batch storage |
| `VerificationService.gs` | 256-bit token generation, URL building, constant-time `id` + `token` lookup, PII-safe payload |
| `EmailService.gs` | Institutional email formatting, quota guard, duplicate-send guard, independent `retryEmail()` |
| `CertificateService.gs` | Idempotent generation state machine, batch issuance with time-budget guards, `revokeCertificate()` |
| `RecoveryService.gs` | Stale `QUEUED`/`GENERATING` detection, Registry-to-Response reconciliation, orphan PDF checks |
| `Code.gs` | Entrypoints (`doGet`, `onFormSubmit`, `initializeSystem`, authorized Admin RPC wrappers) |
| `admin/` | `Admin.html`, `Admin.css.html`, `Admin.js.html` (Apps Script HTML Service) |
| `verification/` | `Verify.html`, `Verify.css.html`, `Verify.js.html` (Apps Script HTML Service) |

## 3. Deployment Separation

To enforce least privilege and prevent any administrative surface from being exposed publicly:
- **Public Verification Deployment**: `APP_MODE=VERIFY` (or dedicated script deployment), `Execute as: Me`, `Who has access: Anyone`. Serves only `Verify.html` via `doGet(e)` and exposes zero admin RPCs.
- **Admin Dashboard Deployment**: `APP_MODE=ADMIN`, restricted access + server-side `Session.getActiveUser().getEmail()` allowlist validation against `ADMIN_EMAILS`.
