# Project Analysis — CET IIC OSM Certificate Management System

## 1. Repository Discovery Summary

Inspection of the repository confirmed the following baseline state prior to implementation:
- **Authoritative Certificate Template**: `Certificate Format.docx` (committed in `54144e0`). No other template files exist.
- **Apps Script / Web App Assets**: None pre-existing.
- **Local Tooling**: `node`, `npm`, `clasp`, and `openspec` available.

## 2. Authoritative DOCX Template Inspection (`Certificate Format.docx`)

Direct OOXML inspection (`word/document.xml`, `word/_rels/document.xml.rels`, `word/media/*`) confirmed:

| Property | Value |
|---|---|
| Page Size & Orientation | A4 Landscape (`16834 × 11909` twips = `11.69" × 8.27"`) |
| Margins | Top/Bottom `720` twips (`0.5"`), Left/Right `792` twips (`0.55"`) |
| Page Border | Triple navy border (`w:val="triple"`, `sz="18"`, `#1B365D`, `offsetFrom="page"`) |
| Structural Elements | 4 layout tables, `0` textboxes (`w:txbxContent`), `0` VML shapes |
| Embedded Images | 5 media files (`image1.png`–`image5.jpeg`) |

### Media Inventory
- `word/media/image1.png` (`rId8`): CET crest/emblem (0.95" × 1.06", anchored in Table 1 left cell)
- `word/media/image2.png` (`rId9`): Institution's Innovation Council logo (1.02" × 1.02", anchored in Table 1 right cell)
- `word/media/image3.jpeg` (`rId10`): Signature of Prof. Ratheesh S (1.04" × 0.69", inline in Table 3 left cell)
- `word/media/image4.png` (`rId11`): **QR Code Placeholder** (1.16" × 1.14", anchored in Table 3 center cell)
- `word/media/image5.jpeg` (`rId12`): Signature of Dr. Joy Varghese V M (1.25" × 0.63", inline in Table 3 right cell)

### Exact Dynamic Placeholders (Single Unbroken `<w:t>` Runs)
1. `CET/IIC/OSM/2026/[XXXX]` — Certificate Number (Table 0, left cell, Calibri 9.5pt Bold `#1B365D`)
2. `[DD/MM/YYYY]` — Date of Issue (Table 0, right cell, Calibri 9.5pt Bold `#1B365D`)
3. `[PARTICIPANT FULL NAME]` — Participant Full Name (Body, Georgia 16pt `#157347`)
4. `[KTU Register No.]` — KTU Register Number (Body, Calibri 12pt `#1B365D`)
5. `word/media/image4.png` — Unique Verification QR Code PNG

All fixed institutional wording, logos, signatures, colors, and table layouts remain completely unaltered.

## 3. Existing Google Form & Spreadsheet Constraints

- Target response sheet: `Form Responses` (exact 14 columns, including original spelling `Name (As you Required in the Certificte)`).
- Strict non-destructive rule: never recreate, rename, reorder, delete, or append columns to `Form Responses`.
- All access uses whitespace-normalized header-based column mapping with startup validation.
- Supported batches: `OSM-CET Batch 1` and `OSM-CET Batch 2` sharing one monotonic global certificate sequence (`CET/IIC/OSM/2026/0001`).

## 4. Technical Constraints Identified

1. **Google Docs DOCX Importer & Page Borders**: Converting `.docx` into a permanent Google Docs template strips `<w:pgBorders>` (the navy triple page border) and may shift anchored images. Therefore, template population is performed via direct OOXML ZIP manipulation (`Utilities.unzip` / `Utilities.zip`), keeping the populated `.docx` 100% faithful. Visual verification of Google Drive's PDF conversion output is required during deployment.
2. **External QR APIs Prohibited**: Third-party QR APIs would expose secret verification tokens and create external availability risks. QR PNG generation is implemented locally in pure JavaScript inside Apps Script V8.
3. **Apps Script Execution & Email Quotas**: 6-minute script execution limit and Gmail/MailApp daily quotas (100/day consumer, 1,500/day Workspace) require bounded batch issuance, quota checks, and independent email retry.
