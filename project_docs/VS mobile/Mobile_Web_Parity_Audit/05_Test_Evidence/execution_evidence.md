# Execution Evidence

## Execution configuration

| Item | Web | Mobile |
| --- | --- | --- |
| Platform | Web (STG) | Android native app (Flutter)  |
| Execution mode | Headless Chromium 156.0.8078.4 (Playwright 1.66.1, headless shell, 1366x900) | Physical Android device (Redmi Note 12S, Android 15) via adb + uiautomator - NOT headless |
| Browser / device | Chromium headless shell 156.0.8078.4 | Redmi Note 12S (2303CRA44A), Android 15, 1080x2400 |
| Automation | Playwright 1.66.1 (Node 24), cached chromium_headless_shell-1248 binary | adb + uiautomator dump/input, in-app Network log; mobilewright 0.0.72 installed but not used |
| Application version | No version exposed | FlyWT Staging (com.flywt.staging) v1.0.0 (versionCode 11), Flutter UI, installed 2026-10-22, updated 2026-12-23 |
| Backend | https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1 (YARP gateway; headers pos-key=WTEGP, currency-code=EGP) | https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 (no /portal prefix) |
| Account | Supplied test account (same on both) | Supplied test account |
| Payment data | Supplied test card (ending 4242), 01/39 | Supplied test card (not reached) |

## Headless exceptions

Web: headless Chromium (compliant). Mobile: NOT headless - no AVD/system image and no Appium installed (only SDK emulator binary, mobilewright 0.0.72, adb); physical device used. Exception documented, native app tested (not a mobile browser).

Reason: this machine has no Android system image or AVD, so a headless emulator could not be started without a large download; Appium is not installed. The physical device was kept awake (stay-on-USB) and unlocked for the session. No execution is claimed to be headless on mobile.

## Technical limitations

- Mobile and web use different backends (ENV-001); many data-dependent checks are not comparable.
- Mobile staging UI sits behind a staff overlay: a floating Network-log button covers the lower-right (it overlaps the date-picker OK button) and "Control Panel" leaves the app.
- Airline/NDC sandbox errors blocked every booking creation (ENV-004); post-booking flows (ticket issue, confirmation, cancellation) could not be exercised with a new booking.
- Account-changing actions (change password, delete account, create account, edit profile) were deliberately not executed on the shared test account.
- Date-dependent screens and screenshots reflect 2026-12-24.

## Side effects on the shared environments

- Web STG: about six unpaid "initiated" bookings were created (e.g. WT-26122489252), one card payment was authorised and not charged (payment order b77d7ac4-...).
- Mobile DEV: no booking was created (both attempts failed); one price alert (5% threshold) was created for the test account from the results screen.

## Executed scenarios

| Test | Business flow | Web | Mobile | Parity | Evidence |
| --- | --- | --- | --- | --- | --- |
| TC-001 | Authentication: Log in with test account | Success (200) | Success | MATCH | EV-002 |
| TC-002 | Search: One-way CAI-JED 20 Jan 2027 | 600 flights | 179-966 flights (streaming) | MATCH | EV-003,EV-031 |
| TC-003 | Search: Round-trip CAI-JED 20-25 Jan 2027 | 600 combos | 52+ combos (streaming) | MATCH | EV-003 |
| TC-004 | Search: Direct filter | 171-177 direct (of 600) | 198 direct (of 966) | MATCH | EV-031 |
| TC-005 | Search: Empty-search validation | 3 messages | 2 messages (destination, date) | MATCH |  |
| TC-006 | Booking: Select flight to fare confirmation / review | Fare confirmed drawer | Review your trip screen | MATCH | EV-004,EV-032 |
| TC-007 | Booking: Passenger details via saved traveller + contact | Submitted; booking initiated | Saved; phone validation OK | MATCH | EV-005,EV-033 |
| TC-008 | Booking: Extras step (airline without extras) | Info message | Info message | MATCH | EV-006 |
| TC-009 | Booking: Invalid promo code | 404 "Invalid coupon code." | Not executed | NEEDS INVESTIGATION | EV-008 |
| TC-010 | Payment: Hold booking (pay later) | 409 NDC_CONFLICT | 409 NDC_CONFLICT (2 flights) | API/INTEGRATION ISSUE | EV-037 |
| TC-011 | Payment: Pay now by card (supplied test card ending 4242) | 201 + checkoutUrl; card AUTHORIZED | 500 PAYMENT_INITIATION_FAILED | API/INTEGRATION ISSUE | EV-009,EV-036 |
| TC-012 | Payment: Booking confirmation after payment | Booking error page (airline failed); "Authorised, not charged" | Not reachable | NEEDS INVESTIGATION | EV-010 |
| TC-013 | Payment: Payment cancellation / expiry | Not executed | Not executed | NEEDS INVESTIGATION |  |
| TC-014 | Post-booking: My trips / My bookings list | 2 upcoming, 2 cancelled | 13 upcoming (dev data) | PARTIALLY WORKING | EV-017 |
| TC-015 | Post-booking: Booking details (on-hold booking) | Full detail incl. Share trip | Detail without Share trip / what-we-send | PARTIALLY WORKING | EV-018 |
| TC-016 | Post-booking: Retrieve booking (invalid reference) | No Bookings found message | Generic could-not-verify message | BEHAVIOR MISMATCH | EV-019 |
| TC-017 | Post-booking: Cancel / modify booking | No self-service (support) | No self-service (support) | MATCH | EV-018 |
| TC-018 | Account: Create price alert | Not executed | Alert created and listed | MATCH |  |
| TC-019 | Account: Language switch to Arabic and back | Menu observed | Executed both directions | MATCH | EV-040 |
| TC-020 | Account: Sign out | Not executed | Executed | MATCH |  |
| TC-021 | Content: About / Terms / Privacy / Contact / Branches | Load | Load | PARTIALLY WORKING | EV-023,EV-024,EV-042 |

## Evidence register

| Evidence ID | Related | Platform | Type | File | Description |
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
