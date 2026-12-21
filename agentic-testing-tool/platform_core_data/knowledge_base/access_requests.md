# Access Requests

| ID | Resource | Module / Workflow | Reason | Permission | Read-only OK? | Blocking? | Status |
|---|---|---|---|---|---|---|---|
| AR-001 | FlyWT Admin account (confirm role of supplied account) | All Admin modules | Admin modules are not visible to a normal user | Authorized Admin | Yes for discovery | Yes (Admin discovery) | Answered: supplied account is full Admin (2026-12-21) |
| AR-002 | Execution safety policy review/approval | Payment, hold, ancillary journeys | Starter policy marks `transaction`/`financial` actions as absolutely Forbidden; sandbox card payments need an explicit decision | Business Owner decision | n/a | Yes (payment/issuance steps) | Partly answered: explicit per-action approval required before any payment or hold |
| AR-003 | Test mailbox / OTP access (if registration or booking emails exist) | Portal auth, booking confirmation | Not yet known whether needed | Read-only | Yes | No | Pending (to be confirmed) |
| AR-004 | API docs (Swagger/OpenAPI/Postman) | Technical observations | Optional, for API-level evidence | Read-only | Yes | No | Pending |

Credentials are never recorded in this file.

## AR-005 (proposed 2026-12-21)
- Resource: a staff account with the "read only" role (or Business Owner permission to create one).
- Purpose: verify permission denial in the Admin UI and direct routes (role matrix status Denied - Verified).
- Required permission: read only; read-only sufficient: yes. Blocking: no (role matrix stays Not Tested until provided).

## AR-005 detail (checkpoint 5)
Safest route to a read-only test account: Admin > Staff > Create user needs Full name, Email (a mailbox that can receive the emailed sign-in code) and Phone, plus a role (the existing "read only" role would be used). Missing information: a dedicated test mailbox. Creating a staff account is outside the current "own records" scope (it grants access and sends e-mail), so it was NOT done. Needed from Business Owner: (a) approve creating one staff user with the existing "read only" role, and (b) provide a test mailbox/OTP route (AR-003) or provide an existing read-only credential via the local credentials file. Until then the matrix stays "configured, not verified". The supplied Admin account will not be used to claim denial.
