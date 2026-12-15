## ADDED Requirements

### Requirement: Institutional email delivery with PDF attachment
The system SHALL send the generated certificate PDF as an email attachment to the participant's `Email address` from `Form Responses`, using configurable institutional templates including participant name, certificate type, certificate number, and public verification link.

#### Scenario: Successful email delivery after PDF generation
- **WHEN** PDF generation and registry persistence complete for an approved participant
- **THEN** the system sends the institutional email with the PDF attachment and verification link, marks `Email Status = SENT` in `Certificate Registry`, keeps `Generation Status = GENERATED`, and logs `EMAIL_SENT` in `Audit Log`

#### Scenario: Email delivery failure does not invalidate certificate
- **WHEN** email delivery throws an error or daily quota is exhausted after PDF generation succeeded
- **THEN** the system preserves the generated PDF and `Certificate Registry` record, sets `Generation Status` to `EMAIL_FAILED`, records the error in `Last Error`, and logs `EMAIL_FAILED` in `Audit Log`

### Requirement: Independent email retry without certificate regeneration
The system SHALL allow administrators to retry email delivery for participants in `EMAIL_FAILED` status using the existing Drive PDF and existing `Certificate Registry` record, and SHALL prevent duplicate sends when `Email Status` is already `SENT` unless explicitly forced with audit logging.

#### Scenario: Retry failed email delivery
- **WHEN** an administrator triggers email retry for a participant in `EMAIL_FAILED` status
- **THEN** the system fetches the existing PDF by `PDF File ID` from `Certificate Registry`, sends the email with the original verification link, updates `Generation Status` to `GENERATED` and `Email Status` to `SENT`, and does NOT allocate a new certificate number or regenerate the PDF

### Requirement: Certificate revocation without number reuse
The system SHALL allow authorized administrators to revoke an issued certificate with a mandatory revocation reason.

#### Scenario: Administrator revokes an active certificate
- **WHEN** an administrator revokes certificate `CET/IIC/OSM/2026/0001` with a reason
- **THEN** the system sets `Validity Status` to `REVOKED` with `Revoked At`, `Revoked By`, and `Revocation Reason` in `Certificate Registry`, sets `Generation Status` to `REVOKED` in `Form Responses`, logs `CERTIFICATE_REVOKED` in `Audit Log`, and never reuses the revoked number

### Requirement: Interrupted operation recovery and reconciliation
The system SHALL provide a reconciliation operation that detects and safely recovers inconsistent states caused by script timeouts, partial failures, or duplicate triggers.

#### Scenario: Recover row stuck in GENERATING after timeout
- **WHEN** reconciliation runs and finds a row stuck in `QUEUED` or `GENERATING` beyond the staleness threshold (e.g., 10 minutes) with no matching registry record
- **THEN** the system resets `Generation Status` to `FAILED` with an explanatory `Last Error` and logs the recovery action so an administrator can safely retry

#### Scenario: Reconcile registry record missing from Form Responses
- **WHEN** reconciliation runs and finds an `ACTIVE` record in `Certificate Registry` whose corresponding `Form Responses` row still shows `GENERATING` or `NOT_GENERATED`
- **THEN** the system synchronizes `Certificate Number`, `Date of Issue`, `Certificate PDF URL`, and `Generation Status` (`GENERATED` or `EMAIL_FAILED`) back to `Form Responses` without issuing a duplicate certificate
