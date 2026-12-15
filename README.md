# CET IIC OSM Certificate Management & Verification System

Institutional certificate approval, generation, email distribution, and public QR-based verification system for the **100-Hour OpenStreetMap (OSM) Student Leadership & Master Trainer Camp** organized by **CET Innovation Centre (CET IIC), College of Engineering Trivandrum** in association with **APJAKTU NSS Cell**.

## Key Features

- **Preserves Authoritative Design**: Populates `Certificate Format.docx` directly via OOXML (`Utilities.unzip` / `Utilities.zip`) without altering fixed text, logos, signatures, or layout, and swaps `word/media/image4.png` with a locally generated QR PNG.
- **Zero External QR APIs**: Pure-JavaScript QR Code + PNG generator inside Google Apps Script V8—verification tokens never leave Google Workspace.
- **Non-Destructive Form Integration**: Uses whitespace-normalized header-based mapping on the existing 14-column `Form Responses` sheet without renaming, reordering, or adding columns.
- **Concurrency-Safe Global Numbering**: Monotonic `CET/IIC/OSM/2026/0001` sequence shared across `OSM-CET Batch 1` and `OSM-CET Batch 2` using `LockService`, `PropertiesService`, and `Certificate Registry` cross-checks. Numbers are never reused, even after revocation.
- **Idempotent Workflow & Recovery**: Enforces `NOT_GENERATED → QUEUED → GENERATING → GENERATED` / `EMAIL_FAILED` / `FAILED` / `REVOKED`, supports independent email retry without regenerating PDFs, and includes `RecoveryService.reconcile()`.
- **Isolated Public Verification**: Publicly accessible verification portal (no Google login required) validating both `id` and 256-bit `token` in constant time with zero PII or internal metadata exposure.

## Project Structure

```text
├── Certificate Format.docx     # Untouched authoritative certificate template
├── src/
│   ├── appsscript.json         # V8 runtime, Drive API v3, least-privilege scopes
│   ├── Code.gs                 # Web app routing, triggers, authorized Admin RPCs
│   ├── Config.gs               # Constants, 14-header schema, Script Properties helpers
│   ├── SpreadsheetService.gs   # Header-based Sheets access & schema validation
│   ├── ApprovalService.gs      # Review workflow, search/filter, internal notes
│   ├── NumberingService.gs     # LockService-guarded global sequential numbering
│   ├── QrCodeService.gs        # Pure-JS QR encoder (EC Level M) + PNG generator
│   ├── TemplateService.gs      # Direct OOXML (.docx) population & QR image swap
│   ├── DriveService.gs         # Drive folder setup, DOCX→PDF export, batch storage
│   ├── VerificationService.gs  # 256-bit tokens, constant-time verification, PII redaction
│   ├── EmailService.gs         # Institutional email delivery, quota guard, retry
│   ├── CertificateService.gs   # Idempotent issuance pipeline & revocation
│   ├── RecoveryService.gs      # Stale lock & registry-to-response reconciliation
│   ├── AuditService.gs         # Append-only audit log with token redaction
│   ├── admin/                  # Admin.html, Admin.css.html, Admin.js.html
│   └── verification/           # Verify.html, Verify.css.html, Verify.js.html
├── tests/
│   ├── gas-mocks.js            # Dependency-free Apps Script mock runtime + real ZIP
│   └── run-tests.js            # 20 automated end-to-end & security test scenarios
├── docs/
│   ├── PROJECT_ANALYSIS.md
│   ├── ARCHITECTURE.md
│   ├── DATA_SCHEMA.md
│   ├── SECURITY.md
│   ├── IMPLEMENTATION_PLAN.md
│   ├── SETUP.md
│   ├── DEPLOYMENT.md
│   └── OPERATIONS.md
├── .clasp.json.example
└── package.json
```

## Local Testing

Requires Node.js >= 18 (zero external npm dependencies):

```bash
npm test
```

## Documentation

- [Setup Guide](docs/SETUP.md) — `clasp`, Google Sheet, Drive folders, Script Properties, and triggers
- [Deployment Guide](docs/DEPLOYMENT.md) — Dual Web App deployment (Public Verification vs. Restricted Admin) and PDF visual check
- [Operations & Recovery Runbook](docs/OPERATIONS.md) — Daily workflow, email retries, revocation, and reconciliation
- [Architecture](docs/ARCHITECTURE.md) | [Data Schema](docs/DATA_SCHEMA.md) | [Security](docs/SECURITY.md)
