# FlyWT QA Project Map

This is a **QA documentation and automation workspace**, not a copy of the FlyWT application source code.

## Application split
- **Admin**: role-gated Control Panel reached from Settings after signing in with an Admin account.
- **Portal**: customer-facing B2C experience.
- **Shared**: cross-surface flows, authentication/authorization, common components, API contracts and shared business rules.

Admin and Portal are treated as two surfaces of the **same website**, not two separate applications.

## Evidence status
- Admin module names below are taken from the supplied Control Panel screenshot. Their internal pages, submodules and behavior are **not yet discovered**.
- Portal module names are an initial discovery checklist, not a verified inventory. Confirm, rename, split or remove them during live exploration.
- Do not turn observed bugs into requirements. Record intended behavior from approved requirements and record deviations as findings/defects.

## Where artifacts live
- `project_docs/`: human-readable taxonomy, discovery notes and module indexes.
- `agentic-testing-tool/platform_core_data/knowledge_base/`: project-wide approved requirements and configuration.
- `agentic-testing-tool/platform_core_data/modules/`: official Agentic module workspaces created/managed by Module Manager. Stage outputs such as Project Context, Discovery, Test Design and Automation reports live here.
- `agentic-testing-tool/platform_core_data/runs/`: immutable execution evidence and run reports.
- `tests/e2e/`: the single automation source root, split by Admin and Portal.

## Suggested order
1. Confirm the role model and safe test accounts.
2. Run Project Context and approve the module inventory.
3. Explore Portal modules with a normal user.
4. Explore Admin modules with an Admin user, including access-control checks.
5. Design test cases per approved module.
6. Automate approved happy paths and regression scenarios.
