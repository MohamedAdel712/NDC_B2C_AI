# FlyWT QA Onboarding

## Product shape
FlyWT Web is treated as one website with role-based access. The Portal is the customer-facing B2C surface. An Admin account exposes Settings, from which the Control Panel is opened. A normal user should not see the Admin entry point; direct access authorization must also be verified safely.

## Environments
- Web DEV: `https://ndc-b2c-frontend-dev-app.azurewebsites.net/`
- Mobile STG is out of scope for this initial Web workspace unless explicitly added.

## Test identities
Use locally configured, approved normal-user and admin test accounts. Never put passwords, tokens, OTP secrets or payment card data in Markdown, PRDs, test cases, screenshots or reports. Store credentials only in the local ignored credentials file.

## Safety
Use DEV/STG and approved sandbox payment methods only. Do not perform destructive admin operations, real payments, bulk actions, or irreversible content changes without explicit approval.
