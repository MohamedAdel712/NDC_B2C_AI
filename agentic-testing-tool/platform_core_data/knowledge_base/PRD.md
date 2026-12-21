# FlyWT B2C — Product Requirements Document

**STATUS: DRAFT — PENDING BUSINESS OWNER REVIEW.** Not approved. Not final.
Version: 0.9 (draft for review) · Date of consolidation: 2026-12-21 · Environment: DEV (https://ndc-b2c-frontend-dev-app.azurewebsites.net/)

> Reading rule: only items classified **Confirmed Business Rule** are confirmed requirements. Everything else describes what the application currently does, what is inferred, what is undecided, or what is broken. Observed behavior is not business intent.

## 1. Document purpose, scope, and status

- **Purpose:** document the existing FlyWT B2C product (Portal and Admin on one website) from real browser discovery, so the Business Owner can review, correct and decide.
- **Scope:** Portal (customer-facing) and Admin (control panel), reached with one supplied full Admin account; booking, payment, pricing, coupons and Portal–Admin dependencies on DEV with sandbox payments.
- **Out of scope in this phase:** test cases, automation, new bookings, new coupons, Admin configuration changes.
- **Source of truth:** this file for requirement classification; `business_clarifications.md` for all business questions (this PRD references BC IDs only); `known_observations.md` for KO items.

**Requirement classification (exactly one per requirement)**

| Code | Meaning | Count in this draft |
|---|---|---|
| CBR | Confirmed Business Rule | 1 |
| OFB | Observed Functional Behavior | 61 |
| IBV | Inferred Behavior — Requires Validation | 2 |
| OBD | Open Business Decision | 6 |
| KDB | Known Defect / Technical Blocker | 8 |

**Confirmed business rules: 1 (BR-001).** No other rule is confirmed.

**Five discovery boundaries remain open (not complete):** (1) EgyptAir hold expiry (due 22 Dec 2026 00:00, not observed); (2) coupon payment blocked by KO-001; (3) Modify/Cancel journey not explored; (4) payment-link completion not tested; (5) read-only role access verification (AR-005).

## 2. Product overview

FlyWT B2C is a flight booking website. Customers search, select an offer, enter traveller details, choose extras, and pay by card or (on some airlines) hold the booking for later payment. The same site hosts an Admin Control Panel (reached through the account menu "Settings") for booking handling, offers, fares, payments, reports, administration, system settings and content. Supplier content comes through an aggregator (WT-NDC); card payments use a hosted gateway. See `architecture.md` (stub) and section 15.

Product objectives are **not confirmed** by the Business Owner; none are stated here.

## 3. User types and roles

| Role | Basis | Classification |
|---|---|---|
| Guest (not signed in) | Can open Home, search and view results. | Observed (REQ-PORTAL-001, 006) |
| Signed-in customer / Admin account | The supplied account is a full Admin account (Staff list: role Admin) and is used for both Portal and Admin. | REQ-SHARED-020 |
| Admin role | All 52 permissions; 4 users. | REQ-ADMIN-013 |
| Default role | No permissions; 14 users. | REQ-ADMIN-013 |
| "read only" role | Custom; 25 view permissions plus resources.manage; 2 users (count mismatch KO-017). | REQ-ADMIN-013, REQ-SHARED-031 |

Role denial is not verified (REQ-SHARED-022, AR-005).

## 4. Portal functional requirements

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-PORTAL-001 | Observed Functional Behavior | Home / Home (/{lang}/{currency}) | JR-01 | Home shows a search form (Round trip, One way, Multi-city, "Direct flights only"), origin/destination with swap, dates, "Travellers & cabin" (default 1 traveller, Economy), three popular-route chips, a Deals section, 12 airlines linking to /airline/{code}, a cashback banner, a reviews block, footer payment logos and the "Ask Windy" chat widget. | BC-005, BC-006, BC-028 |
| REQ-PORTAL-002 | Observed Functional Behavior | Home / Navigation links | JR-01 | Deals, Branches, Price alerts, FlyWT Rewards and Help centre links point to "#". | BC-004 |
| REQ-PORTAL-003 | Observed Functional Behavior | Home / Location selector | JR-01 | Selector offers Country (~250), Language (English, Arabic) and Currency (EGP only). | BC-005, BC-023 |
| REQ-PORTAL-004 | Open Business Decision | Home / Search form | JR-01 | Which trip type is the intended default (observed: One way) is not decided. | BC-007 |
| REQ-PORTAL-005 | Observed Functional Behavior | Flight search / Search form validation | JR-01 | Submitting the empty form shows "Choose where you are flying from." and "Choose where you are flying to." plus date prompts. | BC-043 |
| REQ-PORTAL-006 | Observed Functional Behavior | Flight search / Search URL | JR-01 | Search URL: /{lang}/{currency}/booking/search with departureDate, returnDate, tripType (1 one-way, 2 round trip, 3 multi-city), cabinClass, adults/children/infants, origin, destination, optional airlines and depStops. Same-airport or past-date URLs show "No flights" without a validation message. | BC-043, KO-018 |
| REQ-PORTAL-007 | Observed Functional Behavior | Flight results / One-way results | JR-01 | Results stream in (flights/search/stream) with sort (Recommended, Cheapest, Fastest) and filters (Stops, Price range, Time, Layover time, Layover airport) and an airline strip; each card shows a struck price 3,000 higher than the price (matches the flat rule discount). | BC-021, KO-021 |
| REQ-PORTAL-008 | Observed Functional Behavior | Flight results / Round trip | JR-02 | Round-trip search (CAI-DXB, 23-27 Dec) returned 1,361 flights, cheapest EGP 12,968.80 (Kuwait Airways); Direct filter narrowed it (facet: Direct 308). | - |
| REQ-PORTAL-009 | Observed Functional Behavior | Flight search / Multi-city | JR-03 | Multi-city supports adding and removing flights; the origin of a flight follows the previous destination. Cairo-Doha-Kuwait City (tripType=3) returned 125 flights. | - |
| REQ-PORTAL-010 | Observed Functional Behavior | Flight results / Filters and sorting persistence | JR-01 | The stops filter is kept in the URL (depStops=DIRECT) and survives a date change; sorting works but resets after a date change. Other filter combinations were only partly exercised. | BC-044, KO-020 |
| REQ-PORTAL-011 | Observed Functional Behavior | Flight results / Responsive | JR-01 | At 1440, 820 and 390 px widths no horizontal overflow was seen; mobile shows a Filters button. | - |
| REQ-PORTAL-012 | Observed Functional Behavior | Booking / Fare check and traveller step | JR-04 | Selecting an offer re-checks the fare, then a checkout with Travellers, Extras and Payment steps collects contact and passenger data. Saved travellers can be reused. | BC-008 |
| REQ-PORTAL-013 | Observed Functional Behavior | Booking / Extras | JR-04 | Jazeera (J9) offered extras (bags, meals, seats) with "continue without extras"; none were offered for the EgyptAir offer tested. | - |
| REQ-PORTAL-014 | Observed Functional Behavior | Checkout / Payment methods | JR-04 | Pay step offers "Pay now by card" and, for EgyptAir, "Hold now, pay later". A terms acceptance and a payment-method choice are required before paying. | BC-017 |
| REQ-PORTAL-015 | Observed Functional Behavior | Checkout / Promo code | JR-07 | Optional promo code with Apply; case-insensitive; invalid codes give "Invalid coupon code."; a wrong-airline coupon gives "This coupon is only valid when the airline is MS."; an out-of-range coupon gives "This coupon applies to bookings totalling from 10000 up to 20000."; an applied coupon shows a Remove control and hides the field; changing language mid-checkout resets the checkout and clears the coupon. | BC-032, BC-036, KO-003, KO-006 |
| REQ-PORTAL-016 | Observed Functional Behavior | Checkout / Card processing fee | JR-04 | An EGP 1,800 card fee is added to the total (for EgyptAir only after "Pay now by card" is selected). | BC-031, BC-039, KO-008 |
| REQ-PORTAL-017 | Observed Functional Behavior | Checkout / Gateway page | JR-04 | Pay redirects to a hosted card page (Mastercard Gateway, test merchant, STG hosts) with hosted card-field iframes. | AR-004 |
| REQ-PORTAL-018 | Observed Functional Behavior | Payment outcomes / Approved payment | JR-04 | Approved payment (T-01) ends on a confirmation page showing "Ticketed" and a paid amount of 8,124 while the gateway total was 9,924 (8,124 + 1,800). | BC-009, BC-010 |
| REQ-PORTAL-019 | Observed Functional Behavior | Payment outcomes / Failed payments and retry | JR-05 | Messages by expiry (each with Try Again except 05/37): 05/39 "Payment declined. Please check your card details and try again."; 04/27 "Payment declined. Card appears to be expired."; 08/28 "Payment gateway request timed out. Please try again."; 01/37 "A payment processing error occurred. Please try again."; 02/37 "Payment processing error. Please try again or contact support."; 05/37 "Payment Status Pending - gateway returned an indeterminate response..." with no button or link. On the 4th attempt in one checkout (T-02, 01/37) the message was "This payment has failed and cannot be retried." leading to the Booking Error page (reason=3, "Payment: Authorised, not charged"); a fresh checkout with 01/37 gave the retryable message, so the terminal state came from the attempt count. | BC-011, BC-012, BC-013, BC-020 |
| REQ-PORTAL-020 | Observed Functional Behavior | Hold / Hold now, pay later (EgyptAir) | JR-06 | The EgyptAir pay step shows no card fee line and the text "Nothing is charged now". The hold page reads "Your seats are held" (PNR 7F54CT) with no Pay button; My trips shows "On hold - pay by 22 Dec 00:00" and "to pay 25,783.35" (earlier note: hold page amount 28,783.35, BC-017). | BC-016, BC-017, BC-018, BC-022 |
| REQ-PORTAL-021 | Observed Functional Behavior | My trips / Trips list | JR-09 | Profile > Trips has Upcoming (15), Past (5) and Cancelled (5). Failed and Initiated bookings are not listed. | BC-011, KO-016 |
| REQ-PORTAL-022 | Observed Functional Behavior | Profile / Profile areas | JR-11 | Profile has Your details (passport missing), Trips, Price alerts, Favourites, Travellers and Settings. | - |
| REQ-PORTAL-023 | Observed Functional Behavior | Profile / Favourites | JR-11 | Saving a route creates a favourite (me/favourite-routes), listed under Favourites and removable. Created and removed during discovery. | - |
| REQ-PORTAL-024 | Observed Functional Behavior | Profile / Price alerts | JR-11 | A price alert can be created from results and appears in Profile > Price alerts; it was created and removed. Admin Price Alerts is a global-settings page only. | - |
| REQ-PORTAL-025 | Observed Functional Behavior | Static content / FAQ | JR-12 | FAQ is country-aware: a Kuwait-only question appeared only for Kuwait. | - |
| REQ-PORTAL-026 | Observed Functional Behavior | Static content / About, Contact, Terms, Privacy | JR-12 | About lists 10 branches with 11 identical "View on map" links; Contact and Terms contain test-like or placeholder text. | BC-028, KO-014 |
| REQ-PORTAL-027 | Observed Functional Behavior | Home / Deals | JR-12 | Deals come from a CMS (Strapi) with isActive=true and no country filter in the client request; a deal saved for Kuwait only appeared for Egypt as well. | BC-038, KO-012 |
| REQ-PORTAL-028 | Open Business Decision | Manage booking / Modify and cancel | JR-10 | Customer modify/cancel behavior and policy were not explored; no behavior is documented. | Section 18 |

## 5. Admin functional requirements

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-ADMIN-001 | Observed Functional Behavior | Home / Dashboard | JR-15 | Re-verified 2026-12-21 (browser): ALL 176; On hold 5; Paylater payment done 12; Hold expired 12; Booked 33; Booking failed 29; Partially ticketed 0; Ticketed 33; Ticketing failed 0; Booking cancelled 3; Void 0; Waiting for refund 0; Manual bookings 3 (tiles sum 130). Created-per-day chart (70 this fortnight) and quick actions. The Paylater panel says "No bookings are waiting for payment" while On hold shows 5 (unexplained; not classified). ALL 176 = queue 309 minus Initiated 133. | BC-014, BC-041, KO-011 |
| REQ-ADMIN-002 | Observed Functional Behavior | Online Booking Management / Transaction Queue | JR-15 | Queue lists "309 flight bookings" (re-verified 2026-12-21) with Status/Source/Created filters, search, Columns and Export; Status filter has 19 options plus All; filtered counts re-verified: Initiated 133, Payment Initiated 49, On Hold 5, Hold Expired 12. | BC-037, BC-041, KO-010 |
| REQ-ADMIN-003 | Observed Functional Behavior | Online Booking Management / Booking detail | JR-15 | Detail shows overview, itinerary, passengers, payments (fare breakdown, payment rows) and History. Guest mobile can be edited. | BC-015, BC-019, KO-013 |
| REQ-ADMIN-004 | Observed Functional Behavior | Online Booking Management / Actions | JR-13 | "Take action" offers only "Add internal note"; More actions: Print, with Send ticket and Download ticket marked Soon. No cancel, refund or status-change action was seen (none used). | - |
| REQ-ADMIN-005 | Observed Functional Behavior | Online Booking Management / Payment link | JR-13 | Create payment link on an unpaid booking produced a public page showing amount plus a 1,300 service charge (4,917 + 1,300 = 6,217). It was not paid. It is in Direct payment (82 links) and the Staff Log, not in booking History. | BC-040, KO-009 |
| REQ-ADMIN-006 | Observed Functional Behavior | Online Booking Management / Initiated records | JR-15 | A record is created once the traveller step passes (4 history events, no payment rows, queue 0.00 vs detail 4,917.00). No automatic cleanup was seen. | BC-037, BC-041, KO-010 |
| REQ-ADMIN-007 | Observed Functional Behavior | Booking Handler / Blank booking and Retrieve PNR | JR-15 | Both forms were inspected only; neither was submitted. | - |
| REQ-ADMIN-008 | Observed Functional Behavior | Offer Management / Advertisements | JR-12 | Advertisement form inspected; empty save shows client-side validation and sends no write request. No ad was created. | - |
| REQ-ADMIN-009 | Observed Functional Behavior | Fare Management / Markup and discount rules | JR-15 | All 4 markup rules are Inactive; discount rule dis2 is Active and gives the flat -3,000 (cause not confirmed). Additional service markup is labelled Soon. | BC-021, BC-029 |
| REQ-ADMIN-010 | Observed Functional Behavior | Fare Management / Coupon generation | JR-07 | Coupons have a code, POS key, usage limit, validity, EN/AR messages, criteria (Is Any Of / Is None Of), Total/Base fare, percentage or fixed, price ranges and limit amount. Past validity dates are refused. Six QAT coupons were created (see test_records_created.md). | BC-035, KO-005 |
| REQ-ADMIN-011 | Observed Functional Behavior | Payment Management / Gateways, pay later, direct payment | JR-13 | Two card gateways exist (BC-024); one pay-later rule shows down payment 1477 and charge 650 while the Portal hold charged nothing (BC-025); Direct payment defaults to AED (BC-027). | BC-024, BC-025, BC-027, KO-019 |
| REQ-ADMIN-012 | Observed Functional Behavior | Reports Management / Reports | JR-15 | Sales shows a negative net profit (about -435k) and the Daily transaction report counts the 1,800 as commission. Reports were not re-read after the Initiated records appeared. | BC-026 |
| REQ-ADMIN-013 | Observed Functional Behavior | Admin Management / Roles, staff, permissions | JR-16 | Roles: Admin (all, 4 users), Default (none, 14 users), "read only" (custom, 2 users). 52 permissions in 26 areas as View/Manage pairs. Staff Log records every admin write (693 entries). Matrix in admin_readonly_checkpoint4.md. | BC-042, KO-017, AR-005 |
| REQ-ADMIN-014 | Observed Functional Behavior | System Management / Resources and POS | JR-12 | Resource management lists Tolgee text keys with Publish (global; not used); it can load slowly. POS management lists 5 keys (WTEGP default for EG, BA, ME, SN; EGY inactive). | KO-004, KO-007 |
| REQ-ADMIN-015 | Observed Functional Behavior | Content Management / Deals, FAQ, reviews, content pages | JR-12 | Deals, FAQ and reviews are managed here. A test FAQ and a test deal were created (test_records_created.md). Unexplained: Portal home showed 22 verified reviews while the Admin Reviews list had 12 records (observed only). | BC-038, KO-012 |
| REQ-ADMIN-016 | Observed Functional Behavior | Admin forms / Client-side validation | JR-12 | Empty submits of ad, coupon, deal, FAQ, markup and discount forms show field messages and sent no write requests. | - |

## 6. End-to-end business journeys

| Journey | Name | Status |
|---|---|---|
| JR-01 | One-way search to results, filters and sorting | Complete |
| JR-02 | Round-trip search to results | Complete (search/results only) |
| JR-03 | Multi-city search to results | Complete (search/results only) |
| JR-04 | Paid booking with extras and approved card (T-01) | Complete |
| JR-05 | Payment failure scenarios and retry (T-02 to T-05) | Complete |
| JR-06 | Hold now, pay later (T-06) | Creation complete; expiry and payment OPEN |
| JR-07 | Coupon application, rejection, removal (no payment) | Complete (non-transactional) |
| JR-08 | Coupon payment through to Admin and reports | BLOCKED by KO-001 |
| JR-09 | My trips and booking view | Complete for viewing |
| JR-10 | Modify / cancel booking | NOT explored |
| JR-11 | Profile, favourites, price alerts, sign-in | Complete |
| JR-12 | Admin content/config to Portal (FAQ, deals, ads, pages) | Partial (FAQ and deals created; ads read-only) |
| JR-13 | Admin payment link: creation and completion | Creation complete; payment through link NOT tested |
| JR-14 | Hold expiry (22 Dec 00:00) | OPEN - not observed |
| JR-15 | Admin booking review (queue, detail, history, reports) | Complete for viewing |
| JR-16 | Role and permission verification | OPEN - configuration only (AR-005) |

Reference bookings (T-01 to T-06, attempts A-01 to A-08) are in `test_booking_log.md`. Totals: 16 journeys; 9 complete for their stated scope (JR-01, 02, 03, 04, 05, 07, 09, 11, 15); 3 partial (JR-06, JR-12, JR-13); 4 open, blocked or not explored (JR-08, 10, 14, 16).

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-001 | Observed Functional Behavior | Portal + Admin / Paid booking T-01 | JR-04 | T-01 (J9 with extras, approved card): Portal "Ticketed"; Admin "Booked" with payment Paid 9,924. | BC-009, BC-010 |

## 7. Booking lifecycle

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-002 | Observed Functional Behavior | Portal + Admin / Booking statuses | JR-15 | Admin status vocabulary has 19 values. Observed transitions: Initiated -> Payment Initiated (pay clicked); -> Booked (approved); Initiated -> On Hold (hold). Others not observed. | BC-010, BC-018 |
| REQ-SHARED-003 | Open Business Decision | Portal + Admin / Ticketed vs Booked | JR-04 | After a successful payment Portal shows "Ticketed", Admin "Booked" (no ticketing event). The meaning and timing of Ticketed is undecided. | BC-010 |
| REQ-SHARED-004 | Open Business Decision | Portal + Admin / Failed and abandoned records | JR-05 | Failed and abandoned checkouts remain in Admin as Initiated / Payment Initiated without failure events and are not in My trips. Intended handling is undecided. | BC-011, BC-037, BC-041 |
| REQ-SHARED-005 | Inferred Behavior — Requires Validation | Portal + Admin / Hold expiry | JR-14 | An unpaid hold is expected to expire at its pay-by time. T-06 expiry (22 Dec 00:00) has NOT been observed. | BC-018 |

Details: `booking_lifecycle.md`. Status transitions other than those listed are Not Observed.

## 8. Payment lifecycle

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-006 | Observed Functional Behavior | Portal + Admin / Payment outcomes | JR-05 | Failed attempts leave Admin at Payment Initiated / Not paid, with no History events and no My trips entry. | BC-011, BC-012, BC-013, BC-020 |
| REQ-SHARED-007 | Observed Functional Behavior | Portal + Admin / Amount consistency | JR-04 | Portal shows 8,124 and Admin payment 9,924 for T-01, a difference of the 1,800 fee. | BC-009, BC-015 |

Test-card expiry outcomes used for discovery: 01/39 approved, 05/39 declined, 04/27 expired card, 08/28 timed out, 01/37 acquirer error, 02/37 unspecified failure, 05/37 unknown. Sandbox status is supported by STG hosts and a test merchant; a UI check supports it but cannot prove it. Details: `payment_lifecycle.md`, `modules/Shared/Payment_Lifecycle_Portal_Admin.md`.

## 9. Pricing, markup, discounts, and fees

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| BR-001 | Confirmed Business Rule | Pricing / Calculation order | JR-04 | Pricing sequence: (1) supplier base fare; (2) apply markup; (3) calculate and apply the discount on the fare after markup; (4) apply additional fees and charges according to their respective rules. Example: 10,000 + 2,000 = 12,000; 10% = 1,200; 10,800. CONFIRMED by the Business Owner (BC-030, 2026-12-21). | BC-030 |
| REQ-SHARED-008 | Observed Functional Behavior | Pricing / Observed components (J9 Basic, 1 adult) | JR-04 | Fare 3,547.50 + taxes 4,369.50 = 7,917.00; rule discount -3,000; 4,917.00; card fee 1,800; markup 0 (all markup rules Inactive). | BC-021, BC-029 |
| REQ-SHARED-009 | Observed Functional Behavior | Pricing / Coupon calculation | JR-07 | Observed: J9 4,917 with QAT521 (5%) = -245.85, total 6,471.15 (6,717 without); QAT523 (fixed 200, Base fare) = -200, total 6,517.00; EgyptAir 25,783.35 with QAT522 = -1,289.17 (1,289.1675 rounded half up), 24,494.18 before the 1,800 card fee; QAT527 (10%, limit 100) = -100 (10% would be 491.70 / 2,578.34). The range row is picked by the total after the 3,000 rule discount; the fee is added after the coupon and not discounted. | BC-031, BC-034, BC-036 |
| REQ-SHARED-010 | Open Business Decision | Pricing / Fees in discount/coupon base | JR-07 | Whether fees belong in the discount or coupon base is undecided. | BC-031 |
| REQ-SHARED-011 | Open Business Decision | Pricing / Coupon use consumption | JR-08 | When a coupon use is consumed is undecided; usage stayed 0 on all coupons. | BC-035 |
| REQ-SHARED-012 | Observed Functional Behavior | Pricing / Coupon eligibility | JR-07 | Coupons are limited by POS key, validity, criteria (e.g. airline) and price range. Admin help text says holds take none. | BC-033 |
| REQ-SHARED-013 | Observed Functional Behavior | Pricing / Link and pay-later charges | JR-13 | Payment links add a 1,300 service charge; a pay-later rule (1477 / 650) exists but the Portal hold charged nothing. | BC-025, BC-040 |

**Distinguished components** (not interchangeable): Base fare · Markup · Discount (rule discount and coupon) · Service charge (payment-link charge, 1,300) · Payment fee (card fee, 1,800) · Final payable amount. Only the order in BR-001 is confirmed; the treatment of fees is undecided (BC-031). Details: `pricing_discovery.md`.

## 10. Portal–Admin dependencies

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-014 | Observed Functional Behavior | Portal <- Admin / Admin config to Portal | JR-12 | FAQ (country-aware), coupons and content configured in Admin show in the Portal; deal country targeting did not behave as configured. | BC-038, KO-012 |
| REQ-SHARED-015 | Observed Functional Behavior | Admin <- Portal / Portal action to Admin data | JR-15 | Traveller step creates an Initiated record; Pay click creates Payment Initiated and a payment row; approved payment gives Booked/Paid; hold gives On Hold. Favourites and price alerts do not appear in Admin. | BC-037 |

Details: `module_dependencies.md`. Not verified: effect of coupon payment on Admin usage count and reports (KO-001), effect of Admin markup/discount/pay-later changes on Portal (no such change made).

## 11. Notifications and communications

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-016 | Observed Functional Behavior | Admin / Payment link e-mail | JR-13 | Admin payment link and direct payment are described as e-mailed to the guest. Actual delivery was not verified (no test mailbox). | BC-040, AR-003 |
| REQ-SHARED-017 | Inferred Behavior — Requires Validation | Portal / Customer e-mails | JR-04 | Whether customers receive booking, hold or alert messages was not verified (AR-003). | AR-003 |

## 12. Validation and error handling

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-018 | Observed Functional Behavior | Portal / Checkout validation | JR-04 | Pay without a method or terms is blocked; invalid coupons return messages; hosted card fields validate input. | - |
| REQ-SHARED-019 | Observed Functional Behavior | Portal / Error handling | JR-05 | Terminal payment failure leads to booking/booking-error; 05/37 stays on a Pending page; a transient search error shows "Something went wrong on our side" with Try again. | KO-002, KO-022, BC-020 |

## 13. Permissions and access control

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-020 | Observed Functional Behavior | Admin / Supplied account | JR-16 | The supplied account is listed in Admin Staff as role Admin and every Admin page opened was reachable; the Business Owner also stated it is a full Admin account. | BC-001 |
| REQ-SHARED-021 | Observed Functional Behavior | Admin / Role configuration | JR-16 | Configured roles and permissions as in REQ-ADMIN-013. Configuration only, not experimentally verified. | BC-042, KO-017 |
| REQ-SHARED-022 | Known Defect / Technical Blocker | Admin / Read-only access verification | JR-16 | Access denial for the "read only" role is NOT verified; no second account exists. | AR-005 |

The role/permission matrix is in `admin_readonly_checkpoint4.md`. Statuses used: Allowed — Verified (only the supplied Admin account, for pages opened); Denied — Not Tested; Not Visible; Unknown. No denial has been experimentally verified.

## 14. Non-functional observations

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-023 | Observed Functional Behavior | Portal / Stability and performance | JR-01 | Search occasionally showed a generic error or stuck splash screen until reload; Resource management occasionally loaded slowly. | KO-002, KO-004, KO-022 |
| REQ-SHARED-024 | Observed Functional Behavior | Portal / Localisation | JR-07 | English and Arabic UI; the Arabic UI showed the coupon success message in English; switching language mid-checkout resets it. | BC-032, KO-003 |
| REQ-SHARED-033 | Observed Functional Behavior | Portal / Session | JR-11 | The Portal session was signed out unexpectedly once during discovery; not reproduced and no 401 found in console logs. | KO-015 |

## 15. Integrations and external dependencies

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-025 | Observed Functional Behavior | Platform / External systems seen | JR-04 | Supplier aggregator (WT-NDC; J9 via ElJazeeraV4), hosted card gateway (Mastercard Gateway, test merchant), Strapi CMS for deals, Tolgee for text, Google/Facebook sign-in, chat widget, Portal API behind ndc-app-yarp-dev. | AR-004 |

Pending access: API documentation (AR-004), test mailbox/OTP (AR-003).

## 16. Known defects and technical blockers

Listed as observations, not as confirmed defects against a confirmed requirement. Full list KO-001 to KO-022 in `known_observations.md`.

| ID | Classification | Module / Page | Journey | Description | Related |
|---|---|---|---|---|---|
| REQ-SHARED-026 | Known Defect / Technical Blocker | Checkout / Coupon + Pay | JR-08 | With any applied coupon, POST bookings/init returns HTTP 500 (no UI message, no gateway). Without a coupon: 201. Root cause not determined. requestId 0HNQS9S2LP9BE:00000009. | KO-001 |
| REQ-SHARED-027 | Known Defect / Technical Blocker | Checkout / Fee wording | JR-04 | Pay page says "No fees are added at payment" while 1,800 is in the total. | KO-008, BC-039 |
| REQ-SHARED-028 | Known Defect / Technical Blocker | Admin / List/detail and count mismatches | JR-15 | Initiated queue rows show 0.00 while detail shows 4,917.00; dashboard 176 vs queue 309; tiles sum to 130. | KO-010, KO-011, BC-041 |
| REQ-SHARED-029 | Known Defect / Technical Blocker | Portal / Deal country targeting | JR-12 | Deal targeting not honoured. | KO-012, BC-038 |
| REQ-SHARED-030 | Known Defect / Technical Blocker | Portal / Placeholder content | JR-12 | Test-like content on Contact, Terms, About map links and reviews. | KO-014, BC-028 |
| REQ-SHARED-031 | Known Defect / Technical Blocker | Admin / Role permission count | JR-16 | "read only" role lists 26 permissions but the editor shows 25 of 52. | KO-017, BC-042 |
| REQ-SHARED-032 | Known Defect / Technical Blocker | Admin / Booking data mismatches | JR-15 | Admin base fare 547.50 vs 3,547.50 in Portal with a 3,000 mismatch warning; connecting flight shows partial itinerary. | BC-015, BC-019 |

## 17. Open business clarifications

All questions are in `business_clarifications.md` (44 total: 4 answered, 40 pending; IDs BC-001 to BC-044). They are not repeated here. Navigation index: `open_questions.md`. Prioritised review of the five most critical is in `business_owner_review_queue.md`: BC-010, BC-031, BC-035, BC-037, BC-041.

Open Business Decision requirements in this draft: REQ-PORTAL-004, REQ-PORTAL-028, REQ-SHARED-003, REQ-SHARED-004, REQ-SHARED-010, REQ-SHARED-011.

## 18. Incomplete discovery areas

| Area | Status | Reason |
|---|---|---|
| EgyptAir hold expiry (T-06) | Open | Expiry 22 Dec 00:00 not yet reached/observed; check ~00:15, recheck +30–45 min if still On Hold. No pay/cancel/modify. |
| Coupon payment, usage count, reports | Blocked | KO-001; not retried by instruction. |
| Modify / Cancel (customer and Admin) | Not explored | No action confirmed; cancel/refund need separate approval. |
| Payment link completion | Not tested | Link created, not paid. |
| Role denial verification | Open | AR-005: no read-only account. |
| Admin write actions | Not exercised | Blank booking, Retrieve PNR, Direct payment, ads, roles, staff, markup/discount/pay-later, Resource publish. |
| Portal pages | Partial | Search, checkout and My trips only partly covered (see `module_inventory.md`: Portal 4.5/7, Admin 9/10; inspection coverage, not verified behavior). |
| Reports | Partial | Not re-read after Initiated records appeared. |
| Notifications | Not verified | No test mailbox (AR-003). |
| Additional service markup | Not accessible | Labelled "Soon". |

## 19. Evidence and source-document references

Evidence: `modules/Portal/*/evidence/`, `modules/Admin/*`, `modules/Shared/`; screenshots named {Area}_{Module}_{Page}_{Scenario}.png. No credentials, card data or payment-link tokens are stored.

Supporting documents: `requirements_traceability.md`, `discovery_coverage.md`, `open_questions.md`, `evidence_verification_report.md`, `business_owner_review_queue.md`, `documentation_consistency_report.md`, `business_clarifications.md`, `known_observations.md`, `KO-001_coupon_bookings_init_500.md`, `access_requests.md`, `test_booking_log.md`, `test_records_created.md`, `pricing_discovery.md`, `module_inventory.md`, `module_dependencies.md`, `booking_lifecycle.md`, `payment_lifecycle.md`, `business_flows.md`, `PRD_UserStories.md`, `portal_discovery_checkpoint4.md`, `admin_readonly_checkpoint4.md`.

## Unresolved assumptions
- A-1: The Admin rule discount (dis2, -3,000) is the cause of the flat discount; not confirmed (BC-021).
- A-2: "Initiated" records come from the traveller step; seen on every checkout, not confirmed as intended (BC-037).
- A-3: Hold expiry will set Hold Expired; inferred from older records only (REQ-SHARED-005).
- A-4: DEV payment gateway is sandbox; supported by STG hosts and test merchant, not proven.
