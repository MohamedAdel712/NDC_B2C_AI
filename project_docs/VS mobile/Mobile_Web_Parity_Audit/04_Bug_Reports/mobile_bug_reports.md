# Mobile Bug Reports

20 issue records (Critical 0, High 2, Medium 9, Low 9). Records typed "environment-related" or "supplier-side" are not confirmed mobile code defects: re-test on a healthy shared backend.

## Environment / configuration findings

| ID | Title | Detail | Evidence |
| --- | --- | --- | --- |
| ENV-001 | Mobile "Staging" build calls the DEV backend | GET/POST requests go to https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 while web STG uses https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1. Prices, deals, travellers, bookings and payment configuration differ, so many comparisons are not like-for-like. | EV-038 |
| ENV-002 | UAT build points to a developer LAN address | com.flywt.uat uses http://192.168.1.73:5001/api/v1 ("No route to host"). It cannot be used for testing on any network except that machine. | EV-039 |
| ENV-003 | Constant EGP 18,000 price offset between mobile (DEV) and web (STG) | Nesma 1,622.80 vs 19,622.80; Flynas 2,341 vs 20,341; F3 5,173.05 vs 23,173.05; round-trip Flynas 7,391 vs 25,391. Base fare on checkout: 145 (mobile) vs 15,145 (web), identical taxes (4,477.80). Likely a markup rule present only on STG. | EV-031,EV-003 |
| ENV-004 | Airline/NDC supplier errors on web STG as well | Hold returns 409 NDC_CONFLICT; Flynas extras returns "The airline rejected the request"; after a successful card authorisation the booking ends at /booking/booking-error?reason=3 ("Authorised, not charged"). No end-to-end booking completed on either platform. | EV-010,EV-037 |

## BUG-001 - Pay now fails: POST /bookings/init returns 500 PAYMENT_INITIATION_FAILED on the DEV backend

| Field | Value |
| --- | --- |
| Related web feature | WF-100 |
| Module / feature | Booking / Pay now by card - gateway redirect |
| Type | API/Integration (environment-related) |
| Severity / Priority | High / P1 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) -> DEV backend; Web comparison on STG |
| Preconditions | Logged in, CAI-JED 20 Jan 2027 Nesma NE 170, traveller saved, terms accepted |
| Description | Selecting Pay now with Payment Card ends with an error banner and no gateway redirect. The same endpoint returns 201 with a checkoutUrl on the web STG backend. |
| Expected | 201 with checkoutUrl; user is redirected to the payment page (as on web). |
| Actual | HTTP 500 {"title":"PAYMENT_INITIATION_FAILED","detail":"We could not start the payment. Please try again."}; UI: "Something went wrong - We couldn't create your booking". |
| Steps to reproduce | 1 Log in. 2 Search CAI->JED one way 20 Jan 2027. 3 Select Nesma NE 170. 4 Continue to Traveller details, pick saved traveller "Mohamed Adel", enter phone, Continue, Continue. 5 On Confirm and pay keep "Pay now", tick terms, tap Pay now. |
| Web execution result | 201 Created, checkoutUrl returned, card accepted (AUTHORIZED) |
| Mobile execution result | 500 PAYMENT_INITIATION_FAILED |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-035,EV-036,EV-009 -> 05_Test_Evidence/screenshots/EV-035_mob_pay_gateway.png; 05_Test_Evidence/screenshots/EV-036_E-M-PAY-NOW-500-netlog.png; 05_Test_Evidence/screenshots/EV-009_gateway_filled.png |
| API evidence | POST https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1/bookings/init -> 500 at 2026-12-24 15:00:53 GMT (612 ms) |
| Backend evidence | DEV payment service initiation failing |

## BUG-002 - Hold booking fails with 409 NDC_CONFLICT (also reproduced on web)

| Field | Value |
| --- | --- |
| Related web feature | WF-101 |
| Module / feature | Booking / Hold booking (pay later) |
| Type | API/Integration (supplier-side) |
| Severity / Priority | High / P1 |
| Platform | Mobile (Android) |
| Environment | Mobile -> DEV backend; Web -> STG backend |
| Preconditions | Logged in; flights NE 170 and NP 427 tried |
| Description | Hold booking (pay later) cannot be completed on either platform; the airline/NDC call returns a conflict. |
| Expected | Booking held with reference and pay-by deadline. |
| Actual | 409 {"title":"NDC_CONFLICT","detail":"The airline could not complete the request. Please search again."} (mobile: NE 170 and NP 427; web: NE 170). |
| Steps to reproduce | Mobile: Confirm and pay > Pay later > accept terms > Hold booking. Web: Payment > Hold now, pay later > tick terms > Hold booking. |
| Web execution result | 409 NDC_CONFLICT |
| Mobile execution result | 409 NDC_CONFLICT |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-037 -> 05_Test_Evidence/screenshots/EV-037_E-M-HOLD-409-netlog.png |
| API evidence | POST .../api/v1/bookings/hold (mobile, dev) and POST .../portal/api/v1/bookings/hold (web, stg) -> 409 |
| Backend evidence | Airline/NDC supplier sandbox rejecting hold |

## BUG-003 - Mobile maps NDC_CONFLICT to "airline didn't accept some details - check your travellers"

| Field | Value |
| --- | --- |
| Related web feature | WF-104 |
| Module / feature | Booking / Supplier error message mapping |
| Type | Behavior mismatch |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Hold booking returns 409 NDC_CONFLICT |
| Description | The API says the airline could not complete the request and the user should search again; the app tells the user to check traveller details, sending them to the wrong remedy. |
| Expected | Message aligned with the API detail (search again / try another flight). |
| Actual | "We couldn't create your booking - The airline didn't accept some details. Check your travellers, then try again." |
| Steps to reproduce | Reproduce BUG-002 and read the banner. |
| Web execution result | UI text for this 409 not captured |
| Mobile execution result | Misleading banner |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-037 -> 05_Test_Evidence/screenshots/EV-037_E-M-HOLD-409-netlog.png |
| API evidence | 409 NDC_CONFLICT detail |
| Backend evidence | - |

## BUG-004 - Google and Facebook sign-in/sign-up missing on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-013 |
| Module / feature | Authentication / Google / Facebook sign-in and sign-up |
| Type | Missing feature |
| Severity / Priority | Medium / P2 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged out |
| Description | Web offers Google and Facebook on both Sign in and Sign up; mobile offers only e-mail/password. |
| Expected | Social login buttons on Log in and Sign up. |
| Actual | No social options on either screen. |
| Steps to reproduce | Welcome > Log in; Welcome > Sign up; inspect screens. |
| Web execution result | Buttons present |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-002,EV-020 -> 05_Test_Evidence/screenshots/EV-002_signin.png; 05_Test_Evidence/screenshots/EV-020_web_signup.png |
| API evidence | Web calls GET /auth/external/providers |
| Backend evidence | - |

## BUG-005 - Favourite flights (saved trips) not available on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-025 |
| Module / feature | Account / Favourite (saved) flights |
| Type | Missing feature |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in |
| Description | Web lets users save flights with a heart on result cards and lists them under Favourites. Mobile has neither. |
| Expected | Heart on cards and a Favourites list. |
| Actual | Not present. |
| Steps to reproduce | Search, inspect result cards; open Profile. |
| Web execution result | 4 saved trips listed |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-013 -> 05_Test_Evidence/screenshots/EV-013_acct_Favourites.png |
| API evidence | Web: GET /me/favourite-flights |
| Backend evidence | - |

## BUG-006 - Notification preferences missing on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-028 |
| Module / feature | Account / Notification preferences (Email/SMS/WhatsApp x 5 categories) |
| Type | Missing feature |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in |
| Description | Web Settings has an Email/SMS/WhatsApp matrix for five message categories. No equivalent on mobile. |
| Expected | Notification settings screen. |
| Actual | Not present. |
| Steps to reproduce | Profile > every entry; Log-in & security. |
| Web execution result | Matrix present |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-012 -> 05_Test_Evidence/screenshots/EV-012_acct_Settings.png |
| API evidence | - |
| Backend evidence | - |

## BUG-007 - No in-app Delete account on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-030 |
| Module / feature | Account / Delete account |
| Type | Missing feature |
| Severity / Priority | Medium / P2 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in |
| Description | Web Settings has Delete account. Mobile has none; in-app deletion is commonly required by app-store policy (to be confirmed by owner). |
| Expected | Delete account option with confirmation. |
| Actual | Not present. |
| Steps to reproduce | Profile > Log-in & security. |
| Web execution result | Present |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-012 -> 05_Test_Evidence/screenshots/EV-012_acct_Settings.png |
| API evidence | - |
| Backend evidence | - |

## BUG-008 - Connected accounts (Google/Facebook) missing on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-029 |
| Module / feature | Account / Connected accounts (Google / Facebook) |
| Type | Missing feature |
| Severity / Priority | Low / P4 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in |
| Description | No way to link or unlink social accounts. |
| Expected | Connected accounts section. |
| Actual | Not present. |
| Steps to reproduce | Profile > Log-in & security. |
| Web execution result | Google connected / Facebook connectable |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-012 -> 05_Test_Evidence/screenshots/EV-012_acct_Settings.png |
| API evidence | - |
| Backend evidence | - |

## BUG-009 - FAQ not available on mobile

| Field | Value |
| --- | --- |
| Related web feature | WF-112 |
| Module / feature | Content / FAQ page |
| Type | Missing feature |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Any |
| Description | Web has an FAQ page fed by the CMS; mobile exposes no FAQ. |
| Expected | FAQ entry under Help & info. |
| Actual | Not present (guest and logged-in). |
| Steps to reproduce | Profile > Help & info and About FlyWT. |
| Web execution result | FAQ loads |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-021 -> 05_Test_Evidence/screenshots/EV-021__en_EGP_faq.png |
| API evidence | Web: GET strapi /faqs |
| Backend evidence | - |

## BUG-010 - No adjacent-date price strip / flexible dates on results

| Field | Value |
| --- | --- |
| Related web feature | WF-079 |
| Module / feature | Search results / Adjacent-date price strip / Other dates |
| Type | Missing feature |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Results displayed |
| Description | Web shows previous/next-day lowest fares and "Other dates"; mobile requires re-entering the search. |
| Expected | Date strip on results. |
| Actual | Not present. |
| Steps to reproduce | Run any search; inspect header. |
| Web execution result | Strip with prices |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-003 -> 05_Test_Evidence/screenshots/EV-003_results.png |
| API evidence | - |
| Backend evidence | - |

## BUG-011 - Cancelled trips tab missing in My bookings

| Field | Value |
| --- | --- |
| Related web feature | WF-042 |
| Module / feature | My trips / Cancelled trips tab |
| Type | Missing feature (to be confirmed) |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in |
| Description | Web groups trips as Upcoming / Past / Cancelled. Mobile shows only Upcoming and Past. Where cancelled bookings appear on mobile was not verified. |
| Expected | Cancelled grouping. |
| Actual | Two tabs only. |
| Steps to reproduce | My bookings. |
| Web execution result | Cancelled (2) |
| Mobile execution result | No tab |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-017 -> 05_Test_Evidence/screenshots/EV-017__en_EGP_account_trips.png |
| API evidence | Web: GET /me/trips?scope=3 |
| Backend evidence | - |

## BUG-012 - Bags filter missing from results filters

| Field | Value |
| --- | --- |
| Related web feature | WF-077 |
| Module / feature | Search results / Baggage filter (checked bag included) |
| Type | Missing feature |
| Severity / Priority | Low / P4 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Results displayed |
| Description | Web has "Checked bag included"; mobile sheet has none. |
| Expected | Baggage filter. |
| Actual | Not present. |
| Steps to reproduce | Results > Filters (scroll fully). |
| Web execution result | Present |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-031 -> 05_Test_Evidence/screenshots/EV-031_mob_results_ow.png |
| API evidence | - |
| Backend evidence | - |

## BUG-013 - Baggage shown as raw API text with "0 pieces"

| Field | Value |
| --- | --- |
| Related web feature | WF-080 |
| Module / feature | Search results / Flight details, baggage and fare rules |
| Type | Data presentation |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Flight selected |
| Description | Review your trip prints "MaximumNumberOfPieces: 0 pieces, MaximumWeightInKilograms: 7 kg", implying zero bags next to a 7 kg allowance. |
| Expected | Formatted allowance, e.g. 7KG cabin / 30KG checked. |
| Actual | Raw property names and "0 pieces". |
| Steps to reproduce | Search CAI-JED, select NE 170, read Baggage. |
| Web execution result | "7KG cabin / 30KG checked" |
| Mobile execution result | Raw text |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-032,EV-004 -> 05_Test_Evidence/screenshots/EV-032_mob_review_trip.png; 05_Test_Evidence/screenshots/EV-004_after_select.png |
| API evidence | - |
| Backend evidence | - |

## BUG-014 - "Continue as guest" silently restores the saved logged-in session; welcome/onboarding shown on every launch

| Field | Value |
| --- | --- |
| Related web feature | WF-011 |
| Module / feature | Authentication / Keep me signed in / Remember me |
| Type | Behavior mismatch |
| Severity / Priority | Medium / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Previously logged in with Remember me |
| Description | After cold start the language chooser, onboarding and welcome screens appear again; choosing "Continue as guest" opens Home as "Good afternoon, Mohamed" with full account data. |
| Expected | Guest mode behaves as guest, or session restore skips the welcome screens. |
| Actual | Guest button = logged-in session. |
| Steps to reproduce | Log in, force-stop, relaunch, Continue > Skip > Continue as guest. |
| Web execution result | Session persists, no welcome flow |
| Mobile execution result | Guest entry exposes account |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-030 -> 05_Test_Evidence/screenshots/EV-030_mob_home_deals.png |
| API evidence | - |
| Backend evidence | - |

## BUG-015 - Company info renders literal "<p>" tags

| Field | Value |
| --- | --- |
| Related web feature | WF-114 |
| Module / feature | Content / About us / company info |
| Type | Data presentation |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Any |
| Description | The same CMS paragraph renders correctly on web but shows escaped HTML on mobile. |
| Expected | Plain paragraph. |
| Actual | Text starts with "<p>This personalized service...". |
| Steps to reproduce | Profile > About FlyWT > Company info. |
| Web execution result | Correct paragraph |
| Mobile execution result | Literal tags |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-042,EV-024 -> 05_Test_Evidence/screenshots/EV-042_E-M-company-info-rawhtml.png; 05_Test_Evidence/screenshots/EV-024__en_EGP_about-us.png |
| API evidence | GET strapi /about-us-pages |
| Backend evidence | - |

## BUG-016 - Find a booking: invalid reference gives generic "couldn't verify your request"

| Field | Value |
| --- | --- |
| Related web feature | WF-047 |
| Module / feature | My trips / Retrieve booking by PNR + email/phone (guest) |
| Type | Behavior mismatch |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Any |
| Description | Web says "No Bookings found with the entered details, please check and try again" and shows support contacts; mobile suggests a temporary problem. |
| Expected | Specific not-found message. |
| Actual | "We couldn't verify your request / Try again in a moment." |
| Steps to reproduce | My bookings > Find a booking > ZZZZZZ + valid e-mail. |
| Web execution result | No Bookings found message |
| Mobile execution result | Generic message |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-019 -> 05_Test_Evidence/screenshots/EV-019_web_retrieve.png |
| API evidence | - |
| Backend evidence | - |

## BUG-017 - Payable total differs from the price shown in results (discount + service charges appear only at payment)

| Field | Value |
| --- | --- |
| Related web feature | WF-098 |
| Module / feature | Booking / Payment fee / discount / markup shown at payment |
| Type | Behavior mismatch (environment-related) |
| Severity / Priority | Medium / P2 |
| Platform | Mobile (Android) |
| Environment | Mobile -> DEV backend; Web -> STG |
| Preconditions | CAI-JED NE 170 |
| Description | Results show EGP 1,622.80, payment shows Discount -3,000, Payment service charge 1,800 (pay later +650 +1,300) and totals 3,422.80 / 3,572.80. Web shows "No fees are added at payment" and charges the listed price. |
| Expected | Same pricing rules on both channels; fees disclosed before payment. |
| Actual | Price changes at the last step on mobile. |
| Steps to reproduce | Select NE 170 and reach Confirm and pay; toggle Pay now / Pay later. |
| Web execution result | Total 19,622.80 = search price |
| Mobile execution result | 3,422.80 / 3,572.80 vs 1,622.80 |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-034,EV-007 -> 05_Test_Evidence/screenshots/EV-034_mob_payment_step.png; 05_Test_Evidence/screenshots/EV-007_web_pay_click.png |
| API evidence | - |
| Backend evidence | Pricing/markup configuration differs between DEV and STG - confirm on one backend |

## BUG-018 - Deals show different prices and content than web

| Field | Value |
| --- | --- |
| Related web feature | WF-110 |
| Module / feature | Content / Deals / hot deals with prices |
| Type | Data mismatch (environment-related) |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile -> DEV; Web -> STG |
| Preconditions | Home |
| Description | DXB-KWI EGP 7,345.26 (web API 25,345.26) and CAI-JED EGP 2,081 (web 20,081). Mobile has 2 deals vs 4; Kuwait deal uses a hotel image. |
| Expected | Same deals on same environment. |
| Actual | Different values. |
| Steps to reproduce | Home > Hot deals; compare with web Deals / GET flights/latest-deals. |
| Web execution result | 25,345.26 / 20,081 |
| Mobile execution result | 7,345.26 / 2,081 |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-030 -> 05_Test_Evidence/screenshots/EV-030_mob_home_deals.png |
| API evidence | GET /flights/latest-deals both |
| Backend evidence | Different backend data |

## BUG-019 - Account overview (next trip / on-hold countdown) missing

| Field | Value |
| --- | --- |
| Related web feature | WF-020 |
| Module / feature | Account / Account overview dashboard |
| Type | Missing feature |
| Severity / Priority | Low / P3 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Logged in with upcoming trip |
| Description | Web account overview highlights the next trip, check-in date and on-hold deadline; mobile has no equivalent on Home or Profile. |
| Expected | Next-trip / on-hold cards. |
| Actual | Not present. |
| Steps to reproduce | Open Home and Profile. |
| Web execution result | Overview cards |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-011 -> 05_Test_Evidence/screenshots/EV-011__en_EGP_account_profile.png |
| API evidence | - |
| Backend evidence | - |

## BUG-020 - Share trip, Ask Windy, airline pages and popular routes missing

| Field | Value |
| --- | --- |
| Related web feature | WF-046 |
| Module / feature | My trips / Share trip |
| Type | Missing feature |
| Severity / Priority | Low / P4 |
| Platform | Mobile (Android) |
| Environment | Mobile Staging 1.0.0 (11) |
| Preconditions | Any |
| Description | Four small web capabilities have no mobile counterpart (Share trip, Ask Windy assistant, /airline pages, Popular routes). Recorded together because they share one business decision; individual rows exist in the matrix (WF-046, WF-005, WF-111, WF-068). |
| Expected | Confirm intent for mobile. |
| Actual | Absent. |
| Steps to reproduce | Compare booking details, Home, search. |
| Web execution result | Present |
| Mobile execution result | Absent |
| Execution mode | Web: headless. Mobile: physical device, not headless |
| Evidence | EV-018,EV-022,EV-001 -> 05_Test_Evidence/screenshots/EV-018_web_trip_detail.png; 05_Test_Evidence/screenshots/EV-022__en_EGP_airline_6E.png; 05_Test_Evidence/screenshots/EV-001_home.png |
| API evidence | - |
| Backend evidence | - |
