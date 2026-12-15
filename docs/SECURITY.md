# Security Model — CET IIC OSM Certificate Management System

## 1. Access Control & Endpoint Isolation
- **Public Verification Web App (`APP_MODE=VERIFY`)**: Deployed as *Execute as: Me*, *Who has access: Anyone*. `doGet(e)` serves only `Verify.html`. Administrative functions are blocked at the server boundary (`assertAdminModeAndAuth()`).
- **Admin Dashboard (`APP_MODE=ADMIN`)**: Every admin entrypoint (`doGet` in admin mode and every `admin_*` RPC) calls `assertAuthorizedAdmin()`, which validates `Session.getActiveUser().getEmail()` against the `ADMIN_EMAILS` Script Property allowlist. Unauthorized calls are rejected and logged to `Audit Log`.

## 2. Cryptographic Verification Tokens
- Tokens are generated using `Utilities.computeDigest(SHA_256, uuid1 + uuid2 + timestamp + random + TOKEN_SALT)` encoded as 43-character URL-safe Base64 (`Utilities.base64EncodeWebSafe`).
- Verification requires **both** `Certificate Number` (`id`) and `Verification Token` (`token`), compared with a constant-time string comparison helper to prevent timing side channels.
- Invalid `id` and invalid `token` return the exact same `NOT VERIFIED` response so attackers cannot enumerate valid certificate numbers.

## 3. Privacy & PII Protection
- **Public Verification Page Never Exposes**: Verification token, participant email address, mobile number, spreadsheet ID, Drive folder IDs, PDF File IDs, admin notes, or bulk registry listings.
- **Audit Log Redaction**: `AuditService` strips/blocks verification tokens and never logs participant mobile numbers.
- **Zero Third-Party Token Leakage**: QR codes are generated entirely in-memory inside Apps Script V8; verification URLs are never sent to external QR APIs.

## 4. Injection & XSS Defenses
- **HTML Escaping**: All server- and client-rendered dynamic values in `Verify.html` and `Admin.html` are escaped (`&`, `<`, `>`, `"`, `'`) and inserted via `textContent` where applicable.
- **XML Escaping**: All values substituted into `word/document.xml` are XML-escaped to prevent malformed OOXML or XML injection.
- **CSV Formula Injection Protection**: Downloaded CSV reports prefix values starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with a leading single quote (`'`).

## 5. Concurrency & Integrity
- `LockService.getScriptLock()` serializes certificate number allocation and issuance state transitions (`NOT_GENERATED → QUEUED → GENERATING → GENERATED`) to prevent race conditions and duplicate certificates.
- No credentials, spreadsheet IDs, folder IDs, or secrets are hardcoded in source control; all live configuration resides in `PropertiesService.getScriptProperties()`.
