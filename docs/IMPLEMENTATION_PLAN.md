# Implementation Plan — CET IIC OSM Certificate Management System

This plan tracks the staged delivery defined in `openspec/changes/cet-iic-osm-certificate-system/tasks.md`:

1. **Stage 1–2 (Completed)**: Repository & `Certificate Format.docx` OOXML inspection, OpenSpec proposal/design/specs/tasks, and governance docs (`PROJECT_ANALYSIS.md`, `ARCHITECTURE.md`, `DATA_SCHEMA.md`, `SECURITY.md`, `IMPLEMENTATION_PLAN.md`).
2. **Stage 4 — Core Services**:
   - `Config.gs`, `SpreadsheetService.gs`, `AuditService.gs`, `initializeSystem()`, `onFormSubmit(e)`
   - `ApprovalService.gs`, `NumberingService.gs`
   - `QrCodeService.gs`, `TemplateService.gs`, `DriveService.gs`
   - `VerificationService.gs`, `EmailService.gs`, `CertificateService.gs`, `RecoveryService.gs`
3. **Stage 5 — Administrative Dashboard**: `Code.gs` admin RPCs + `src/admin/Admin.{html,css.html,js.html}`
4. **Stage 6 — Public Verification Web App**: `Code.gs` public `doGet` + `src/verification/Verify.{html,css.html,js.html}`
5. **Stage 7 — Automated Testing**: Node.js `vm`-based test harness executing production `.gs` code against Google Apps Script mocks covering all 20 required scenarios, including real `Certificate Format.docx` OOXML population.
6. **Stage 8 — Operational Documentation**: `README.md`, `docs/SETUP.md`, `docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`.
