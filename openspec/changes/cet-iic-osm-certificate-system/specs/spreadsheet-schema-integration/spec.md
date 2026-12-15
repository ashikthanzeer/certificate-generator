## ADDED Requirements

### Requirement: Non-destructive Form Responses header mapping
The system SHALL integrate with the existing `Form Responses` sheet using dynamic, whitespace-normalized header-based column mapping and SHALL NOT recreate, rename, reorder, delete, or append columns to `Form Responses`.

The 14 required headers are:
1. `Timestamp`
2. `Email address`
3. `Name (As you Required in the Certificte)`
4. `KTU ID`
5. `Mobile Number`
6. `Batch ID`
7. `Upload Screenshot showing eligibility`
8. `Approval Status`
9. `Certificate Number`
10. `Date of Issue`
11. `Certificate PDF URL`
12. `Generation Status`
13. `Generated At`
14. `Last Error`

#### Scenario: Successful schema validation with exact headers
- **WHEN** the system initializes or reads `Form Responses` containing all 14 required headers (even with leading/trailing whitespace differences)
- **THEN** the system resolves every column index by header name without assuming fixed column positions and proceeds normally

#### Scenario: Missing or ambiguous required header
- **WHEN** one or more of the 14 required headers is missing or duplicated in `Form Responses`
- **THEN** the system SHALL abort processing and report the exact missing or ambiguous header names clearly

### Requirement: Supported batch validation
The system SHALL support both `OSM-CET Batch 1` and `OSM-CET Batch 2` based on the `Batch ID` column and SHALL reject unrecognized batch values during certificate issuance.

#### Scenario: Valid batch identification
- **WHEN** a participant row has `Batch ID` equal to `OSM-CET Batch 1` or `OSM-CET Batch 2`
- **THEN** the system accepts the batch for filtering, reporting, and Drive folder routing

#### Scenario: Invalid batch ID rejected
- **WHEN** a participant row has an empty or unrecognized `Batch ID`
- **THEN** certificate generation SHALL fail with a validation error recorded in `Last Error` and `Audit Log`

### Requirement: Managed auxiliary sheets
The system SHALL create and maintain separate `Certificate Registry`, `Audit Log`, and `Admin Notes` sheets in the configured spreadsheet without modifying `Form Responses`.

#### Scenario: First-time system initialization
- **WHEN** an administrator runs system initialization
- **THEN** the system creates `Certificate Registry`, `Audit Log`, and `Admin Notes` with their documented headers if they do not already exist, while leaving `Form Responses` untouched

### Requirement: New form submission initialization
The system SHALL handle new Google Form submissions via an installable `onFormSubmit` trigger by setting default `Approval Status` to `Pending` and `Generation Status` to `NOT_GENERATED` if blank, and recording the submission event in `Audit Log`.

#### Scenario: New form submission arrives
- **WHEN** a participant submits the Google Form creating a new row in `Form Responses`
- **THEN** the system sets `Approval Status` to `Pending`, `Generation Status` to `NOT_GENERATED`, and writes a `FORM_SUBMISSION_DETECTED` entry to `Audit Log`
