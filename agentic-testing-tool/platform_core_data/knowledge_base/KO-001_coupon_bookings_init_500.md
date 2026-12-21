# KO-001 - Pay with a coupon fails: POST bookings/init returns HTTP 500

Status: Open - escalated to Development. Root cause: NOT determined (no technical evidence yet). Type: Potential defect (observed behavior). Related business questions are kept in business_clarifications.md only.

## Title and severity
"Portal checkout: clicking Pay with any applied coupon returns HTTP 500 from bookings/init; customer sees no error and cannot pay."
Suggested severity: High/Blocker for coupon payments (every tested coupon fails; non-coupon payments work). Severity is a proposal for triage.

## Affected modules
Portal Checkout-Payment (pay step), Portal API gateway (portal/api/v1/bookings/init), Admin Fare Management > Coupon generation (coupon source), Admin Booking records (orphan Initiated bookings).

## Environment
DEV, https://ndc-b2c-frontend-dev-app.azurewebsites.net/ (API host ndc-app-yarp-dev.azurewebsites.net/portal/api/v1/). Chromium via Playwright, 2026-12-21. Suppliers: Jazeera Airways (J9) DXB-KWI 22 Dec, Basic fare, no extras; EgyptAir (MS) DXB-KWI 22 Dec, "Pay now by card". POS key WTEGP (EGP). Logged-in full Admin account used as customer.

## Reproduction steps
1. Admin > Fare Management > Coupon generation: create a coupon for WTEGP (examples below), valid 21-31 Dec 2026, no criteria.
2. Portal: search DXB-KWI 22 Dec 1 adult Economy (airline J9 or MS), Select, Continue, enter traveller and contact, Continue to extras, Continue without extras / Continue to payment.
3. On the pay step enter the coupon code, Apply (succeeds; price panel shows coupon line).
4. Select Pay now by card (EgyptAir), tick Terms, click "Pay EGP ...".

## Expected result
The booking is initialised (as without a coupon) and the browser goes to the payment gateway at the coupon-discounted amount. (Intended coupon-payment behavior has not been confirmed by the Business Owner; this expectation is taken from the identical no-coupon flow.)

## Actual result
POST portal/api/v1/bookings/init returns HTTP 500. Body: {"requestId":"...","succeeded":false,"isFile":false,"statusCode":500,"data":null,"errorCode":null,"messages":[]}. UI stays on the pay step with no message. No gateway page.

## Coupon types and configurations tested (all own test records)
| Coupon | Key | Apply on | Type | Range | Language | Supplier | Result |
|---|---|---|---|---|---|---|---|
| QAT521 | WTEGP | Total fare | 5% | 0-10,000,000 | EN and AR UI | J9 | apply OK, init 500 |
| QAT522 | WTEGP | Total fare | 5% | 0-100,000 | EN | J9 and MS (card) | apply OK, init 500 |
| QAT523 | WTEGP | Base fare | Fixed 200 | 1-10,000,000 | EN | J9 | apply OK (-200), init 500 |

## Request body structure (sensitive data removed)
POST bookings/init: offerId (opaque offer token), passengerInfo[] (firstName, middleName, lastName, birthDate, nationalityCode, documentNumber, document dates, passengerType, passengerTitle, gender, frequent-flyer fields, address{countryCode,cityCode,line1,line2}), contactDetails{email, phone{countryDialingCode, phoneNumber}}, offerPriceProofToken (opaque), bookingReference (WT-...), bookingAccessToken (JWT, redacted), couponCode, shownTotalAmount (e.g. 6517 for QAT523). Personal and token values intentionally not reproduced here.

## Comparison with the no-coupon request
Same offer, session and traveller, coupon removed: POST bookings/init returns HTTP 201 and the gateway opens (observed for T-01 to T-05 and A-01). The differences observable from the client are the presence of couponCode and a shownTotalAmount that includes the coupon discount. Which of these causes the 500 is not known.

## Related calls (same session)
bookings/initiated POST 201 and PUT 200 (x3), coupons/apply POST 200 (valid) or 404/400 (invalid/ineligible), then bookings/init 500.

## Affected booking references (Admin shows "Initiated", 0.00, no itinerary unless noted)
WT-26122129299 (QAT521 AR), WT-26122177490 (QAT522 J9), WT-26122118092 (QAT522 MS), WT-26122189105 (QAT523, Admin id 352), WT-26122134344 (earlier QAT521 run, coupon removed, abandoned at gateway, Payment Initiated 4,917.00). WT-26122181028 and WT-26122197450 are also Initiated 0.00 (coupon-validation runs without Pay; see pricing_discovery.md). No payment was taken on any.

## Coupon usage count before and after
QAT521 0/1, QAT522 0/5, QAT523 0/3 before the attempts and 0/1, 0/5, 0/3 after: no use was consumed by failed attempts. (BC-035 asks when a use should be consumed.)

## Evidence (screenshots inspected 2026-12-21)
- Portal_Coupon_Applied_EgyptAir_Card.png: STRONG for the pre-failure state. Shows EgyptAir pay step, coupon QAT522 applied (Remove link, success text), price panel Discount -3,000.00, Coupon -1,289.17, Total 24,494.18, Pay button enabled. It does NOT show the 500 (the failure is only visible in the network log). It also shows the page text "No fees are added at payment." (see KO-008).
- Portal_Checkout_Pay_CouponValidation.png: WEAK. Top of the J9 pay page with QAT524 typed; the validation messages and price panel are below the fold or were transient. It does not evidence KO-001. It is useful only for the unknown/nonexistent-code check.
- Admin_coupons_List_AfterPortalTests.png: PARTIAL. Shows only QAT521 (0/1) and QAT522 (0/5) plus the three pre-existing coupons; it was taken before QAT523 existed, so QAT523 0/3 is evidenced only by later list reads in the session. It also shows row actions (view, lock/disable, delete) which were not used.
- Network evidence: only request/response text captured in-session (status, response body, request body structure). The 500 response body has no message and no errorCode. No HAR file exists. The 500 cannot be re-captured without retrying the coupon init, which is prohibited until KO-001 is fixed.
- Escalation: this assistant has no channel to Development. The report and requestId 0HNQS9S2LP9BE:00000009 are ready to hand over; the Business Owner or a team member must forward them. Escalation status: NOT yet sent by this assistant.

## Business impact
Customers cannot complete a payment with any coupon, so coupons cannot be used end-to-end and cannot be verified in Admin booking, payment or report screens. Each failed attempt leaves an Initiated record in Admin (BC-037).

## Not claimed
No root cause, component or code location is asserted. Not yet tested: coupons for other POS keys, coupons with criteria on a paid booking, existing coupons (POP500/ASM10/AASDXX, intentionally not used).
