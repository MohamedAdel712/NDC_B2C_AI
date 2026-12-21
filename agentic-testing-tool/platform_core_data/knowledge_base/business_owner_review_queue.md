# Business Owner Review Queue — FlyWT B2C PRD

**DRAFT — PENDING BUSINESS OWNER REVIEW.** The question text and the answers live only in `business_clarifications.md`. Answer there (or reply and I will record it). Interpretations are listed only where evidence supports them; none is assumed.

Priority order: 1 BC-010 · 2 BC-031 · 3 BC-035 · 4 BC-037 · 5 BC-041 (BC-037 and BC-041 are linked; deciding BC-037 may settle BC-041).

---

## 1. BC-010 — Ticketed vs Booked
- **Observed:** T-01 (approved payment). Portal confirmation and My trips show "Ticketed". Admin shows "Booked"; airline order status is Booked; no ticketing event in History. Send/Download ticket in Admin are marked "Soon".
- **Why it matters:** The status drives the customer message, the Admin workflow and the reports; Admin has separate Booked, Partially Ticketed, Ticketed and Ticketing Failed statuses.
- **Evidence:** `test_booking_log.md` T-01; `booking_lifecycle.md`; REQ-PORTAL-018, REQ-SHARED-001, REQ-SHARED-003.
- **Possible interpretations (evidence-supported only):** (a) Portal maps a successful payment to "Ticketed" by design while Admin shows the supplier order status; (b) Admin has not yet received a ticketing event and Portal is ahead of it. Evidence cannot distinguish them.
- **Decision needed:** What does each of Booked and Ticketed mean, and at what event should the Portal show each?

## 2. BC-031 — Fees in the discount base
- **Observed:** Card fee EGP 1,800 is added after the coupon and was not discounted in the Portal price panel; payment link adds 1,300. Admin coupons offer "Total fare" or "Base fare". BR-001 (confirmed) says fees are applied per their own rules but not what those rules are.
- **Why it matters:** Decides final payable amounts and the Admin/report totals; changes coupon and discount calculations.
- **Evidence:** `pricing_discovery.md`; REQ-SHARED-008, 009, 010; KO-008.
- **Possible interpretations:** (a) fees are never part of any discount base (matches what is observed); (b) fees are part of the base for Total-fare coupons. Only (a) has been observed.
- **Decision needed:** Which components belong to the discount base and the coupon base, and does "Total fare" include fees?

## 3. BC-035 — When coupon usage is consumed
- **Observed:** QAT521, 522, 523 show 0 used after all attempts; no redemption was possible (KO-001). Admin help text says holds take none.
- **Why it matters:** Defines usage-limit enforcement, abuse protection, and what happens on failed or abandoned payments.
- **Evidence:** `pricing_discovery.md`; coupons list; REQ-SHARED-011, REQ-SHARED-012; KO-001.
- **Possible interpretations:** (a) at apply; (b) at payment start; (c) at successful payment, released on failure. None is observable until KO-001 is fixed.
- **Decision needed:** When is a use consumed and when is it released?

## 4. BC-037 — Failed / Initiated records
- **Observed:** Every checkout creates an Admin record "Initiated" at the traveller step: 4 History events, no payment rows, queue 0.00 vs detail 4,917.00. 133 Initiated records existed on 2026-12-21. No automatic cleanup within hours of observation. Failed payments leave "Payment Initiated / Not paid" with no History events.
- **Why it matters:** Counts, reports and operational workload; possible customer-data retention question.
- **Evidence:** `booking_lifecycle.md`; REQ-ADMIN-006, REQ-SHARED-004; KO-010; related BC-011, BC-014.
- **Possible interpretations:** (a) intended draft records that should be hidden or auto-expired; (b) intended visible records for follow-up. Evidence does not choose.
- **Decision needed:** Should abandoned or failed checkouts create visible booking records, and how should they be shown, expired or cleaned up?

## 5. BC-041 — Dashboard and Transaction Queue counts
- **Observed:** Dashboard ALL 176; queue 309; difference 133 equals the Initiated count; Payment Initiated (49) is inside the 176. Tiles sum to 130. Queue shows Initiated at 0.00 while detail shows 4,917.00.
- **Why it matters:** Operational and management reporting relies on these counts.
- **Evidence:** REQ-ADMIN-001, REQ-ADMIN-002, REQ-SHARED-028; KO-010, KO-011. Re-verified live 2026-12-21: queue 309, Initiated 133, Payment Initiated 49, dashboard ALL 176. The gap equals Initiated only (see the BC-041 note in business_clarifications.md).
- **Possible interpretations:** (a) dashboard intentionally excludes Initiated; (b) a counting defect. The tile-sum gap (176 vs 130) is not explained.
- **Decision needed:** Which records count in the dashboard and queue, and how should the tiles reconcile to ALL?
