# Deployment Guide — CET IIC OSM Certificate Management System

## Security Best Practice: Dual Deployment Isolation

To guarantee that administrative functions are **never** exposed through the public verification URL, deploy two separate Apps Script projects sharing the same `src/` codebase (or deploy the Public Verification project with `APP_MODE=VERIFY` and the Admin project with `APP_MODE=ADMIN`):

### Deployment 1: Public Verification Web App (Separate Read-Only Project in `public/`)
The Public Verification Web App lives in its own isolated directory (`public/`) with a separate Apps Script Script ID and a strictly read-only OAuth scope (`spreadsheets.readonly`). It contains zero admin, generation, approval, email, or mutation code.

1. Create a **new** standalone Apps Script project (never reuse the Admin Script ID):
   ```bash
   cd public
   clasp create --title "CET IIC Public Certificate Verification" --rootDir src
   ```
   *(Or copy `public/.clasp.json.example` to `public/.clasp.json` and insert your new Public Script ID.)*
2. Push **only** the public project from inside `public/` (cannot affect the Admin project):
   ```bash
   clasp push
   ```
3. Open the Public Apps Script project (`clasp open`) → **Project Settings → Script Properties**, and set:
   - `SPREADSHEET_ID` = `<your existing Google Spreadsheet ID>`
   - `SHOW_KTU_ID_PUBLIC` = `false` *(default; set `true` only if CET IIC approves public display of KTU Register Numbers)*
4. Click **Deploy → New deployment → Web app**:
   - **Description**: `CET IIC Public Certificate Verification v1`
   - **Execute as**: `Me` (account with read access to the spreadsheet)
   - **Who has access**: `Anyone`
5. Copy the resulting Web App URL (`https://script.google.com/macros/s/.../exec`).
6. Set **`VERIFICATION_BASE_URL`** in the **Admin** Apps Script project's Script Properties to this exact Public Web App URL so newly generated certificate QR codes and emails point directly to it.

### Deployment 2: Administrative Dashboard (Restricted)
1. In the Admin Apps Script project, set Script Properties:
   - `APP_MODE` = `ADMIN`
   - `ADMIN_EMAILS` = comma-separated institutional admin emails
   - `VERIFICATION_BASE_URL` = URL from Deployment 1
   - All spreadsheet, template, and Drive folder IDs from [SETUP.md](SETUP.md)
2. Click **Deploy → New deployment → Web app**:
   - **Description**: `CET IIC Admin Dashboard v1`
   - **Execute as**: `Me`
   - **Who has access**: `Anyone within <your Google Workspace domain>` (or `Anyone with Google account`—server-side `assertAuthorizedAdmin()` enforces the `ADMIN_EMAILS` allowlist on every load and RPC).

## Post-Deployment Verification Checklist

Before issuing production certificates, test end-to-end with a single test row:
1. Submit a test response (or add a test row) and verify `Approval Status = Pending` and `Generation Status = NOT_GENERATED`.
2. Open the Admin Dashboard, confirm unauthorized accounts receive `Access Denied`, and authorized admins can view KPIs and participant rows.
3. Approve the test participant and click **Generate**.
4. **Visual PDF Inspection (Important)**: Open the generated PDF from `Generated Certificates/<Batch ID>/` and confirm:
   - Page orientation is A4 Landscape, all logos/signatures are aligned, and all 4 text fields populated cleanly.
   - Check whether Google Drive's server-side DOCX-to-PDF renderer preserved the navy triple page border (`<w:pgBorders>`). If Google's renderer strips the page border, do not silently redesign—consult CET IIC on whether to use an approved outer-table-border template variant or an optional external LibreOffice PDF converter.
5. Scan the printed QR code on a phone (logged out / incognito browser) and confirm:
   - Public verification page displays **VALID** with the correct details and **no** email, mobile number, or token.
   - Modifying one character of `token` in the URL displays **NOT VERIFIED**.
6. Revoke the test certificate with a test reason and confirm the QR code now displays **REVOKED**.
7. Clean up the test row/PDF and reset `CERT_SEQUENCE_COUNTER` to `0` (and remove the test row from `Certificate Registry`) **only before real production issuance begins**.
