# Pricing and Coupon Discovery (DEV, observed)

Status: observed behavior only. Confirmed rule: BR-001 (BC-030) discount applied after markup. Open pricing questions: BC-031, BC-034, BC-035, BC-036.

## Components seen at checkout (J9 DXB-KWI, Basic, 1 adult)
| Component | Observed value | Notes |
|---|---|---|
| Fare | 3,547.50 | |
| Taxes | 4,369.50 | |
| Subtotal | 7,917.00 | |
| Markup | 0 | all markup rules inactive (BC-029) |
| Rule discount | -3,000.00 | flat on every booking (cause not confirmed; BC-021) |
| Total fare after rule discount | 4,917.00 | coupon base for "Total fare" |
| Coupon | see table below | applied on this total |
| Processing fee (card) | 1,800.00 | added after the coupon; not discounted (observed, BC-031) |
| Final payable | 6,717.00 without coupon | |

## Coupons created (own records, Admin Fare Management > Coupon generation)
| Code | Key | Limit | Validity | Apply on | Discount | Used |
|---|---|---|---|---|---|---|
| QAT521 | WTEGP | 1 | 21-31 Dec 2026 | Total fare | 5%, range 0-10,000,000 | 0/1 |
| QAT522 | WTEGP | 5 | 21-31 Dec 2026 | Total fare | 5%, range 0-100,000 | 0/5 |
| QAT523 | WTEGP | 3 | 21-31 Dec 2026 | Base fare | Fixed 200, range 1-10,000,000 | 0/3 |
Existing coupons POP500, ASM10, AASDXX were not applied or changed.

## Portal coupon behavior observed
| Scenario | Result |
|---|---|
| Invalid code (ZZZZ99) | "Invalid coupon code." (coupons/apply 404); Arabic text localized |
| Lowercase code | accepted (case-insensitive) |
| QAT521 on J9 | coupon -245.85 (5% of 4,917); total 6,471.15 (6,717 without) |
| QAT523 on J9 | coupon -200.00; total 6,517.00 |
| QAT522 on EgyptAir 25,783.35 | coupon -1,289.17; total 24,494.18 before card fee; card fee 1,800 added on choosing card (26,294.18) |
| Remove, re-apply | price restored then re-discounted; field hidden while applied, so replace = remove first |
| Language switch mid-checkout | checkout resets to step 1, coupon cleared |
| Pay with any coupon applied | POST bookings/init returns HTTP 500, no user message, no navigation (KO-001) |

## Not testable yet
Expired coupon, usage limit reached, ineligible-by-criteria, coupon in Admin booking/payment/reports: blocked by KO-001 for the transactional ones. Expired, ineligible and rounding checks can be done non-transactionally on the pay page; not yet done.

## Non-transactional coupon validation (checkpoint 2, no Pay clicked)
Coupons added (own records): QAT525 (key WTEGP, 2 uses, criteria Airline Code Is Any Of MS, 5% Total fare, 0-10,000,000), QAT526 (2 uses, 5%, range 10,000-20,000), QAT527 (5 uses, 10% on Total fare, range 0-10,000,000, limit amount 100). QAT524 (validity 1-20 Dec) could not be saved: Admin says "Can't be before today." Entering QAT524 in the Portal gives "Invalid coupon code." because it does not exist.

| Scenario | J9 total fare 4,917 | EgyptAir total fare 25,783.35 |
|---|---|---|
| QAT525 (airline MS only) | rejected: "This coupon is only valid when the airline is MS." (400); no price change | accepted: -1,289.17 (5%), total 24,494.18 |
| QAT526 (range 10,000-20,000) | rejected: "...totalling from 10000 u..." (400); no change | rejected: "This coupon applies to bookings totalling from 10000 up to 20000." (400); no change |
| QAT527 (10% cap 100) | -100.00 (10% would be 491.70), total 6,617.00 incl. 1,800 fee | -100.00 (10% would be 2,578.34), total 25,683.35 before card fee |
| QAT523 (fixed 200, Base fare) | -200.00 (earlier run) | -200.00, total 25,583.35 |
| QAT522 / QAT521 (5%) | -245.85 | -1,289.17 (1,289.1675 rounded half up) |
| Invalid / nonexistent | "Invalid coupon code." (404) | same |

Observed points (not confirmed rules):
- Range row is chosen by the booking total after the 3,000 rule discount (4,917 and 25,783.35), matching the Admin help text "The booking's total before the coupon picks the row".
- Percentage coupons are capped by the limit amount.
- A "Base fare" fixed coupon of 200 gave the same -200 as a Total-fare fixed would; a base-fare percentage coupon was not tested.
- The EGP 1,800 card fee is added after the coupon and is never discounted (EgyptAir: fee added once Pay now by card is chosen).
- Only one coupon can be active; the field is hidden while one is applied, so replacement means remove then apply.
- Success text shown is the configured Success message (English); invalid/ineligible texts are system messages.
- Coupon usage counts stayed 0 after all validation runs.
- Not testable now: expired coupon (KO-005), usage limit reached (needs a redeemed coupon, blocked by KO-001), different suppliers beyond J9 and MS, Arabic rejection messages beyond "Invalid coupon code" (not re-run).
Open questions: BC-031, BC-034, BC-035, BC-036.

## Checkpoint 5 additions
- Result cards show a struck-through price and the price after the flat 3,000 rule discount (e.g. 8,504.00 struck, 5,504.00 current for Flynas CAI-DXB 24 Dec). Evidence: modules/Portal/Home/evidence/Portal_Results_*.png.
- Payment link (booking level): customer pays amount + 1,300 service charge (4,917 + 1,300 = 6,217); website card payments add 1,800 (Admin Payment gateways: website 1,800, payment links 1,300). Fee never discounted by coupons (observed). Questions BC-031, BC-039, BC-040.
- BR-001 (confirmed): base fare, markup, discount, then additional charges. Observed markup is 0 on all bookings; discount lines: rule discount then coupon. All other statements here are observations.
