## Context

### Repository Discovery (Stage 1 Inspection)

The repository (`c:\Users\ashik_rqf6ipg\Downloads\certificate-generator`) currently contains:
- `Certificate Format.docx` — the single, authoritative certificate template (committed in `54144e0`).
- `openspec/` and `.agent/` — OpenSpec configuration and workflow skills.
- **No** existing Google Apps Script files (`.gs`, `.html`, `appsscript.json`), **no** `.clasp.json`, **no** `package.json`, and **no** existing documentation.
- Local CLI tooling verified available: `node`, `npm`, `clasp`, `openspec`.

### Authoritative DOCX Template Analysis (`Certificate Format.docx`)

Direct inspection of `word/document.xml`, `word/_rels/document.xml.rels`, and `word/media/*` reveals:
- **Page Setup**: A4 Landscape (`w:w="16834"`, `w:h="11909"` twips = `11.69" × 8.27"`), margins `0.5"` top/bottom and `0.55"` left/right.
- **Page Border**: Triple navy border (`w:val="triple"`, `sz="18"`, `space="20"`, `#1B365D`, `offsetFrom="page"`).
- **Structure**: 4 layout tables, 0 textboxes (`w:txbxContent`), 0 VML shapes, 5 embedded images (`rId8`–`rId12`):
  - **Table 0 (Top Metadata Bar, `#EAF1F8` fill)**:
    - Left cell: `Certificate No.: CET/IIC/OSM/2026/[XXXX]` (Calibri 9.5pt Bold `#1B365D`, single unbroken `<w:t>` run).
    - Right cell: `Date of Issue: [DD/MM/YYYY]` (Calibri 9.5pt Bold `#1B365D`, right-aligned, single unbroken `<w:t>` run).
  - **Table 1 (Institutional Header)**:
    - Left cell: CET crest (`rId8` → `word/media/image1.png`, 0.95" × 1.06", anchored).
    - Center cell: Fixed institutional titles (`COLLEGE OF ENGINEERING TRIVANDRUM (CET)`, `CET INNOVATION CENTRE`, `INSTITUTION'S INNOVATION COUNCIL (IIC)`, `In association with APJ Abdul Kalam Technological University (APJAKTU) NSS Cell`).
    - Right cell: IIC circular logo (`rId9` → `word/media/image2.png`, 1.02" × 1.02", anchored).
  - **Table 2 (Title Banner, `#1B365D` fill, `#D99B26` gold top/bottom borders)**:
    - `CERTIFICATE OF COMPLETION OF LEADERSHIP CAMP` (Georgia 20pt Bold `#FFFFFF`)
    - `100-HOUR OPENSTREETMAP (OSM) STUDENT LEADERSHIP & MASTER TRAINER CAMP` (Calibri 11.5pt `#FFD166`)
  - **Body Paragraphs**:
    - `This is to certify that` (Georgia 12.5pt `#444444`)
    - `[PARTICIPANT FULL NAME]` (Georgia 16pt `#157347`, single unbroken `<w:t>` run)
    - `Register No.: [KTU Register No.]` (Calibri 12pt, `[KTU Register No.]` in `#1B365D`, single unbroken `<w:t>` run)
    - Fixed body paragraph (Georgia 12pt, justified, mixed colors) — preserved verbatim.
  - **Table 3 (Signatures & QR Code Footer)**:
    - Left cell: Signature 1 (`rId10` → `word/media/image3.jpeg`, inline 1.04" × 0.69") + `Prof. Ratheesh S / Coordinator, Mapathon Project / APJAKTU NSS Cell`.
    - Center cell: **QR Code Placeholder** (`rId11` → `word/media/image4.png`, anchored 1.16" × 1.14", positioned in center cell).
    - Right cell: Signature 2 (`rId12` → `word/media/image5.jpeg`, inline 1.25" × 0.63") + `Dr. Joy Varghese V M / Coordinator, CET Innovation Centre / College of Engineering Trivandrum`.

### Existing Spreadsheet Integration Constraint

The existing Google Form writes to sheet `Form Responses` with **14 exact, immutable headers** (including the existing typo `Name (As you Required in the Certificte)`). We must never rename, reorder, delete, or append columns to `Form Responses`. All reads/writes must resolve columns dynamically by normalized header name and fail fast on initialization if any of the 14 required headers is missing or duplicated.

## Goals / Non-Goals

**Goals:**
- Preserve `Certificate Format.docx` visually and textually while dynamically populating Participant Name, KTU Register Number, Certificate Number, Date of Issue, and QR Code.
- Guarantee concurrency-safe, monotonic global certificate numbering (`CET/IIC/OSM/2026/0001`) shared across `OSM-CET Batch 1` and `OSM-CET Batch 2` with zero duplicates or reuse.
- Enforce strict approval gating (`Approved` only), idempotent issuance, independent email retry, revocation, and recovery/reconciliation.
- Provide a secure public verification web app (no Google login required, zero PII/internal data leakage) isolated from administrative functions.
- Provide a clean, responsive Apps Script HTML Service Admin Dashboard and batch-wise reporting.
- Keep the entire runtime within Google Apps Script V8 + Google Workspace (Sheets, Drive, Gmail/MailApp) with local `clasp` workflow and automated Node.js unit tests.

**Non-Goals:**
- Recreating the Google Form, `Form Responses` sheet, or redesigning the certificate in HTML/Google Docs.
- External servers, third-party databases, React/Next.js frontends, or external QR-code APIs that leak verification tokens.
- Modifying or overwriting the original `Certificate Format.docx` file.

## Decisions

### 1. DOCX Template Processing: Direct OOXML (ZIP) Manipulation + Drive PDF Export
- **Decision**: Read the untouched `.docx` template from Drive as a Blob, extract its entries in memory using `Utilities.unzip(blob)`, perform XML-escaped placeholder replacement on `word/document.xml` for the 4 unbroken placeholder strings (`CET/IIC/OSM/2026/[XXXX]`, `[DD/MM/YYYY]`, `[PARTICIPANT FULL NAME]`, `[KTU Register No.]`), replace the bytes of `word/media/image4.png` with the generated QR code PNG Blob (preserving its exact `rId11` relationship, `1.16" × 1.14"` dimensions, and anchor placement), and re-zip via `Utilities.zip(blobs)`.
- **PDF Conversion Strategy**:
  1. Primary: Save the populated `.docx` as a temporary file in Drive and export to PDF via `DriveApp.getFileById(tempDocxId).getAs(MimeType.PDF)` (or Drive API v3 conversion), then move/save the resulting PDF into `Generated Certificates/<Batch ID>/` and trash the temporary file.
  2. Fallback (if direct `.docx` `getAs(MimeType.PDF)` is unsupported in the target Workspace environment): Convert the populated `.docx` via Drive API v3 (`Drive.Files.create` with `mimeType: 'application/vnd.google-apps.document'`) into a temporary Google Doc, export as `application/pdf`, and immediately delete the temporary Google Doc.
- **Why not edit directly in Google Docs (`DocumentApp`)?**: Converting `.docx` to a permanent Google Doc template loses `<w:pgBorders>` (the navy triple page border) and risks shifting anchored logos (`image1.png`, `image2.png`) and the anchored QR code (`image4.png`). Manipulating the OOXML archive directly keeps the populated `.docx` 100% faithful to Word's original layout and isolates any rendering nuance solely to the PDF conversion step (which can even be upgraded later to a LibreOffice/Cloud Run converter without changing any template logic).

### 2. In-Memory Pure-JS QR Code PNG Generator (Zero External APIs)
- **Decision**: Implement a lightweight, self-contained QR Code encoder (Byte mode, Error Correction Level M, Version auto-select) + minimal PNG encoder (using `Utilities.newBlob` + CRC32 + zlib/deflate) directly in `src/QrCodeService.gs`.
- **Alternatives Considered**: Google Charts API (deprecated/shut down), third-party QR APIs (`api.qrserver.com`, `quickchart.io`). Rejected because sending verification URLs containing secret tokens to third-party servers violates security requirements and creates an external availability dependency.

### 3. Spreadsheet Data Model & Non-Destructive Admin Metadata
- **Decision**: Keep `Form Responses` strictly at its 14 existing columns. Create three managed sheets in the same spreadsheet:
  1. `Certificate Registry` — authoritative source for verification and issuance state:
     - `Certificate Number`, `Verification Token Hash` (or `Verification Token` — see Decision 5), `Participant Name`, `KTU ID`, `Batch ID`, `Email`, `Issue Date`, `PDF File ID`, `PDF URL`, `Validity Status` (`ACTIVE` | `REVOKED`), `Email Status` (`PENDING` | `SENT` | `FAILED`), `Generated At`, `Generated By`, `Revoked At`, `Revoked By`, `Revocation Reason`, `Source Row Key`.
  2. `Audit Log` — append-only structured event log:
     - `Timestamp`, `Actor`, `Action`, `Participant Reference`, `Certificate Number`, `Batch`, `Status`, `Details` (never logs verification tokens or mobile numbers).
  3. `Admin Notes` (or participant metadata sheet keyed by `Source Row Key` = `Timestamp + Email + KTU ID`) — stores optional internal administrative notes and approval metadata (`Reviewed By`, `Reviewed At`, `Internal Note`) **without** adding columns to `Form Responses`.
- **Why**: Satisfies the strict constraint of never adding/modifying columns in `Form Responses` while still supporting internal administrative notes and full auditability.

### 4. Concurrency-Safe Global Numbering
- **Decision**: `NumberingService.allocateNextNumber()` acquires `LockService.getScriptLock()` (`waitLock(30000)`), reads `CERT_SEQUENCE_COUNTER` from `PropertiesService.getScriptProperties()`, cross-checks against the highest numeric suffix present in `Certificate Registry` (protecting against manual property resets or partial crashes), increments by 1, writes back to Script Properties, and returns `CET/IIC/OSM/2026/${String(next).padStart(4, '0')}`.
- **Why**: Guarantees strictly monotonic, globally unique numbering across `OSM-CET Batch 1` and `OSM-CET Batch 2`, immune to row deletions, revocations, or concurrent clicks.

### 5. Verification Token Security & Endpoint Isolation
- **Decision**:
  - Generate 256-bit cryptographically unpredictable tokens using `Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now() + ':' + secretSalt)` encoded with `Utilities.base64EncodeWebSafe(...)` (yielding a 43-character URL-safe token, unguessable even if `Certificate Number` is known).
  - Store a **SHA-256 hash** of the token (or the token itself only if required for admin re-sending verification links — wait: if an admin retries email delivery later, the email must include the verification link! Therefore, either store the verification token encrypted/protected in `Certificate Registry` which is strictly private to admins, OR derive a deterministic HMAC-SHA256 verification token `HMAC(SECRET_KEY, certificateNumber)` using a 256-bit secret key stored ONLY in `PropertiesService.getScriptProperties()`, while still recording `Token Fingerprint` in the registry!).
  - **Best of both worlds**: Using `HMAC-SHA256(ScriptProperties.TOKEN_SECRET, certificateNumber + ':' + randomNonce)` where `randomNonce` is stored in `Certificate Registry` (or storing the generated high-entropy token in the private `Certificate Registry` sheet and comparing in constant time): storing the generated 32-byte URL-safe token in the private `Certificate Registry` sheet (never exposed publicly, never logged in `Audit Log`, never rendered on the verification page) is transparent, auditable by the registry sheet, and allows independent email retries to reconstruct the exact verification URL without needing a separate secret rotation problem. We will also use constant-time string comparison in `VerificationService`.
  - **Endpoint Isolation**: Deploy two separate Apps Script Web App entrypoints (or a dedicated lightweight `verification-webapp/` Apps Script project bound only to read `Certificate Registry` by Spreadsheet ID, deployed as *Execute as: Me*, *Who has access: Anyone*) vs. the Admin Dashboard (deployed as *Who has access: Anyone within domain / specific Google accounts* + server-side `Session.getActiveUser().getEmail()` allowlist check against `ADMIN_EMAILS` in Script Properties). If deployed from a single script project, enforce strict route/surface separation where `doGet(e)` only serves public verification on the public deployment (`APP_MODE=VERIFY`) and refuses all admin RPCs unless the caller is in `ADMIN_EMAILS`. Providing a clean dual-deployment guide (separate Verification script deployment vs. Admin script deployment) guarantees zero administrative surface exposure on the public endpoint.

### 6. Idempotent Generation State Machine & Recovery
- **Decision**: Enforce transitions under `LockService`:
  - Eligibility check: `Approval Status === 'Approved'` AND `Generation Status` in `['NOT_GENERATED', 'FAILED']` (empty treated as `NOT_GENERATED`).
  - Transition: `NOT_GENERATED` → `QUEUED` → `GENERATING`.
  - Before allocating a new number, check `Certificate Registry` for an existing active record for that participant (`Email` + `KTU ID` + `Batch ID`). If one already exists, refuse duplicate issuance and reconcile the response row.
  - On PDF creation + Registry write success: update `Form Responses` (`Certificate Number`, `Date of Issue`, `Certificate PDF URL`, `Generation Status = GENERATED`, `Generated At`, clear `Last Error`).
  - Then attempt email delivery: if email succeeds, mark `Email Status = SENT` in registry and log `EMAIL_SENT`; if email fails, set `Generation Status = EMAIL_FAILED` and `Last Error`, preserving the generated PDF and registry record so `retryEmail()` sends the existing PDF without regenerating.
  - `RecoveryService.reconcile()` scans for:
    1. Rows stuck in `QUEUED` or `GENERATING` older than 10 minutes (script timeout).
    2. Registry records whose `Form Responses` row was not updated (crash between registry write and response sheet update).
    3. Drive PDFs generated with a matching certificate number but missing registry/row update.
    4. `EMAIL_FAILED` records eligible for retry.

### 7. Modular Architecture & Local Testing
- **Decision**: Organize `src/` into cohesive `.gs` service modules (`Config.gs`, `SpreadsheetService.gs`, `ApprovalService.gs`, `NumberingService.gs`, `QrCodeService.gs`, `TemplateService.gs`, `DriveService.gs`, `CertificateService.gs`, `VerificationService.gs`, `EmailService.gs`, `AuditService.gs`, `RecoveryService.gs`, `Code.gs`) plus `src/admin/` and `src/verification/` HTML Service templates. Provide a Node.js test suite (`tests/`) using lightweight mocks for `SpreadsheetApp`, `DriveApp`, `GmailApp`/`MailApp`, `LockService`, `PropertiesService`, and `Utilities` (using Node's `zlib`/`crypto` to exercise the real OOXML unzip/zip and QR PNG pipeline!) so all 20 required scenarios are verifiably tested locally.

## Risks / Trade-offs

- **[Risk] Google Drive / Google Docs PDF renderer may drop `<w:pgBorders>` (the navy triple page border) or slightly adjust `wp:anchor` image offsets when converting `.docx` to PDF.**
  → **Mitigation**: Direct OOXML manipulation guarantees the populated `.docx` itself is 100% faithful. During Stage 8 deployment verification, test both `DriveApp.getFileById(docxId).getAs(MimeType.PDF)` and Drive API v3 conversion on a real sample. Document the visual comparison clearly; if Google's renderer strips page borders, present the user with two explicit options (an approved outer-table-border template variant or an optional Cloud Run LibreOffice PDF converter) rather than silently altering the design.
- **[Risk] Apps Script 6-minute execution limit during bulk certificate generation.**
  → **Mitigation**: Process certificates individually or in bounded batches (e.g., max 5–10 per invocation) with per-participant lock release and resumable `QUEUED` state so timeouts never corrupt state.
- **[Risk] GmailApp / MailApp daily sending quotas (100/day on consumer `@gmail.com`, 1,500/day on Google Workspace).**
  → **Mitigation**: Check `MailApp.getRemainingDailyQuota()` before sending; if exhausted, transition cleanly to `EMAIL_FAILED` with a clear `Last Error` message so admins can retry the next day without regenerating certificates.
- **[Risk] Apps Script Web App "Execute as Me" + "Anyone" deployment for Admin Dashboard could expose admin functions if misconfigured.**
  → **Mitigation**: Separate the Public Verification deployment from the Admin deployment, enforce server-side `Session.getActiveUser().getEmail()` allowlist validation on every admin endpoint, and never register admin functions in the public verification entrypoint.
- **[Risk] Participant names with XML special characters (`&`, `<`, `>`, `"`, `'`) breaking `word/document.xml`.**
  → **Mitigation**: Strictly XML-escape all interpolated strings before writing `word/document.xml`, and verify XML well-formedness in unit tests.

## Migration Plan

1. Initialize local project structure (`src/`, `tests/`, `docs/`, `appsscript.json`, `.clasp.json.example`, `package.json`, `.gitignore`) without modifying `Certificate Format.docx`.
2. Run all 20 unit/integration test scenarios locally via `npm test`.
3. Provision Drive folder hierarchy (`CET IIC OSM Certificate Management/` with `Templates/`, `Generated Certificates/OSM-CET Batch 1/`, `Generated Certificates/OSM-CET Batch 2/`, `Logs/`) and upload untouched `Certificate Format.docx` into `Templates/`.
4. Push code via `clasp push`, configure Script Properties (`SPREADSHEET_ID`, `TEMPLATE_FILE_ID`, `BATCH_1_FOLDER_ID`, `BATCH_2_FOLDER_ID`, `ADMIN_EMAILS`, `VERIFICATION_BASE_URL`, etc.), and run `initializeSystem()` to validate the 14 `Form Responses` headers and create `Certificate Registry`, `Audit Log`, and `Admin Notes` sheets.
5. Install the `onFormSubmit` installable trigger for automatic `Pending` / `NOT_GENERATED` initialization and audit logging on new form submissions.
6. Deploy Public Verification Web App (`Anyone`, no login) and Admin Dashboard Web App (restricted + allowlist), then run end-to-end verification with a test participant row before issuing production certificates.

## Open Questions

The following configuration values are not present in the repository and must be confirmed or provided before live deployment (clear placeholders will be used in code/config until then):
1. **Existing Apps Script Project**: Is there an existing Google Apps Script project (Script ID) already bound to the response spreadsheet, or should we create a new standalone/bound Apps Script project via `clasp`?
2. **Google Spreadsheet ID**: What is the Spreadsheet ID of the existing Google Sheet containing `Form Responses`?
3. **Google Drive Folder Configuration**: Should the system auto-create the `CET IIC OSM Certificate Management/` folder tree under a provided parent folder ID, or do you already have existing Drive folder IDs?
4. **Institutional Email Sender**: Which Google account / Workspace alias will send certificates (determines `MailApp` daily quota: 100/day consumer vs. 1,500/day Workspace, and whether `from` alias configuration is needed)?
5. **Public Verification — KTU Register Number Display**: Confirm whether `KTU Register Number` should be displayed publicly on the verification page (e.g., full KTU ID vs. masked/omitted).
6. **Administrator Access List**: Which institutional Google account emails should be authorized to access the Admin Dashboard?
