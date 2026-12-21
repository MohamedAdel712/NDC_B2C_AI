# Evidence Verification Report — PRD.md (DRAFT — PENDING BUSINESS OWNER REVIEW)

Date: 2026-12-21. Method: (A) live read-only browser re-check of Admin Home and Transaction Queue; (B) comparison of PRD text against the written evidence files (test_booking_log.md, Payment_Lifecycle_Portal_Admin.md, pricing_discovery.md, portal_discovery_checkpoint4.md, known_observations.md, Admin_Sitemap_Observed.md). Screenshot images were not re-opened. No bookings, coupons, Admin changes, payments, link sends or deletions were made. The Portal was not re-opened in this pass.

## 1. Verified (matches evidence)
| PRD ID | Item | Verified by |
|---|---|---|
| REQ-ADMIN-001 | Dashboard ALL 176; tiles On hold 5, Paylater done 12, Hold expired 12, Booked 33, Booking failed 29, Ticketed 33, Cancelled 3, Manual 3, others 0; tiles sum 130 | Live (A) |
| REQ-ADMIN-002 | Queue "309 flight bookings"; Initiated 133; Payment Initiated 49; On Hold 5; Hold Expired 12; Status filter lists 19 statuses + All | Live (A) |
| REQ-SHARED-028 / BC-041 | 176 = 309 - 133 (Initiated only) | Live (A) |
| T-06 rows | WT-26122138731, MS, PNR 7F54CT, On Hold, 25,783.35, DXB-KWI Tue 22 Dec 8:00 PM; WT-26122158073 and WT-26122134344 Payment Initiated 4,917.00; Initiated rows 0.00 | Live (A) |
| REQ-PORTAL-005, 006 | Empty-search messages; URL pattern; "No flights" for same airport/past date (KO-018) | Evidence files (B) |
| REQ-PORTAL-008, 010 | Round trip 1,361 flights; sort and filter behavior (BC-044, KO-020) | Evidence files (B) |
| REQ-PORTAL-018, 019 | Payment-outcome messages and booking states | test_booking_log.md; Payment_Lifecycle file (B) |
| REQ-SHARED-008, 009 | Price components and coupon calculations (-245.85, -200, -1,289.17, -100) | pricing_discovery.md (B) |
| BR-001 | Text matches BC-030 (confirmed 2026-12-21) | business_clarifications.md (B) |
| KO/BC references | Every KO and BC ID cited in PRD.md exists in known_observations.md / business_clarifications.md | Cross-check (B) |

## 2. Corrected in PRD (evidence supported the correction)
| PRD ID | Was | Now | Source |
|---|---|---|---|
| REQ-PORTAL-019 | Generalized messages | Exact wording per expiry, including "Payment gateway request timed out. Please try again." and "This payment has failed and cannot be retried."; terminal state came from the 4th attempt, not 01/37 itself | Payment_Lifecycle_Portal_Admin.md |
| REQ-PORTAL-020 | Hold amounts only | Exact "Nothing is charged now", "Your seats are held", "On hold - pay by 22 Dec 00:00", "to pay 25,783.35" | Payment_Lifecycle_Portal_Admin.md |
| REQ-PORTAL-015 | Rejections paraphrased | Exact: "This coupon is only valid when the airline is MS."; "This coupon applies to bookings totalling from 10000 up to 20000."; "Invalid coupon code." | pricing_discovery.md |
| REQ-PORTAL-005/007/008/010 | Generic | Exact empty-search messages; sort options Recommended/Cheapest/Fastest; filter names; cheapest round-trip 12,968.80 | portal_discovery_checkpoint4.md |
| REQ-ADMIN-001/002 | 2026-12-21 counts from notes | Re-verified live; added Paylater-panel note | Live (A) |
| REQ-SHARED-009 | Principles only | Added calculated examples | pricing_discovery.md |
| Several | Missing KO links | Added KO-003, KO-006, KO-018, KO-019 | known_observations.md |
| New REQ-SHARED-033 | - | Added KO-015 (unexpected sign-out, not reproduced) | known_observations.md |
| REQ-ADMIN-015 | - | Added Reviews 22 (Portal) vs 12 (Admin) unexplained | portal_discovery_checkpoint4.md |

Previous PRD draft claims I could not support and therefore removed or generalized: staff user count of 6, 3 advertisements for Egypt, 19359 contact value, 15-minute price timer, specific extras (5 kg bag, seat 2B), 15-25 s stream timing, Sign-in dialog field details beyond the evidence, calendar disabling text. None had evidence in the files checked.

## 3. Unresolved (kept as uncertain)
| Item | Why unresolved |
|---|---|
| BC-014: Initiated count when 171/297 were read | Not recorded; note added to business_clarifications.md. |
| Dashboard tile sum 130 vs ALL 176 | Cause unknown (BC-041). |
| Paylater panel "No bookings are waiting for payment" while On hold = 5 | New observation; the panel may use a different definition of pay later, but no source decides it. Not yet logged as a BC (can be added on request). |
| Deal country targeting (KO-012) and FAQ country behavior | Supported by notes only; not re-run live in this pass. |
| Coupon calculations and Admin usage counters | Not re-run (no coupon payment allowed; usage still 0 per notes). |
| Failure-message exact wording on Arabic UI | Not re-run. |
| T-06 expiry | Time is 21 Dec; expiry not observable yet. |
| Admin reports after Initiated records | Not re-read. |
| Specific wording of Admin form validation messages | Not re-captured in this pass. |

## 4. Assumptions A-1 to A-4
| ID | Status after this pass |
|---|---|
| A-1 dis2 causes the flat -3,000 | Unresolved: dis2 is Active in Admin and the Portal shows a flat 3,000; link not confirmed (BC-021). |
| A-2 Initiated records come from the traveller step | Supported by repeated observation (history events, creation after traveller step); intent unconfirmed (BC-037). |
| A-3 Hold expiry sets Hold Expired | Unresolved: 12 Hold Expired records exist, but T-06 not yet observed. |
| A-4 DEV payment is sandbox | Unresolved: STG hosts, test merchant observed; no proof. |

## 5. Remaining blockers and access requests
- KO-001 (coupon payment) — development fix; requestId 0HNQS9S2LP9BE:00000009; escalation not sent by me (no channel).
- T-06 hold expiry — check after 22 Dec 2026 00:15 (recheck +30-45 min if On Hold); no pay/cancel/modify.
- AR-005 read-only staff account (Business Owner decision and test mailbox needed); AR-003 test mailbox/OTP; AR-004 API documentation.
- Modify/Cancel, payment-link completion: need Business Owner authorization before exploration.
