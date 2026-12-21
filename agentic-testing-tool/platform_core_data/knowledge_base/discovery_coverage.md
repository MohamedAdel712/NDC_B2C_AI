# Discovery Coverage — FlyWT B2C (DRAFT — PENDING BUSINESS OWNER REVIEW)

Date: 2026-12-21. Source inventory: `module_inventory.md` (current), `modules/Admin/Admin_Sitemap_Observed.md`, `test_booking_log.md`. Coverage means "inspected by me in the browser", not "behavior verified against confirmed requirements" (only BR-001 is confirmed).

## 1. Methodology
- Module score: Explored = 1, Partial = 0.5, Not explored / Blocked = 0. Coverage % = sum of scores / number of modules.
- The module list is the discovered list (7 Portal, 10 Admin), not a fixed target. A module is "Explored" only when its pages and visible actions were inspected; write actions deliberately not executed are listed as gaps, so "Explored read-only" counts as 1 for inspection but is not behavior-verified.
- Page counts: Admin has about 30 menu routes (sitemap, 10 sections). A complete per-page tally was not kept; page-level coverage is therefore NOT reported as a percentage. Portal pages are counted by module only.
- No figure here is a test-coverage or requirement-coverage figure.

## 2. Portal (7 modules)
| Module | Score | Status / gap |
|---|---|---|
| MOD-PORTAL-001 Home, deals, location selector | 1 | cashback banner terms |
| MOD-PORTAL-002 Flight search and results | 0.5 | airline/price/time filter interaction, child/infant searches |
| MOD-PORTAL-003 Passenger details and extras | 0.5 | child/infant, validation messages not catalogued |
| MOD-PORTAL-004 Checkout and payment | 0.5 | coupon payment (KO-001), pay-later deposit, other methods |
| MOD-PORTAL-005 Confirmation, My trips, Manage booking | 0.5 | modify/cancel, hold expiry |
| MOD-PORTAL-006 Static content | 1 | - |
| MOD-PORTAL-007 Profile and sign-in | 0.5 | add/edit traveller, settings save, change password, delete account, sign-up/forgot password |
**Portal: 4.5 / 7 = 64%.**

## 3. Admin (10 modules)
| Module | Score | Status / gap |
|---|---|---|
| MOD-ADMIN-001 Home | 1 | - |
| MOD-ADMIN-002 Online Booking Management | 0.5 | Export, status-change actions (none seen), manual booking records |
| MOD-ADMIN-003 Booking Handler | 1 (read-only) | forms never submitted by design |
| MOD-ADMIN-004 Offer Management | 1 (read-only) | no ad created |
| MOD-ADMIN-005 Fare Management | 1 | Additional service markup is "Soon"; rule creation not exercised |
| MOD-ADMIN-006 Payment Management | 1 (read-only) | no Direct payment link generated |
| MOD-ADMIN-007 Reports | 1 | not re-read after later test activity |
| MOD-ADMIN-008 Admin Management | 0.5 | role denial not verified (AR-005) |
| MOD-ADMIN-009 System Management | 1 (read-only) | key edit/publish not done |
| MOD-ADMIN-010 Content Management | 1 | review invitation and content page edits not exercised |
**Admin: 9 / 10 = 90% (inspection only).** Role/permission verification: 0% (configuration read, denial untested).

## 4. Journeys (16 defined in PRD section 6)
- **Complete (9):** JR-01 one-way search; JR-02 round trip; JR-03 multi-city; JR-04 paid booking (T-01); JR-05 payment failures (T-02 to T-05); JR-07 coupon validation (no payment); JR-09 My trips; JR-11 profile/favourites/alerts; JR-15 Admin booking review. 9/16 = 56%.
- **Partial (3):** JR-06 hold (created, expiry/payment open); JR-12 Admin content to Portal (ads read-only); JR-13 payment link (created, not paid).
- **Incomplete / blocked (4):** JR-08 coupon payment (KO-001); JR-10 modify/cancel (not explored); JR-14 hold expiry (T-06 pay-by 22 Dec 00:00, not observed); JR-16 role verification (AR-005).
- Note: the earlier readiness report counted 14 journeys (9 complete, ≈64%). The PRD now splits them into 16, so the complete share is 56%. The difference comes from splitting, not from lost work.

## 5. Evidence availability
- Screenshots: `modules/Portal/*/evidence/`, `modules/Admin/*`; named {Area}_{Module}_{Page}_{Scenario}.png. No HAR files; network evidence for KO-001 is log text only.
- Booking evidence: T-01 to T-06 and attempts A-01 to A-08 in `test_booking_log.md`; A-06 origin untraced and A-08 reference not captured.
- One screenshot with card fields was deleted; no card or credential data is stored.

## 6. Access limitations
AR-005 read-only staff account (blocks role denial testing); AR-003 test mailbox/OTP (blocks notification and emailed-code checks); AR-004 API documentation (not provided; all API notes come from network observation); no second Portal user.

## 7. Remaining discovery gaps
EgyptAir hold expiry; coupon payment and coupon usage/reports (KO-001); Modify/Cancel; payment-link completion; role denial; Admin write actions not exercised (Blank booking, Retrieve PNR, Direct payment, ads, roles, staff, markup/discount/pay-later rules, Resource publish); Additional service markup ("Soon"); reports re-read; customer e-mails; Arabic rejection messages; child/infant searches; filter combinations beyond stops/sort.

Coverage is not 100% and must not be reported as such.
