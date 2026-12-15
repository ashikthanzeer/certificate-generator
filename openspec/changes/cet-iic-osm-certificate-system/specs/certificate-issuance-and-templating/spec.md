## ADDED Requirements

### Requirement: Concurrency-safe global sequential certificate numbering
The system SHALL allocate certificate numbers in the exact format `CET/IIC/OSM/2026/NNNN` (4-digit zero-padded sequence starting at `0001`) using a single global sequence shared across `OSM-CET Batch 1` and `OSM-CET Batch 2`, protected by `LockService`, persisted in `PropertiesService`, and cross-checked against `Certificate Registry`.

#### Scenario: Sequential allocation across both batches
- **WHEN** a certificate is issued for a Batch 1 participant followed by a Batch 2 participant
- **THEN** the system allocates `CET/IIC/OSM/2026/0001` and `CET/IIC/OSM/2026/0002` consecutively without resetting for Batch 2

#### Scenario: Concurrent generation requests
- **WHEN** two administrators initiate certificate generation simultaneously for two different approved participants
- **THEN** `LockService` serializes number allocation so both participants receive distinct, consecutive certificate numbers with zero duplicates

#### Scenario: Revoked certificate number is never reused
- **WHEN** certificate `CET/IIC/OSM/2026/0001` is revoked and a new certificate is subsequently issued
- **THEN** the new certificate receives the next monotonically increasing number (e.g., `CET/IIC/OSM/2026/0002`), never `CET/IIC/OSM/2026/0001`

### Requirement: Authoritative DOCX template population preserving design
The system SHALL populate a working copy of the existing `Certificate Format.docx` template via direct OOXML archive manipulation without modifying the original template file or altering any fixed certificate wording, logos, signatures, or layout.

The system SHALL replace:
- `CET/IIC/OSM/2026/[XXXX]` with the allocated Certificate Number (XML-escaped)
- `[DD/MM/YYYY]` with the formatted Date of Issue (XML-escaped)
- `[PARTICIPANT FULL NAME]` with the participant's name (XML-escaped)
- `[KTU Register No.]` with the participant's KTU ID (XML-escaped)
- `word/media/image4.png` with a freshly generated PNG QR code encoding the participant's verification URL

#### Scenario: Template populated with XML-special characters and QR PNG
- **WHEN** a certificate is generated for an approved participant whose name contains `&` or `'`
- **THEN** the populated `.docx` contains valid XML-escaped text, retains all 4 original non-QR media assets (`image1.png`, `image2.png`, `image3.jpeg`, `image5.jpeg`), replaces `word/media/image4.png` with the unique QR code PNG, and leaves the source template file untouched

### Requirement: In-memory QR code generation without external APIs
The system SHALL generate the certificate QR code PNG entirely inside Google Apps Script V8 without transmitting verification URLs or tokens to external QR services.

#### Scenario: Local QR code PNG generation
- **WHEN** a verification URL `https://<WEB_APP_URL>?id=<CERT_NO>&token=<TOKEN>` is encoded
- **THEN** the system produces a valid PNG Blob containing a scannable QR code for that exact URL without calling `UrlFetchApp`

### Requirement: Batch-organized Drive PDF storage and registry persistence
The system SHALL convert the populated `.docx` to PDF, store the PDF in the configured Google Drive folder for the participant's batch (`Generated Certificates/OSM-CET Batch 1/` or `Generated Certificates/OSM-CET Batch 2/`), delete any temporary working files, record the certificate in `Certificate Registry`, and update `Form Responses`.

#### Scenario: End-to-end issuance updates Drive, Registry, and Form Responses
- **WHEN** certificate generation succeeds for an approved Batch 1 participant
- **THEN** the PDF is saved in the Batch 1 Drive folder, an `ACTIVE` record with PDF File ID, PDF URL, and verification token is written to `Certificate Registry`, and `Form Responses` is updated with `Certificate Number`, `Date of Issue`, `Certificate PDF URL`, `Generation Status = GENERATED`, and `Generated At`

### Requirement: Idempotent generation state machine
The system SHALL enforce the exact `Generation Status` values (`NOT_GENERATED`, `QUEUED`, `GENERATING`, `GENERATED`, `EMAIL_FAILED`, `FAILED`, `REVOKED`) and SHALL prevent duplicate certificate issuance on repeated clicks or retries.

#### Scenario: Duplicate generation request for already-issued participant
- **WHEN** an administrator clicks Generate for a participant who already has `Generation Status` equal to `GENERATED` or `EMAIL_FAILED` or an active record in `Certificate Registry`
- **THEN** the system SHALL NOT allocate a new certificate number or create a second PDF, and SHALL return the existing certificate reference

#### Scenario: Missing required participant fields
- **WHEN** an approved participant row is missing `Name (As you Required in the Certificte)`, `KTU ID`, `Email address`, or `Batch ID`
- **THEN** the system SHALL reject generation before allocating a certificate number and record the validation error in `Last Error`
