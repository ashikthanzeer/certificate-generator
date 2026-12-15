## ADDED Requirements

### Requirement: Authorized administrative dashboard access
The system SHALL serve an Apps Script HTML Service administrative dashboard restricted to authorized institutional administrators verified server-side against the configured `ADMIN_EMAILS` allowlist in Script Properties.

#### Scenario: Unauthorized user attempts to access admin dashboard or server RPC
- **WHEN** a user whose email is not in `ADMIN_EMAILS` opens the Admin Dashboard or invokes an administrative server function
- **THEN** the server rejects the request with an authorization error and logs the unauthorized attempt

### Requirement: Dashboard overview metrics
The administrative dashboard SHALL display live summary counts for Total Submissions, Pending Applications, Approved Applications, Rejected Applications, Certificates Generated, Emails Pending/Failed, and Revoked Certificates, with optional batch filtering.

#### Scenario: Overview statistics reflect current spreadsheet state
- **WHEN** an administrator loads the dashboard
- **THEN** the overview cards accurately display aggregate counts across both batches and update when filtered by `OSM-CET Batch 1` or `OSM-CET Batch 2`

### Requirement: Participant and certificate management actions
The administrative dashboard SHALL allow administrators to search participants (by name, KTU ID, email), filter by batch and status, inspect submission details and eligibility screenshot links, approve or reject applications with optional notes, trigger certificate generation, retry failed emails, search issued certificates by number, open generated PDFs, revoke certificates, and run reconciliation.

#### Scenario: Administrator approves and generates certificate from dashboard
- **WHEN** an administrator approves a participant and clicks Generate Certificate in the dashboard
- **THEN** the UI invokes the server-side services, disables duplicate clicks while in progress, refreshes the participant row with the allocated certificate number and PDF link, and displays clear success or error feedback

### Requirement: Batch-wise reporting and CSV export
The administrative dashboard SHALL provide batch-wise statistics (`OSM-CET Batch 1` and `OSM-CET Batch 2`) and allow downloading a properly escaped CSV report of participants or issued certificates.

#### Scenario: Download batch-wise report
- **WHEN** an administrator selects `OSM-CET Batch 1` and clicks Download Report
- **THEN** the dashboard generates and downloads a CSV file containing only `OSM-CET Batch 1` records with proper CSV quoting and formula-injection escaping
