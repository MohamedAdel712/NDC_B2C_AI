# Behavioural Differences

Status BEHAVIOR MISMATCH: 4. Items marked environment-related are caused by DEV vs STG configuration and must be re-tested on a single backend before being treated as mobile defects.

| ID | Feature | Web behaviour | Mobile behaviour | Severity | Evidence | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| WF-047 | Retrieve booking by PNR + email/phone (guest) | Invalid ref: specific "No Bookings found" message + support contacts | Guest tab has PNR + Email/Mobile toggle. Invalid ref: "We couldn't verify your request - Try again in a moment" (generic, misleading) | Low | EV-019 | Valid retrieval not executed (booking data differs between backends) |
| WF-097 | Payment method choice (Pay now by card / Hold now, pay later) | Executed; validation shown | Both options present; "Pay now" preselected; switching to Pay later changes totals | Low | EV-007,EV-034 | Preselection differs; both functional |
| WF-098 | Payment fee / discount / markup shown at payment | Total EGP 19,622.80 equals search price | Payment step adds Discount -3,000, Payment service charge 1,800 (pay later: +650 charge +1,300); payable 3,422.80 vs 1,622.80 shown in results | Medium | EV-034 | Environment-related (dev pricing config). Confirm on same backend |
| WF-104 | Supplier error message mapping | API 409 detail captured; UI text not captured | 409 NDC_CONFLICT shown as "The airline didn't accept some details. Check your travellers" (misleading; API says search again) | Low | EV-037 | Web UI text for the same 409 not captured; API detail differs from mobile copy |
