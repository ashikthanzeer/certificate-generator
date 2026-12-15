## ADDED Requirements

### Requirement: Participant approval lifecycle
The system SHALL support `Pending`, `Approved`, and `Rejected` values in the `Approval Status` column, defaulting new submissions to `Pending`.

#### Scenario: Approve a pending participant
- **WHEN** an authorized administrator approves a participant submission
- **THEN** the system updates `Approval Status` to `Approved`, stores any optional internal note in `Admin Notes`, and records an `APPROVAL_GRANTED` entry in `Audit Log`

#### Scenario: Reject a pending participant
- **WHEN** an authorized administrator rejects a participant submission
- **THEN** the system updates `Approval Status` to `Rejected`, stores the rejection/internal note in `Admin Notes`, and records an `APPLICATION_REJECTED` entry in `Audit Log`

### Requirement: Strict approval gating for certificate issuance
The system SHALL reject any attempt to generate or email a certificate for a participant whose `Approval Status` is not `Approved`.

#### Scenario: Attempt to generate certificate for Pending participant
- **WHEN** a generation request is made for a participant with `Approval Status` equal to `Pending`
- **THEN** the system SHALL refuse generation, preserve `Generation Status` as `NOT_GENERATED`, and log the rejected attempt

#### Scenario: Attempt to generate certificate for Rejected participant
- **WHEN** a generation request is made for a participant with `Approval Status` equal to `Rejected`
- **THEN** the system SHALL refuse generation and return a clear authorization/validation error

### Requirement: Participant search, batch filtering, and evidence access
The system SHALL allow authorized administrators to view all submissions, inspect uploaded eligibility evidence URLs, filter by `Batch ID` and status, and search by participant name, KTU ID, or email.

#### Scenario: Filter by batch and search by KTU ID
- **WHEN** an administrator filters by `OSM-CET Batch 2` and searches by a participant's KTU ID
- **THEN** the system returns only matching participants from `OSM-CET Batch 2` with their submission details, eligibility screenshot link, approval status, and generation status

### Requirement: Comprehensive privacy-safe audit logging
The system SHALL append an entry to `Audit Log` (with `Timestamp`, `Actor`, `Action`, `Participant Reference`, `Certificate Number`, `Batch`, `Status`, `Details`) for every significant lifecycle event and SHALL NEVER log verification tokens or mobile numbers.

#### Scenario: Audit entry written without sensitive data
- **WHEN** a certificate is generated, emailed, failed, retried, or revoked
- **THEN** `Audit Log` contains an entry identifying the actor, action, certificate number, batch, and outcome, and contains no verification token or participant mobile number
