## ADDED Requirements

### Requirement: Publicly accessible certificate verification endpoint
The system SHALL expose a public Google Apps Script Web App verification page accessible without Google login that accepts `id` (Certificate Number) and `token` (Verification Token) query parameters and validates both against `Certificate Registry` using constant-time comparison.

#### Scenario: Valid active certificate verified
- **WHEN** a visitor opens the verification URL with a matching `id` and `token` for an `ACTIVE` record in `Certificate Registry`
- **THEN** the page displays a clear `VALID` status along with Certificate Number, Participant Name, KTU Register Number (if enabled in configuration), Batch, Issue Date, and Certificate Type

#### Scenario: Revoked certificate verified
- **WHEN** a visitor opens the verification URL with a matching `id` and `token` for a `REVOKED` record in `Certificate Registry`
- **THEN** the page displays a clear `REVOKED` status with the revocation date and institutional notice

#### Scenario: Invalid certificate number or verification token
- **WHEN** a visitor opens the verification URL with a missing, malformed, nonexistent `id`, or an incorrect `token`
- **THEN** the page displays `NOT VERIFIED` without revealing whether the certificate number exists

### Requirement: Strict PII redaction and zero administrative exposure
The public verification endpoint SHALL NOT expose verification tokens, participant email addresses, mobile numbers, spreadsheet IDs, Drive folder IDs, internal admin notes, full registry listings, or any administrative functions, and SHALL HTML-escape all rendered values.

#### Scenario: Public page HTML inspection
- **WHEN** the verification page renders any outcome (`VALID`, `REVOKED`, or `NOT VERIFIED`)
- **THEN** the rendered HTML and client-side payload contain no verification token, email address, mobile number, internal IDs, or unescaped user-controlled characters
