# Setup Guide — CET IIC OSM Certificate Management System

## Prerequisites

- Google account (Google Workspace institutional account recommended for 1,500 emails/day quota; standard Gmail is limited to 100 emails/day).
- Existing Google Form linked to a Google Sheet containing the `Form Responses` tab with the exact 14 required headers.
- Node.js >= 18 and `@google/clasp` installed globally (`npm install -g @google/clasp`).

## Step 1: Connect Local Repository to Apps Script via `clasp`

1. Authenticate with `clasp`:
   ```bash
   clasp login
   ```
2. Copy `.clasp.json.example` to `.clasp.json` (ignored by git):
   - **If using an existing Apps Script project**: replace `YOUR_APPS_SCRIPT_PROJECT_ID` with its Script ID (found under *Project Settings* in the Apps Script editor).
   - **If creating a new standalone project**: run `clasp create --title "CET IIC OSM Certificate Management" --rootDir src`.
3. Push source files:
   ```bash
   npm run push
   ```

## Step 2: Provision Google Drive Folders & Upload Template

1. Open the Apps Script editor (`clasp open`), select `setupDriveStructure`, and run it (optionally passing a parent folder ID, or run with no arguments to create `CET IIC OSM Certificate Management/` in My Drive).
2. Confirm the created folders in Google Drive:
   - `CET IIC OSM Certificate Management/Templates/`
   - `CET IIC OSM Certificate Management/Generated Certificates/OSM-CET Batch 1/`
   - `CET IIC OSM Certificate Management/Generated Certificates/OSM-CET Batch 2/`
   - `CET IIC OSM Certificate Management/Logs/`
3. Upload the untouched `Certificate Format.docx` into `Templates/` **as a `.docx` file** (do **not** convert it to a Google Doc).
4. Copy the Drive File ID of the uploaded `Certificate Format.docx` from its URL (`https://drive.google.com/file/d/<FILE_ID>/view`).

## Step 3: Configure Script Properties

In Apps Script Editor → **Project Settings → Script Properties**, add:

| Property | Example / Value | Required |
|---|---|---|
| `SPREADSHEET_ID` | `1AbC...` (ID of existing Google Sheet) | Yes |
| `TEMPLATE_FILE_ID` | `1XyZ...` (File ID of uploaded `Certificate Format.docx`) | Yes |
| `ROOT_FOLDER_ID` | Auto-set by `setupDriveStructure()` | Yes |
| `BATCH_1_FOLDER_ID` | Auto-set by `setupDriveStructure()` | Yes |
| `BATCH_2_FOLDER_ID` | Auto-set by `setupDriveStructure()` | Yes |
| `ADMIN_EMAILS` | `coordinator@cet.ac.in,admin@cet.ac.in` | Yes |
| `VERIFICATION_BASE_URL` | Deployed Public Verification Web App URL (set after Deployment Step 1) | Yes |
| `APP_MODE` | `ADMIN` (for Admin project) or `VERIFY` (for Public Verification project) | Yes |
| `SHOW_KTU_ID_PUBLIC` | `true` (or `false` to hide KTU ID on public page) | Optional |
| `EMAIL_SENDER_NAME` | `CET Innovation Centre (CET IIC)` | Optional |
| `EMAIL_REPLY_TO` | `iic@cet.ac.in` | Optional |

## Step 4: Validate Spreadsheet Schema & Initialize Auxiliary Sheets

Run `initializeSystem()` once from the Apps Script Editor:
- Validates that all 14 exact headers exist in `Form Responses` (aborts with a clear list if any are missing or duplicated).
- Creates `Certificate Registry`, `Audit Log`, and `Admin Notes` sheets with frozen header rows.
- Never modifies `Form Responses`.

## Step 5: Install the `onFormSubmit` Trigger

In Apps Script Editor → **Triggers → Add Trigger**:
- Function to run: `onFormSubmit`
- Event source: `From spreadsheet`
- Event type: `On form submit`
- Save and grant permissions.
