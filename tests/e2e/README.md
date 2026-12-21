# Playwright Automation Root

This is the proposed single automation root. Keep Admin and Portal suites separated while sharing fixtures, API clients, data builders and utilities.

```text
tests/e2e/
  admin/       # Admin module specs
  portal/      # Portal module specs
  shared/      # cross-surface/auth/booking lifecycle specs
  pages/       # Page Objects, grouped by surface
  fixtures/    # browser and account fixtures (no secrets)
  data/        # non-secret test data
  utils/       # helpers
```

Do not generate tests until the relevant module's Discovery and Test Design stages are approved. Configure and establish this folder as the platform Automation Root through the platform CLI before the Automation stage.
