# Run Configuration — FlyWT Web

## Application
- Name: FlyWT Web
- Type: Single website with role-based Admin and Portal surfaces
- Environment: DEV
- Base URL: https://ndc-b2c-frontend-dev-app.azurewebsites.net/
- Scope: Web UI + API, subject to available approved test endpoints and accounts

## Surfaces
- Portal: customer-facing B2C experience
- Admin: Control Panel exposed to Admin role through Settings

## Test accounts
- Normal user account: available locally (do not write credentials here)
- Admin account: available locally (do not write credentials here)
- Payment: use provider-approved sandbox/test flow only

## Initial framework direction
- Playwright + TypeScript + Page Object Model (confirm against the actual application and team standard before generating code).
- Desktop browser first; add mobile viewport coverage after the responsive baseline is discovered.

## Initial module inventory
See `project_docs/Admin/` and `project_docs/Portal/`. These lists are discovery candidates, not approved requirements.
