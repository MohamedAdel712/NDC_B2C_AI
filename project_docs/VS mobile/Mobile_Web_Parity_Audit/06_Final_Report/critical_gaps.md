# Critical Gaps

No defect was classified Critical; the two High items block the core purchase flow and are environment/supplier related.

| ID | Gap | Severity | Why it matters | Evidence |
| --- | --- | --- | --- | --- |
| BUG-001 | Pay now fails on mobile (DEV backend 500) | High | Card purchases cannot start from mobile on this environment; works on STG web | EV-036 |
| BUG-002 | Hold booking fails on both platforms (409 NDC_CONFLICT) | High | Pay-later cannot be validated anywhere; supplier sandbox | EV-037 |
| ENV-001 | Mobile Staging build points to DEV backend | High (environment) | All data-dependent parity results are indicative only | EV-038 |
| BUG-004/005/006/007/009/010/011/017 | Missing social login, favourites, notification settings, delete account, FAQ, date strip, cancelled tab; fee mismatch | Medium | Feature parity gaps in everyday journeys; delete-account may be a store-policy item | see bug reports |
