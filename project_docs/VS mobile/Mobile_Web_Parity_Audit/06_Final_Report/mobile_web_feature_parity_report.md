# Mobile vs Web Functional Feature Parity Report

## 1. Executive Summary

The web application (STG) was explored first and 83 functional features were inventoried. Each was searched for in the native Android app (FlyWT Staging 1.0.0 (11)) and executed wherever the environment allowed.

- **Functional parity: 36.1%** (30/83 MATCH). **Coverage: 71.1%** (59/83 with a determinate result); 24 features could not be verified and are not counted as MATCH.
- **Missing on mobile (14):** Ask Windy, Google/Facebook login, account overview, favourites, notification preferences, connected accounts, delete account, cancelled-trips tab, share trip, popular routes, bags filter, date strip, airline pages, FAQ.
- **Partially working (5), behaviour mismatches (4), data mismatches (4).**
- **No confirmed "not working" mobile feature, but the purchase flow could not be completed.** Pay now returns 500 PAYMENT_INITIATION_FAILED on mobile; hold returns 409 NDC_CONFLICT on mobile and web alike; on web the card is authorised and the booking then fails at the airline. These are API/integration issues (2 features), not proven mobile defects.
- **Critical caveat:** the mobile "Staging" build talks to the **DEV** backend while web uses **STG** (ENV-001), so prices (constant EGP 18,000 offset), deals, travellers, bookings and payment fees are not like-for-like. The UAT build points to a developer LAN address and cannot be used (ENV-002).
- **Headless:** web ran headless; mobile ran on a physical device and is **not** headless (no AVD/Appium available).

## 2. Audit Scope

Functional parity only (features, business rules, validation, data, API behaviour). Visual/layout differences were not assessed. Web is the source of truth. Source code was not modified; no real payment was used (supplied test card only).

## 3. Applications and Environments

| Item | Web | Mobile |
| --- | --- | --- |
| Target | https://ndc-b2c-frontend-stg-app.azurewebsites.net/ (routes /en/EGP/...) | FlyWT Staging (com.flywt.staging) v1.0.0 (versionCode 11), Flutter UI, installed 2026-10-22, updated 2026-12-23 |
| Environment label | STG | Labelled "Staging" but its network log shows the DEV backend |
| API | https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1 (YARP gateway; headers pos-key=WTEGP, currency-code=EGP) | https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 (no /portal prefix) |
| CMS | https://ndc-b2c-strapi-stg.northeurope.cloudapp.azure.com/api (Strapi) | https://ndc-b2c-strapi-stg.northeurope.cloudapp.azure.com/api (same Strapi as web) |
| Payment | https://ndc-wt-payment-stg-frontend.azurewebsites.net/checkout (Mastercard Gateway, Banque Misr, merchant TESTWONDERTEST) | Not reached (BUG-001) |
| Other | - | com.flywt.uat v1.0.0 (code 3) installed but its API base is http://192.168.1.73:5001/api/v1 (developer LAN IP, "No route to host") - unusable |
| Account | Same test account (Mohamed Adel) authenticates on both backends; data differs between backends | Same test account (Mohamed Adel) authenticates on both backends; data differs between backends |

| ID | Environment finding | Detail |
| --- | --- | --- |
| ENV-001 | Mobile "Staging" build calls the DEV backend | GET/POST requests go to https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 while web STG uses https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1. Prices, deals, travellers, bookings and payment configuration differ, so many comparisons are not like-for-like. |
| ENV-002 | UAT build points to a developer LAN address | com.flywt.uat uses http://192.168.1.73:5001/api/v1 ("No route to host"). It cannot be used for testing on any network except that machine. |
| ENV-003 | Constant EGP 18,000 price offset between mobile (DEV) and web (STG) | Nesma 1,622.80 vs 19,622.80; Flynas 2,341 vs 20,341; F3 5,173.05 vs 23,173.05; round-trip Flynas 7,391 vs 25,391. Base fare on checkout: 145 (mobile) vs 15,145 (web), identical taxes (4,477.80). Likely a markup rule present only on STG. |
| ENV-004 | Airline/NDC supplier errors on web STG as well | Hold returns 409 NDC_CONFLICT; Flynas extras returns "The airline rejected the request"; after a successful card authorisation the booking ends at /booking/booking-error?reason=3 ("Authorised, not charged"). No end-to-end booking completed on either platform. |

## 4. Application and Build Information

- Web: No version/build identifier exposed by the web app. Backend gateway YARP (/portal/api/v1).
- Mobile: FlyWT Staging (com.flywt.staging) v1.0.0 (versionCode 11), Flutter UI, installed 2026-10-22, updated 2026-12-23; device Xiaomi Redmi Note 12S (2303CRA44A), Android 15, 1080x2400, serial EQR8MJ5L498DX8VS, USB.
- Both backends return the same response envelope {requestId, succeeded, isFile, statusCode, data}; API version headers were not captured on either platform.

## 5. Headless Execution Configuration

- Web: Headless Chromium 156.0.8078.4 (Playwright 1.66.1, headless shell, 1366x900); no visible browser; screenshots, API responses and console were captured; one consistent browser configuration.
- Mobile: Physical Android device (Redmi Note 12S, Android 15) via adb + uiautomator - NOT headless. Web: headless Chromium (compliant). Mobile: NOT headless - no AVD/system image and no Appium installed (only SDK emulator binary, mobilewright 0.0.72, adb); physical device used. Exception documented, native app tested (not a mobile browser).
- Equivalent scenarios used the same account and the same flight (CAI-JED 20 Jan 2027, Nesma NE 170 / Flynas round trip) wherever possible.

## 6. Web Feature Inventory

83 features across 8 modules: General (6), Authentication (8), Account (14), My trips (9), Flight search (9), Search results (13), Booking (15), Content (9). Full detail: 01_Web_Feature_Inventory/web_feature_inventory.md and web_module_inventory.csv.

## 7. Mobile Feature Inventory

63 web features were located on mobile (fully or partly); 17 were not found; 3 could not be reached. Mobile-only additions: Language chooser + 3 onboarding slides on every cold start; Welcome screen: Log in / Sign up / Continue as guest; In-app "Network log" overlay (long-press floating button); "Control Panel / Staff" bar and Profile > Control Panel; Recent searches list with Clear; Swap origin/destination button; Streaming results banner "Still searching more airlines..." and live count; Price alert threshold (Any/5%/10%/20%); Test location country override (testing only); Our branches screen with search, Directions, Email; Saved traveller types incl. child and infant. Full detail: 02_Mobile_Feature_Inventory/.

## 8. Complete Feature Parity Matrix

| ID | Module | Feature | Mobile availability | Parity status | Severity | Priority | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| WF-001 | General / Navigation | Main navigation to core areas | Yes | MATCH | - | - | EV-001,EV-030 |
| WF-002 | General / Localisation | Language selection (EN / AR) | Yes | MATCH | - | - | EV-040 |
| WF-003 | General / Localisation | Currency selection | Yes | MATCH | - | - |  |
| WF-004 | General / Localisation | Country / point-of-sale selection | Partial | NEEDS INVESTIGATION | Medium | P3 |  |
| WF-005 | General / Support | Ask Windy assistant (chat) | No | MISSING ON MOBILE | Low | P4 | EV-018 |
| WF-006 | General / Support | Hotline and support contact | Yes | MATCH | - | - | EV-023 |
| WF-010 | Authentication / Sign in | Sign in with email and password | Yes | MATCH | - | - | EV-002 |
| WF-011 | Authentication / Sign in | Keep me signed in / Remember me | Yes | MATCH | - | - |  |
| WF-012 | Authentication / Sign in | Sign-in validation (empty fields, wrong password) | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-013 | Authentication / Social login | Google / Facebook sign-in and sign-up | No | MISSING ON MOBILE | Medium | P2 | EV-002,EV-020 |
| WF-014 | Authentication / Sign up | Create account (sign up) | Yes | NEEDS INVESTIGATION | Low | P4 | EV-041,EV-020 |
| WF-015 | Authentication / Sign in | Forgot password | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-016 | Authentication / Sign out | Sign out | Yes | MATCH | - | - |  |
| WF-017 | Authentication / Security | Change password | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-020 | Account / Overview | Account overview dashboard | No | MISSING ON MOBILE | Low | P3 | EV-011 |
| WF-021 | Account / Profile | Edit personal details (name, phone) | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-022 | Account / Profile | Own passport / identity details | Partial | PARTIALLY WORKING | Low | P3 | EV-016 |
| WF-023 | Account / Travellers | Saved travellers - list and use at checkout | Yes | MATCH | - | - | EV-033 |
| WF-024 | Account / Travellers | Saved travellers - add / edit / delete | Yes | NEEDS INVESTIGATION | Low | P4 | EV-015 |
| WF-025 | Account / Favourites | Favourite (saved) flights | No | MISSING ON MOBILE | Medium | P3 | EV-013 |
| WF-026 | Account / Price alerts | Create price alert from results | Yes | MATCH | - | - |  |
| WF-027 | Account / Price alerts | Manage price alerts (view, toggle, delete, see flights, add) | Partial | PARTIALLY WORKING | Low | P3 | EV-014 |
| WF-028 | Account / Settings | Notification preferences (Email/SMS/WhatsApp x 5 categories) | No | MISSING ON MOBILE | Medium | P3 | EV-012 |
| WF-029 | Account / Settings | Connected accounts (Google / Facebook) | No | MISSING ON MOBILE | Low | P4 | EV-012 |
| WF-030 | Account / Settings | Delete account | No | MISSING ON MOBILE | Medium | P2 | EV-012 |
| WF-031 | Account / Settings | Contact preferences (phone, preferred currency, preferred country) | Partial | PARTIALLY WORKING | Low | P4 | EV-012 |
| WF-032 | Account / Profile | Profile set-up / completion nudge | Yes | MATCH | - | - |  |
| WF-040 | My trips / List | Upcoming trips list with status and deadline | Yes | MATCH | - | - | EV-017 |
| WF-041 | My trips / List | Past trips tab | Yes | NEEDS INVESTIGATION | Low | P4 | EV-017 |
| WF-042 | My trips / List | Cancelled trips tab | No | MISSING ON MOBILE | Medium | P3 | EV-017 |
| WF-043 | My trips / Booking details | Booking details view | Partial | PARTIALLY WORKING | Low | P3 | EV-018 |
| WF-044 | My trips / Booking details | Pay for a held booking from My Booking | Partial | NEEDS INVESTIGATION | Medium | P2 | EV-018 |
| WF-045 | My trips / Booking details | Cancel or modify a booking | Yes | MATCH | - | - | EV-018 |
| WF-046 | My trips / Booking details | Share trip | No | MISSING ON MOBILE | Low | P4 | EV-018 |
| WF-047 | My trips / Retrieve booking | Retrieve booking by PNR + email/phone (guest) | Yes | BEHAVIOR MISMATCH | Low | P3 | EV-019 |
| WF-048 | My trips / Tickets | E-ticket view / download for issued bookings | Partial | NEEDS INVESTIGATION | Medium | P2 |  |
| WF-060 | Flight search / Trip type | One-way search | Yes | MATCH | - | - | EV-003,EV-031 |
| WF-061 | Flight search / Trip type | Round-trip search | Yes | MATCH | - | - | EV-003 |
| WF-062 | Flight search / Trip type | Multi-city search | Yes | NEEDS INVESTIGATION | Medium | P3 |  |
| WF-063 | Flight search / Inputs | Airport autocomplete (origin / destination) | Yes | MATCH | - | - |  |
| WF-064 | Flight search / Inputs | Departure / return date selection | Yes | MATCH | - | - |  |
| WF-065 | Flight search / Inputs | Travellers and cabin selection | Yes | MATCH | - | - |  |
| WF-066 | Flight search / Inputs | Direct flights only option | Yes | MATCH | - | - | EV-031 |
| WF-067 | Flight search / Validation | Search validation messages | Yes | MATCH | - | - |  |
| WF-068 | Flight search / Shortcuts | Popular routes shortcuts | No | MISSING ON MOBILE | Low | P4 | EV-001 |
| WF-070 | Search results / List | Flight result cards | Yes | MATCH | - | - | EV-003,EV-031 |
| WF-071 | Search results / Sorting | Sort: Recommended / Cheapest / Fastest | Yes | NEEDS INVESTIGATION | Low | P4 | EV-031 |
| WF-072 | Search results / Filters | Stops filter | Yes | MATCH | - | - | EV-031 |
| WF-073 | Search results / Filters | Price range filter | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-074 | Search results / Filters | Departure / return time-of-day filter | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-075 | Search results / Filters | Layover time and layover airport filters | Yes | NEEDS INVESTIGATION | Low | P4 |  |
| WF-076 | Search results / Filters | Fare type filter (Refundable / Non-refundable) | Partial | PARTIALLY WORKING | Low | P4 | EV-031 |
| WF-077 | Search results / Filters | Baggage filter (checked bag included) | No | MISSING ON MOBILE | Low | P4 | EV-031 |
| WF-078 | Search results / Filters | Airline filter and best price per airline | Yes | MATCH | - | - | EV-031 |
| WF-079 | Search results / Dates | Adjacent-date price strip / Other dates | No | MISSING ON MOBILE | Medium | P3 | EV-003 |
| WF-080 | Search results / Details | Flight details, baggage and fare rules | Yes | DATA MISMATCH | Low | P3 | EV-004,EV-032 |
| WF-081 | Search results / Details | Fare re-confirmation before booking | Partial | NEEDS INVESTIGATION | Medium | P2 | EV-032 |
| WF-082 | Search results / Fares | Fare bundles / brand selection | Yes | MATCH | - | - |  |
| WF-090 | Booking / Passengers | Passenger details form | Yes | MATCH | - | - | EV-005,EV-033 |
| WF-091 | Booking / Contact | Contact details (email + phone) with required validation | Yes | MATCH | - | - | EV-033 |
| WF-092 | Booking / Timing | Fare hold timer during checkout | Yes | MATCH | - | - |  |
| WF-093 | Booking / Extras | Extras step availability message | Yes | MATCH | - | - | EV-006 |
| WF-094 | Booking / Extras | Ancillary baggage / meal selection and pricing | Unknown | NEEDS INVESTIGATION | Medium | P2 |  |
| WF-095 | Booking / Extras | Seat selection | Unknown | NEEDS INVESTIGATION | Medium | P2 |  |
| WF-096 | Booking / Pricing | Promo / coupon code | Yes | NEEDS INVESTIGATION | Medium | P2 | EV-008 |
| WF-097 | Booking / Payment | Payment method choice (Pay now by card / Hold now, pay later) | Yes | BEHAVIOR MISMATCH | Low | P4 | EV-007,EV-034 |
| WF-098 | Booking / Pricing | Payment fee / discount / markup shown at payment | Yes | BEHAVIOR MISMATCH | Medium | P2 | EV-034 |
| WF-099 | Booking / Terms | Terms acceptance before booking | Yes | MATCH | - | - | EV-007,EV-034 |
| WF-100 | Booking / Payment | Pay now by card - gateway redirect | Yes | API/INTEGRATION ISSUE | High | P1 | EV-035,EV-036,EV-009 |
| WF-101 | Booking / Hold | Hold booking (pay later) | Yes | API/INTEGRATION ISSUE | High | P1 | EV-037 |
| WF-102 | Booking / Payment | Booking confirmation after successful payment | Unknown | NEEDS INVESTIGATION | High | P1 | EV-010 |
| WF-103 | Booking / Payment | Payment failure / cancellation / expiry handling | Partial | NEEDS INVESTIGATION | Medium | P2 | EV-010,EV-035 |
| WF-104 | Booking / Errors | Supplier error message mapping | Yes | BEHAVIOR MISMATCH | Low | P3 | EV-037 |
| WF-110 | Content / Deals | Deals / hot deals with prices | Yes | DATA MISMATCH | Low | P3 | EV-030 |
| WF-111 | Content / Airlines | Top airlines list and airline pages | No | MISSING ON MOBILE | Low | P4 | EV-022 |
| WF-112 | Content / FAQ | FAQ page | No | MISSING ON MOBILE | Medium | P3 | EV-021 |
| WF-113 | Content / Contact | Contact us | Yes | DATA MISMATCH | Low | P4 | EV-023 |
| WF-114 | Content / About | About us / company info | Yes | DATA MISMATCH | Low | P3 | EV-024,EV-042 |
| WF-115 | Content / Legal | Terms & conditions and Privacy policy | Yes | MATCH | - | - |  |
| WF-116 | Content / Branches | Branches | Yes | MATCH | - | - |  |
| WF-117 | Content / Reviews | Customer reviews / ratings | No | NEEDS INVESTIGATION | Low | P4 |  |
| WF-118 | Content / Loyalty | FlyWT wallet / member price (up to 3% back) | No | NEEDS INVESTIGATION | Low | P4 | EV-003 |
| WF-119 | Account / Settings | "Keys" switch in user menu | No | NEEDS INVESTIGATION | Low | P4 | EV-005 |

Full matrix with expected behaviour, results and execution modes: 03_Feature_Comparison/feature_parity_matrix.md/.csv and workbook sheet 4.

## 9. Missing Mobile Features

| ID | Feature | Web | Mobile | Severity | Evidence |
| --- | --- | --- | --- | --- | --- |
| WF-005 | Ask Windy assistant (chat) | "Ask Windy" floating assistant on home and booking pages | No assistant / chat entry on any mobile screen (only hotline and email) | Low | EV-018 |
| WF-013 | Google / Facebook sign-in and sign-up | Google and Facebook buttons on Sign in and Sign up; /auth/external/providers API | No Google or Facebook button on Log in or Sign up screens | Medium | EV-002,EV-020 |
| WF-020 | Account overview dashboard | Greeting, next-trip card with countdown and online check-in date, on-hold card with pay-by countdown, shortcuts | Profile has only a completion card and menu list; Home has no next-trip or on-hold card | Low | EV-011 |
| WF-025 | Favourite (saved) flights | Heart on result cards; Favourites tab with "View trip" | No heart on result cards; no Favourites screen in Profile | Medium | EV-013 |
| WF-028 | Notification preferences (Email/SMS/WhatsApp x 5 categories) | Matrix with switches per channel; booking confirmations required | No notification settings anywhere in Profile / Log-in & security | Medium | EV-012 |
| WF-029 | Connected accounts (Google / Facebook) | Connect / Disconnect | Not present | Low | EV-012 |
| WF-030 | Delete account | Settings > Delete account (irreversible) | Not present in Profile or Log-in & security | Medium | EV-012 |
| WF-042 | Cancelled trips tab | Upcoming / Past / Cancelled (2) tabs | Only "Upcoming" and "Past" tabs; no Cancelled grouping | Medium | EV-017 |
| WF-046 | Share trip | "Share trip" button | Not present | Low | EV-018 |
| WF-068 | Popular routes shortcuts | "Popular:" route chips | No popular-route chips (Recent searches provided instead) | Low | EV-001 |
| WF-077 | Baggage filter (checked bag included) | "Bags - Checked bag included" filter | Not present in sheet or quick filters | Low | EV-031 |
| WF-079 | Adjacent-date price strip / Other dates | Previous/next day with lowest fare + "Other dates" | No date strip or flexible-date control on results | Medium | EV-003 |
| WF-111 | Top airlines list and airline pages | Airline list on Home; /airline/{code} pages with search CTA | No airline list or airline pages | Low | EV-022 |
| WF-112 | FAQ page | /faq from CMS | No FAQ entry in Profile, Help & info or About | Medium | EV-021 |

## 10. Non-Working Mobile Features

No feature met the NOT WORKING ON MOBILE definition with a mobile-only cause. Features whose execution failed because of verified API/integration problems:

| ID | Feature | Mobile result | Web result | Evidence |
| --- | --- | --- | --- | --- |
| WF-100 | Pay now by card - gateway redirect | Pay now -> POST /bookings/init returned 500 PAYMENT_INITIATION_FAILED; UI "We couldn't create your booking" | 201 with checkoutUrl; redirected to checkout; card entered; AUTHORIZED | EV-035,EV-036,EV-009 |
| WF-101 | Hold booking (pay later) | POST /bookings/hold -> 409 NDC_CONFLICT on Nesma and Nile Air; UI "The airline didn't accept some details" | 409 NDC_CONFLICT "The airline could not complete the request. Please search again." | EV-037 |

## 11. Partially Implemented Features

| ID | Feature | Web | Mobile | Severity | Evidence |
| --- | --- | --- | --- | --- | --- |
| WF-022 | Own passport / identity details | "Your details": name on passport, DOB, nationality, passport no., issued, expires, issuing country; Edit | "Add passport details" opens Saved travellers list; no dedicated own-passport form | Low | EV-016 |
| WF-027 | Manage price alerts (view, toggle, delete, see flights, add) | List shows now / start / target price, alerts on switch, See flights, + Track another route | List shows route, date, price at creation and threshold with a switch; swipe-to-delete per copy. No now/target comparison, no See flights, no Track another route. Toggle/delete not executed | Low | EV-014 |
| WF-031 | Contact preferences (phone, preferred currency, preferred country) | Settings > Contact and preferences > Save | Phone in Personal details; currency in Preferences; no persisted preferred country (test override only) | Low | EV-012 |
| WF-043 | Booking details view | Status badge, booking no., PNR, flights, travellers/tickets, seats/baggage/meals, what we will send, good-to-know, price, Share trip, Ask Windy | Details: itinerary, travellers, price (base/taxes/total), fare & extras, support card. No PNR label, no "what we will send", no "good to know", no Share trip | Low | EV-018 |
| WF-076 | Fare type filter (Refundable / Non-refundable) | Fare Type section with counts | "Refundable" quick filter only (no Non-refundable option, no counts); not executed | Low | EV-031 |

## 12. Business Logic Differences

| ID | Feature | Web | Mobile | Severity | Evidence |
| --- | --- | --- | --- | --- | --- |
| WF-047 | Retrieve booking by PNR + email/phone (guest) | Booking PNR + Email\|Phone Number > Retrieve Booking; invalid -> "No Bookings found with the entered details" | Guest tab has PNR + Email/Mobile toggle. Invalid ref: "We couldn't verify your request - Try again in a moment" (generic, misleading) | Low | EV-019 |
| WF-097 | Payment method choice (Pay now by card / Hold now, pay later) | Two options, none preselected; "Please select a payment method." validation | Both options present; "Pay now" preselected; switching to Pay later changes totals | Low | EV-007,EV-034 |
| WF-098 | Payment fee / discount / markup shown at payment | Total = search price; "No fees are added at payment" | Payment step adds Discount -3,000, Payment service charge 1,800 (pay later: +650 charge +1,300); payable 3,422.80 vs 1,622.80 shown in results | Medium | EV-034 |
| WF-104 | Supplier error message mapping | Hold failure message (UI text not captured on web) | 409 NDC_CONFLICT shown as "The airline didn't accept some details. Check your travellers" (misleading; API says search again) | Low | EV-037 |

## 13. Data and API Differences

| ID | Feature | Web | Mobile | Notes |
| --- | --- | --- | --- | --- |
| WF-080 | Flight details, baggage and fare rules | Rendered; baggage shown as "7KG cabin / 30KG checked" | "Review your trip": details, baggage and cancel/date-change rules present. Baggage shown as raw "MaximumNumberOfPieces: 0 pieces, MaximumWeightInKilograms: 7 kg" | "0 pieces" next to 7 kg is misleading; web formats it |
| WF-110 | Deals / hot deals with prices | 4 deals, e.g. CAI-JED EGP 20,081, DXB-KWI EGP 25,345.26 | "Hot deals" carousel: DXB-KWI EGP 7,345.26, CAI-JED EGP 2,081 (2 deals, dev data and images) | Environment-related: dev backend returns different deals/prices |
| WF-113 | Contact us | Hotline 19359 plus placeholder CMS e-mails | Hotline 19359, support@flywt.com, social links (hard-coded values) | Web CMS shows placeholder e-mails; mobile uses different static values |
| WF-114 | About us / company info | Renders paragraphs correctly | Company info shows same text but one paragraph displays literal "<p>" tags | Same CMS data renders correctly on web |

See 03_Feature_Comparison/data_and_api_differences.md for the API-level comparison (endpoint, sequence, pricing, hold window, currency).

## 14. End-to-End Test Results

| Test | Flow | Scenario | Web result | Mobile result | Parity | Evidence | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TC-001 | Authentication | Log in with test account | Success (200) | Success | MATCH | EV-002 |  |
| TC-002 | Search | One-way CAI-JED 20 Jan 2027 | 600 flights | 179-966 flights (streaming) | MATCH | EV-003,EV-031 | Price offset - ENV-003 |
| TC-003 | Search | Round-trip CAI-JED 20-25 Jan 2027 | 600 combos | 52+ combos (streaming) | MATCH | EV-003 |  |
| TC-004 | Search | Direct filter | 171-177 direct (of 600) | 198 direct (of 966) | MATCH | EV-031 | Counts differ by backend |
| TC-005 | Search | Empty-search validation | 3 messages | 2 messages (destination, date) | MATCH |  | Origin pre-filled on mobile |
| TC-006 | Booking | Select flight to fare confirmation / review | Fare confirmed drawer | Review your trip screen | MATCH | EV-004,EV-032 | BUG-013 |
| TC-007 | Booking | Passenger details via saved traveller + contact | Submitted; booking initiated | Saved; phone validation OK | MATCH | EV-005,EV-033 |  |
| TC-008 | Booking | Extras step (airline without extras) | Info message | Info message | MATCH | EV-006 |  |
| TC-009 | Booking | Invalid promo code | 404 "Invalid coupon code." | Not executed | NEEDS INVESTIGATION | EV-008 |  |
| TC-010 | Payment | Hold booking (pay later) | 409 NDC_CONFLICT | 409 NDC_CONFLICT (2 flights) | API/INTEGRATION ISSUE | EV-037 | BUG-002, BUG-003 |
| TC-011 | Payment | Pay now by card (supplied test card ending 4242) | 201 + checkoutUrl; card AUTHORIZED | 500 PAYMENT_INITIATION_FAILED | API/INTEGRATION ISSUE | EV-009,EV-036 | BUG-001 |
| TC-012 | Payment | Booking confirmation after payment | Booking error page (airline failed); "Authorised, not charged" | Not reachable | NEEDS INVESTIGATION | EV-010 |  |
| TC-013 | Payment | Payment cancellation / expiry | Not executed | Not executed | NEEDS INVESTIGATION |  |  |
| TC-014 | Post-booking | My trips / My bookings list | 2 upcoming, 2 cancelled | 13 upcoming (dev data) | PARTIALLY WORKING | EV-017 | BUG-011 |
| TC-015 | Post-booking | Booking details (on-hold booking) | Full detail incl. Share trip | Detail without Share trip / what-we-send | PARTIALLY WORKING | EV-018 |  |
| TC-016 | Post-booking | Retrieve booking (invalid reference) | No Bookings found message | Generic could-not-verify message | BEHAVIOR MISMATCH | EV-019 | BUG-016 |
| TC-017 | Post-booking | Cancel / modify booking | No self-service (support) | No self-service (support) | MATCH | EV-018 |  |
| TC-018 | Account | Create price alert | Not executed | Alert created and listed | MATCH |  | Web executed only list view |
| TC-019 | Account | Language switch to Arabic and back | Menu observed | Executed both directions | MATCH | EV-040 |  |
| TC-020 | Account | Sign out | Not executed | Executed | MATCH |  |  |
| TC-021 | Content | About / Terms / Privacy / Contact / Branches | Load | Load | PARTIALLY WORKING | EV-023,EV-024,EV-042 | BUG-015; FAQ missing (BUG-009) |

## 15. Bug Reports

| ID | Feature | Title | Type | Severity | Priority | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| BUG-001 | WF-100 | Pay now fails: POST /bookings/init returns 500 PAYMENT_INITIATION_FAILED on the DEV backend | API/Integration (environment-related) | High | P1 | EV-035,EV-036,EV-009 |
| BUG-002 | WF-101 | Hold booking fails with 409 NDC_CONFLICT (also reproduced on web) | API/Integration (supplier-side) | High | P1 | EV-037 |
| BUG-003 | WF-104 | Mobile maps NDC_CONFLICT to "airline didn't accept some details - check your travellers" | Behavior mismatch | Low | P3 | EV-037 |
| BUG-004 | WF-013 | Google and Facebook sign-in/sign-up missing on mobile | Missing feature | Medium | P2 | EV-002,EV-020 |
| BUG-005 | WF-025 | Favourite flights (saved trips) not available on mobile | Missing feature | Medium | P3 | EV-013 |
| BUG-006 | WF-028 | Notification preferences missing on mobile | Missing feature | Medium | P3 | EV-012 |
| BUG-007 | WF-030 | No in-app Delete account on mobile | Missing feature | Medium | P2 | EV-012 |
| BUG-008 | WF-029 | Connected accounts (Google/Facebook) missing on mobile | Missing feature | Low | P4 | EV-012 |
| BUG-009 | WF-112 | FAQ not available on mobile | Missing feature | Medium | P3 | EV-021 |
| BUG-010 | WF-079 | No adjacent-date price strip / flexible dates on results | Missing feature | Medium | P3 | EV-003 |
| BUG-011 | WF-042 | Cancelled trips tab missing in My bookings | Missing feature (to be confirmed) | Medium | P3 | EV-017 |
| BUG-012 | WF-077 | Bags filter missing from results filters | Missing feature | Low | P4 | EV-031 |
| BUG-013 | WF-080 | Baggage shown as raw API text with "0 pieces" | Data presentation | Low | P3 | EV-032,EV-004 |
| BUG-014 | WF-011 | "Continue as guest" silently restores the saved logged-in session; welcome/onboarding shown on every launch | Behavior mismatch | Medium | P3 | EV-030 |
| BUG-015 | WF-114 | Company info renders literal "<p>" tags | Data presentation | Low | P3 | EV-042,EV-024 |
| BUG-016 | WF-047 | Find a booking: invalid reference gives generic "couldn't verify your request" | Behavior mismatch | Low | P3 | EV-019 |
| BUG-017 | WF-098 | Payable total differs from the price shown in results (discount + service charges appear only at payment) | Behavior mismatch (environment-related) | Medium | P2 | EV-034,EV-007 |
| BUG-018 | WF-110 | Deals show different prices and content than web | Data mismatch (environment-related) | Low | P3 | EV-030 |
| BUG-019 | WF-020 | Account overview (next trip / on-hold countdown) missing | Missing feature | Low | P3 | EV-011 |
| BUG-020 | WF-046 | Share trip, Ask Windy, airline pages and popular routes missing | Missing feature | Low | P4 | EV-018,EV-022,EV-001 |

Full reproduction steps: 04_Bug_Reports/mobile_bug_reports.md/.csv.

## 16. Test Evidence References

| Evidence | Related | Platform | Type | File | Description |
| --- | --- | --- | --- | --- | --- |
| EV-001 | WF-001,WF-068 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-001_home.png | Web home: nav, search widget, popular routes, deals |
| EV-002 | WF-010,WF-013 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-002_signin.png | Web sign-in modal with Google/Facebook |
| EV-003 | WF-060,WF-061,WF-079 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-003_results.png | Web round-trip results: date strip, filters, sort |
| EV-004 | WF-080,WF-081 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-004_after_select.png | Web fare drawer after Select (fare confirmed, fare rules) |
| EV-005 | WF-090 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-005_pax_filled.png | Web passenger step incl. saved travellers and user menu (Keys) |
| EV-006 | WF-093 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-006_extras.png | Web extras step |
| EV-007 | WF-097,WF-099 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-007_web_pay_click.png | Web payment step: "Please select a payment method", terms checkbox, invalid promo |
| EV-008 | WF-096 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-008_web_promo_invalid.png | Web invalid promo code result |
| EV-009 | WF-100 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-009_gateway_filled.png | NDC Portal payment page with test card entered |
| EV-010 | WF-102,WF-103 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-010_web_processing_result.png | Web booking-error page after authorisation |
| EV-011 | WF-020 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-011__en_EGP_account_profile.png | Web account overview |
| EV-012 | WF-028,WF-029,WF-030,WF-031 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-012_acct_Settings.png | Web Settings: notifications, connected accounts, delete account |
| EV-013 | WF-025 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-013_acct_Favourites.png | Web Favourites |
| EV-014 | WF-027 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-014_acct_Price_alerts.png | Web Price alerts |
| EV-015 | WF-024 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-015_acct_Travellers.png | Web Travellers |
| EV-016 | WF-022 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-016_acct_Your_details.png | Web Your details (own passport) |
| EV-017 | WF-040,WF-041,WF-042 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-017__en_EGP_account_trips.png | Web Trips: Upcoming / Past / Cancelled |
| EV-018 | WF-043,WF-044,WF-045,WF-046,WF-005 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-018_web_trip_detail.png | Web booking details (on hold) |
| EV-019 | WF-047 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-019_web_retrieve.png | Web retrieve booking, invalid reference |
| EV-020 | WF-013,WF-014 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-020_web_signup.png | Web sign-up modal |
| EV-021 | WF-112 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-021__en_EGP_faq.png | Web FAQ |
| EV-022 | WF-111 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-022__en_EGP_airline_6E.png | Web airline page |
| EV-023 | WF-006,WF-113 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-023__en_EGP_contact-us.png | Web Contact us |
| EV-024 | WF-114 | Web | Screenshot | 05_Test_Evidence/screenshots/EV-024__en_EGP_about-us.png | Web About us |
| EV-030 | WF-110,WF-001,BUG-014 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-030_mob_home_deals.png | Mobile Home: recent searches, hot deals (EGP 7,345.26 / 2,081) |
| EV-031 | WF-060,WF-066,WF-072,WF-077 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-031_mob_results_ow.png | Mobile results page |
| EV-032 | WF-080 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-032_mob_review_trip.png | Mobile Review your trip (baggage raw text) |
| EV-033 | WF-090,WF-091 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-033_mob_pax_sheet.png | Mobile Add Adult 1 details |
| EV-034 | WF-097,WF-098 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-034_mob_payment_step.png | Mobile Confirm and pay (discount, service charge) |
| EV-035 | WF-100 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-035_mob_pay_gateway.png | Mobile error banner after Pay now |
| EV-036 | WF-100 | Mobile | Network log capture | 05_Test_Evidence/screenshots/EV-036_E-M-PAY-NOW-500-netlog.png | POST /bookings/init 500 PAYMENT_INITIATION_FAILED |
| EV-037 | WF-101,WF-104 | Mobile | Network log capture | 05_Test_Evidence/screenshots/EV-037_E-M-HOLD-409-netlog.png | POST /bookings/hold 409 NDC_CONFLICT |
| EV-038 | ENV-001 | Mobile | Network log capture | 05_Test_Evidence/screenshots/EV-038_netlog_list.png | First network-log entry: GET ndc-b2c-backend-dev-app .../flights/latest-deals |
| EV-039 | ENV-002 | Mobile | Network log capture | 05_Test_Evidence/screenshots/EV-039_uat_netlog.png | UAT build: http://192.168.1.73:5001 No route to host |
| EV-040 | WF-002 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-040_E-M-ARABIC-home.png | Mobile in Arabic (RTL) |
| EV-041 | WF-014 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-041_E-M-signup-empty.png | Mobile sign-up required-field validation |
| EV-042 | WF-114 | Mobile | Screenshot | 05_Test_Evidence/screenshots/EV-042_E-M-company-info-rawhtml.png | Mobile Company info (literal <p>) |

## 17. Coverage Statistics

| Metric | Value |
| --- | --- |
| Web features discovered | 83 |
| Searched on mobile | 83 |
| Located on mobile | 63 |
| Executed on mobile or verified absent | 60 |
| Verified as MATCH | 30 |
| Not verified (NEEDS INVESTIGATION) | 24 |
| Feature Coverage % = Assessed/Total | 59/83 = 71.1% |
| Functional Parity % = MATCH/Total | 30/83 = 36.1% |
| Missing on mobile | 14 |
| Non-working | 0 |
| Partially working | 5 |
| Behaviour mismatches | 4 |
| Data mismatches | 4 |
| API/integration issues | 2 |
| Identified bugs | 20 |

Status distribution: MATCH 30; MISSING ON MOBILE 14; NOT WORKING ON MOBILE 0; PARTIALLY WORKING 5; BEHAVIOR MISMATCH 4; DATA MISMATCH 4; API/INTEGRATION ISSUE 2; NEEDS INVESTIGATION 24; NOT APPLICABLE 0.

## 18. Critical Findings

1. **Environment mismatch (ENV-001/002/003)** - mobile Staging = DEV backend; UAT unusable; constant EGP 18,000 price offset.
2. **No purchase could be completed on either platform** - pay-now 500 on mobile (BUG-001), hold 409 on both (BUG-002), web booking fails after card authorisation (EV-010).
3. **Feature gaps on mobile** - social login, favourites, notification preferences, delete account, FAQ, date strip, cancelled tab and several smaller web capabilities (see section 9).
4. **Pricing behaviour differs at payment** - discount and service charges appear only on mobile at the last step (BUG-017); confirm on one backend.
5. **Small defects** - raw baggage text, literal HTML, misleading error copy, guest entry restoring the session.

## 19. Recommendations

See 06_Final_Report/recommendations.md. Top three: align mobile and web on the same backend and re-run the booking/payment flows; restore a working UAT build; decide and record scope for the missing mobile features.

## 20. Unverified Features and Limitations

| ID | Feature | Why not verified |
| --- | --- | --- |
| WF-004 | Country / point-of-sale selection | Business owner must confirm whether production mobile should expose country selection |
| WF-012 | Sign-in validation (empty fields, wrong password) | Not executed on either platform to avoid locking the shared account |
| WF-014 | Create account (sign up) | Account creation not executed on either platform to avoid creating test users |
| WF-015 | Forgot password | Submission would send e-mail; not executed on either platform |
| WF-017 | Change password | Not executed on either platform: it would change the shared test credential |
| WF-021 | Edit personal details (name, phone) | Save would alter the shared account |
| WF-024 | Saved travellers - add / edit / delete | Would modify shared account data |
| WF-041 | Past trips tab | Not executed |
| WF-044 | Pay for a held booking from My Booking | Web itself shows no pay action - requirement unclear |
| WF-048 | E-ticket view / download for issued bookings | Not executed |
| WF-062 | Multi-city search | Not executed on either platform |
| WF-071 | Sort: Recommended / Cheapest / Fastest | Not executed |
| WF-073 | Price range filter | Not executed |
| WF-074 | Departure / return time-of-day filter | Not executed |
| WF-075 | Layover time and layover airport filters | Not executed |
| WF-081 | Fare re-confirmation before booking | Network log for this step not captured |
| WF-094 | Ancillary baggage / meal selection and pricing | Blocked: tested airlines offer no extras / supplier errors |
| WF-095 | Seat selection | Blocked: no extras on tested airlines |
| WF-096 | Promo / coupon code | Not executed on mobile |
| WF-102 | Booking confirmation after successful payment | Blocked on both platforms by airline/NDC failure |
| WF-103 | Payment failure / cancellation / expiry handling | Gateway-side failure paths not executed |
| WF-117 | Customer reviews / ratings | Web review UI not confirmed |
| WF-118 | FlyWT wallet / member price (up to 3% back) | Feature behind login; not exercised |
| WF-119 | "Keys" switch in user menu | Purpose unclear (possibly staff/POS key switch); not executed |

Other limitations: different backends; no headless emulator; account-changing actions not executed; recordings not captured; mobile hold/pay failures prevented testing of confirmation, ticketing, cancellation and payment-link expiry on mobile.
