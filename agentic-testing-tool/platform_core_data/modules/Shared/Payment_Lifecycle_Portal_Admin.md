# Shared — Payment & Booking Lifecycle: Portal vs Admin (DEV, 2026-12-21)

All entries are **Observed Behavior** unless marked otherwise. Nothing here is a confirmed requirement. Card data intentionally omitted. See `knowledge_base/test_booking_log.md`.

## Journey observed (Portal, Jazeera DXB→KWI 22 Dec)
Search results → Select → fare drawer (re-prices, shows fare bundles) → Passenger Details (contact, traveller; 15-min "Price held for you" timer) → Extras (Bags / Seats / Meals tabs, or "Continue without extras") → Pay and confirm (promo code, "Pay now by card" only, T&C checkbox, Pay EGP x) → external payment page → processing page → confirmation or Booking Error.

## Sandbox evidence (Technical Observation)
- Payment front end host `ndc-wt-payment-stg-frontend...`, back end `ndc-wt-payment-stg-backend...`.
- Card fields are Mastercard Gateway (Banque Misr) hosted fields, merchant id `TESTWONDERTEST`.
- Admin booking records show account code `API_STG_EGP`, offer source `ElJazeeraV4`.
- Conclusion: strongly indicates test/staging mode. Not proven by UI alone.

## Gateway outcomes (card expiry varied only)
| Expiry | Expected (BO) | Gateway page message observed | Retry offered |
|---|---|---|---|
| 01/39 | Approved | Redirect with `orderStatus=AUTHORIZED` → processing → Booking Confirmed (Ticketed in Portal) | n/a |
| 05/39 | Declined | "Payment declined. Please check your card details and try again." | Try Again |
| 04/27 | Expired | "Payment declined. Card appears to be expired." | Try Again |
| 08/28 | Timed Out | "Payment gateway request timed out. Please try again." (appeared after ~5 s) | Try Again |
| 01/37 | Acquirer error | After this 4th attempt on same checkout: "This payment has failed and cannot be retried." → "Go to merchant site now" → `/booking/processing/{id}?status=FailedTerminal` → Portal Booking Error `reason=3` ("Payment: Authorised, not charged") | None |
| 02/37, 05/37 | Unspecified / Unknown | **Not tested yet** (need separate sessions; unclear whether a retry limit exists) | — |

Open: the specific 01/37 message was not isolated; the terminal state may come from the attempt count rather than the outcome.

## Portal vs Admin comparison
| Aspect | Portal | Admin |
|---|---|---|
| T-01 status | Confirmation "Ticketed", My trips "Ticketed / paid" | Queue and detail "Booked"; airline order status "Booked"; no ticketing event in History |
| T-01 amounts | Confirmation "Paid Amount / Total Price EGP 8,124" | Total EGP 9,924 (incl. PG service charge 1,800), Payment "Paid" 9,924; "Customer amount" 8,124 |
| T-01 history | — | 9 events: initiated steps → Payment authorised → Booking confirmed by airline → Payment captured |
| Failed payments (T-02) | Not listed in My trips Upcoming/Cancelled; Booking Error page | Booking WT-26122163949 exists, status "Payment Initiated", payment "Not paid", no gateway/method; History has 6 events, none for declined / expired / timed-out / terminal attempts |
| Fare breakdown (T-02) | Fare 3,547.50 + taxes 4,369.50, discount 3,000 | Base fare shown 547.50; banner "rows differ from total by EGP 3,000" |
| Dashboard vs queue | — | Home shows 171 total bookings; Transaction Queue shows 297 |
| Price | Search card 4,030.50; fare drawer re-price 4,917; "Fare confirmed … 9,924" banner on pay page (incl. extras + 1,800 fee) | — |

## Other observations
- Pay page offers only "Pay now by card" for this airline (no Hold / Pay Later shown).
- "Processing fee 1,800" is added at payment ("Payment Card"); Portal confirmation omits it.
- Abandoned checkouts create "Initiated" records with total 0.00 in Admin (many from other users; personal data not recorded here).
- Account menu has "Settings" link to `/admin/index.html` (Admin entry from Portal).
- Extras: bags +5/+10/+15/+20 kg (EGP 916.50 … 3,664.50), ~16 meal options (274.50 – 916.50), seat map rows 1–30 priced per seat.

## Update - isolated failure runs and EgyptAir hold (2026-12-21)
Isolated fresh-checkout results (first attempt each, no retries):
| Expiry | Gateway message | Retry | Admin record |
|---|---|---|---|
| 01/37 | "A payment processing error occurred. Please try again." | Try Again | WT-26122145489 Payment Initiated / Not paid |
| 02/37 | "Payment processing error. Please try again or contact support." | Try Again | WT-26122123221 Payment Initiated / Not paid |
| 05/37 | "Payment Status Pending - gateway returned an indeterminate response- contact the merchant" | none, no link back | WT-26122158073 Payment Initiated / Not paid |
Conclusion (observed): the "cannot be retried" terminal state in T-02 appeared on the 4th attempt of one checkout session, not for 01/37 itself (BC-012). Every failed or pending outcome leaves a "Payment Initiated" Admin booking with 6 history events and no payment event (BC-011, BC-020). Portal My trips lists none of them.

EgyptAir hold (T-06): pay page for this airline offers "Pay now by card" and "Hold now, pay later"; no card processing fee line, text "Nothing is charged now". Hold page "Your seats are held" (PNR 7F54CT). My trips: "On hold - pay by 22 Dec 00:00", "to pay 25,783.35". Admin: On Hold, Not paid, Payments 0, deadline 22 Dec 00:00, History "Hold requested" then "Booking held" (system). Old expired hold (read-only): Admin status "Hold Expired" with banner that Book after hold isn't possible. Evidence: `Portal/Booking-Confirmation/evidence/Portal_BookingOnHold_EgyptAir.png`, `Portal/My-Trips/evidence/Portal_BookingDetails_Hold.png`, `Admin/Online-Booking-Management/evidence/Admin_BookingDetails_OnHold_History.png`.
Questions: BC-016 to BC-022 (see business_clarifications.md).
