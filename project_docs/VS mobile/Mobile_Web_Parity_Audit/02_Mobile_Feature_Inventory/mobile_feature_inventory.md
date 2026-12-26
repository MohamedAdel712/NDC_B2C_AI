# Mobile Feature Inventory

App: FlyWT Staging (com.flywt.staging) v1.0.0 (versionCode 11), Flutter UI, installed 2026-10-22, updated 2026-12-23. Device: Xiaomi Redmi Note 12S (2303CRA44A), Android 15, 1080x2400, serial EQR8MJ5L498DX8VS, USB. Execution: Physical Android device (Redmi Note 12S, Android 15) via adb + uiautomator - NOT headless.

**Backend warning:** Labelled "Staging" but its network log shows the DEV backend: https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 (no /portal prefix). Web uses a different backend, so data-dependent results are not like-for-like (see ENV-001).

## Mobile features mapped to web features (located on mobile)

| Mobile ID | Web ID | Module | Submodule | Feature | Availability | Execution result | Parity status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| MF-001 | WF-001 | General | Navigation | Main navigation to core areas | Yes | Bottom tabs Search / My bookings / Profile; Deals on Home; Branches under Profile > Help & info. All core areas reachable | MATCH |
| MF-002 | WF-002 | General | Localisation | Language selection (EN / AR) | Yes | Switched to Arabic: full app, RTL layout, tabs translated; switched back to English OK | MATCH |
| MF-003 | WF-003 | General | Localisation | Currency selection | Yes | Currency sheet lists only EGP (selected) | MATCH |
| MF-004 | WF-004 | General | Localisation | Country / point-of-sale selection | Partial | Only a "Test location (Testing only)" country override list in Preferences (Auto by default); no user-facing country selector. Override list not executed | NEEDS INVESTIGATION |
| MF-005 | WF-006 | General | Support | Hotline and support contact | Yes | Hotline chips and Call buttons on Home, Contact us, booking details | MATCH |
| MF-006 | WF-010 | Authentication | Sign in | Sign in with email and password | Yes | Login with same credentials succeeded; Home shows "Good afternoon, Mohamed" | MATCH |
| MF-007 | WF-011 | Authentication | Sign in | Keep me signed in / Remember me | Yes | "Remember me" present (checked); session persisted across a cold start | MATCH |
| MF-008 | WF-012 | Authentication | Sign in | Sign-in validation (empty fields, wrong password) | Yes | Not executed | NEEDS INVESTIGATION |
| MF-009 | WF-014 | Authentication | Sign up | Create account (sign up) | Yes | Form present (first/last name, email, phone, password, confirm, terms). Empty submit shows "This field is required." per field. Account creation not executed | NEEDS INVESTIGATION |
| MF-010 | WF-015 | Authentication | Sign in | Forgot password | Yes | Screen present (email, Send reset link, Back to log in). Not submitted | NEEDS INVESTIGATION |
| MF-011 | WF-016 | Authentication | Sign out | Sign out | Yes | Log out > confirmation dialog > returns to welcome screen; session cleared | MATCH |
| MF-012 | WF-017 | Authentication | Security | Change password | Yes | Log-in & security > Change password entry present | NEEDS INVESTIGATION |
| MF-013 | WF-021 | Account | Profile | Edit personal details (name, phone) | Yes | Personal details: name, phone (+20), e-mail read-only, "Save your details". Save not executed | NEEDS INVESTIGATION |
| MF-014 | WF-022 | Account | Profile | Own passport / identity details | Partial | "Add passport details" opens Saved travellers list; no dedicated own-passport form | PARTIALLY WORKING |
| MF-015 | WF-023 | Account | Travellers | Saved travellers - list and use at checkout | Yes | Picker lists saved travellers; selecting fills title, names, DOB, gender, nationality, document, dates | MATCH |
| MF-016 | WF-024 | Account | Travellers | Saved travellers - add / edit / delete | Yes | "Add a traveller" and traveller rows present. Not executed | NEEDS INVESTIGATION |
| MF-017 | WF-026 | Account | Price alerts | Create price alert from results | Yes | Track price sheet (Any/5%/10%/20%) > Track this price created alert; appears in Price alerts list | MATCH |
| MF-018 | WF-027 | Account | Price alerts | Manage price alerts (view, toggle, delete, see flights, add) | Partial | List shows route, date, price at creation and threshold with a switch; swipe-to-delete per copy. No now/target comparison, no See flights, no Track another route. Toggle/delete not executed | PARTIALLY WORKING |
| MF-019 | WF-031 | Account | Settings | Contact preferences (phone, preferred currency, preferred country) | Partial | Phone in Personal details; currency in Preferences; no persisted preferred country (test override only) | PARTIALLY WORKING |
| MF-020 | WF-032 | Account | Profile | Profile set-up / completion nudge | Yes | "75% complete" card with Add passport details | MATCH |
| MF-021 | WF-040 | My trips | List | Upcoming trips list with status and deadline | Yes | "Upcoming · 13": status (Confirmed / ticket to follow / On hold · payment due), ref, route, date, "Pay by ..." | MATCH |
| MF-022 | WF-041 | My trips | List | Past trips tab | Yes | "Past" switch present. Not opened | NEEDS INVESTIGATION |
| MF-023 | WF-043 | My trips | Booking details | Booking details view | Partial | Details: itinerary, travellers, price (base/taxes/total), fare & extras, support card. No PNR label, no "what we will send", no "good to know", no Share trip | PARTIALLY WORKING |
| MF-024 | WF-044 | My trips | Booking details | Pay for a held booking from My Booking | Partial | Detail shows "Call 19359 to pay"; no in-app payment | NEEDS INVESTIGATION |
| MF-025 | WF-045 | My trips | Booking details | Cancel or modify a booking | Yes | "Need to change or cancel? Our team handles changes. Call 19359." | MATCH |
| MF-026 | WF-047 | My trips | Retrieve booking | Retrieve booking by PNR + email/phone (guest) | Yes | Guest tab has PNR + Email/Mobile toggle. Invalid ref: "We couldn't verify your request - Try again in a moment" (generic, misleading) | BEHAVIOR MISMATCH |
| MF-027 | WF-048 | My trips | Tickets | E-ticket view / download for issued bookings | Partial | Held booking shows "E-tickets Not issued yet". Issued bookings not opened | NEEDS INVESTIGATION |
| MF-028 | WF-060 | Flight search | Trip type | One-way search | Yes | Search returned 179-966 flights (streaming), cheapest EGP 1,622.80 (NE 170, same flight) | MATCH |
| MF-029 | WF-061 | Flight search | Trip type | Round-trip search | Yes | Range picker executed; 52+ combined results, cheapest same Flynas pair EGP 7,391 | MATCH |
| MF-030 | WF-062 | Flight search | Trip type | Multi-city search | Yes | Form present (Flight 1/2, Add a flight). Search not executed | NEEDS INVESTIGATION |
| MF-031 | WF-063 | Flight search | Inputs | Airport autocomplete (origin / destination) | Yes | Needs >=3 letters; "Jed" returned JED - Jeddah | MATCH |
| MF-032 | WF-064 | Flight search | Inputs | Departure / return date selection | Yes | One-way date picker and round-trip range picker both executed | MATCH |
| MF-033 | WF-065 | Flight search | Inputs | Travellers and cabin selection | Yes | Adults/Children/Infants steppers and 4 cabin classes listed | MATCH |
| MF-034 | WF-066 | Flight search | Inputs | Direct flights only option | Yes | Direct quick filter executed: 966 -> 198 flights, count equals filter sheet | MATCH |
| MF-035 | WF-067 | Flight search | Validation | Search validation messages | Yes | "Choose where you are flying to." and "Departure date is required." shown | MATCH |
| MF-036 | WF-070 | Search results | List | Flight result cards | Yes | Cards expose airline, times, duration, stops, refundability, price (accessibility text) | MATCH |
| MF-037 | WF-071 | Search results | Sorting | Sort: Recommended / Cheapest / Fastest | Yes | Sort sheet lists Cheapest (default), Recommended, Fastest. Selection not executed | NEEDS INVESTIGATION |
| MF-038 | WF-072 | Search results | Filters | Stops filter | Yes | Stops with counts (Direct 198, 1 stop 768, 2+ none) and Direct quick filter executed | MATCH |
| MF-039 | WF-073 | Search results | Filters | Price range filter | Yes | Price slider (EGP 1,622 - 130,819) present; not executed | NEEDS INVESTIGATION |
| MF-040 | WF-074 | Search results | Filters | Departure / return time-of-day filter | Yes | Departure time buckets (Morning, Afternoon ... with counts) present; not executed | NEEDS INVESTIGATION |
| MF-041 | WF-075 | Search results | Filters | Layover time and layover airport filters | Yes | Layover time buckets and airport checkboxes present; not executed | NEEDS INVESTIGATION |
| MF-042 | WF-076 | Search results | Filters | Fare type filter (Refundable / Non-refundable) | Partial | "Refundable" quick filter only (no Non-refundable option, no counts); not executed | PARTIALLY WORKING |
| MF-043 | WF-078 | Search results | Filters | Airline filter and best price per airline | Yes | "Best price by airline" chips toggle filter: Nile Air chip filtered list to Nile Air flights | MATCH |
| MF-044 | WF-080 | Search results | Details | Flight details, baggage and fare rules | Yes | "Review your trip": details, baggage and cancel/date-change rules present. Baggage shown as raw "MaximumNumberOfPieces: 0 pieces, MaximumWeightInKilograms: 7 kg" | DATA MISMATCH |
| MF-045 | WF-081 | Search results | Details | Fare re-confirmation before booking | Partial | No explicit confirmation message observed; backend call not inspected | NEEDS INVESTIGATION |
| MF-046 | WF-082 | Search results | Fares | Fare bundles / brand selection | Yes | "Select fare" screen (Plus +EGP 2,652 selected, Light Super Flex +EGP 834) with Step 1 of 2 outbound / Step 2 of 2 return | MATCH |
| MF-047 | WF-090 | Booking | Passengers | Passenger details form | Yes | Title, first/middle/last, DOB, gender, nationality, document no., issue date, expiry, issuing country; saved with "Save Adult 1" | MATCH |
| MF-048 | WF-091 | Booking | Contact | Contact details (email + phone) with required validation | Yes | E-mail prefilled from profile; empty phone -> "This field is required." | MATCH |
| MF-049 | WF-092 | Booking | Timing | Fare hold timer during checkout | Yes | "Time left to book" countdown (19 minutes) in every step | MATCH |
| MF-050 | WF-093 | Booking | Extras | Extras step availability message | Yes | "The airline doesn't offer extras for this trip. You can continue." | MATCH |
| MF-051 | WF-096 | Booking | Pricing | Promo / coupon code | Yes | "Have a coupon code?" button present. Not executed | NEEDS INVESTIGATION |
| MF-052 | WF-097 | Booking | Payment | Payment method choice (Pay now by card / Hold now, pay later) | Yes | Both options present; "Pay now" preselected; switching to Pay later changes totals | BEHAVIOR MISMATCH |
| MF-053 | WF-098 | Booking | Pricing | Payment fee / discount / markup shown at payment | Yes | Payment step adds Discount -3,000, Payment service charge 1,800 (pay later: +650 charge +1,300); payable 3,422.80 vs 1,622.80 shown in results | BEHAVIOR MISMATCH |
| MF-054 | WF-099 | Booking | Terms | Terms acceptance before booking | Yes | Checkbox with links; "Please accept the terms to continue" executed | MATCH |
| MF-055 | WF-100 | Booking | Payment | Pay now by card - gateway redirect | Yes | Pay now -> POST /bookings/init returned 500 PAYMENT_INITIATION_FAILED; UI "We couldn't create your booking" | API/INTEGRATION ISSUE |
| MF-056 | WF-101 | Booking | Hold | Hold booking (pay later) | Yes | POST /bookings/hold -> 409 NDC_CONFLICT on Nesma and Nile Air; UI "The airline didn't accept some details" | API/INTEGRATION ISSUE |
| MF-057 | WF-103 | Booking | Payment | Payment failure / cancellation / expiry handling | Partial | Mobile shows inline error and keeps entered details; gateway decline/cancel/expiry paths not reached | NEEDS INVESTIGATION |
| MF-058 | WF-104 | Booking | Errors | Supplier error message mapping | Yes | 409 NDC_CONFLICT shown as "The airline didn't accept some details. Check your travellers" (misleading; API says search again) | BEHAVIOR MISMATCH |
| MF-059 | WF-110 | Content | Deals | Deals / hot deals with prices | Yes | "Hot deals" carousel: DXB-KWI EGP 7,345.26, CAI-JED EGP 2,081 (2 deals, dev data and images) | DATA MISMATCH |
| MF-060 | WF-113 | Content | Contact | Contact us | Yes | Hotline 19359, support@flywt.com, social links (hard-coded values) | DATA MISMATCH |
| MF-061 | WF-114 | Content | About | About us / company info | Yes | Company info shows same text but one paragraph displays literal "<p>" tags | DATA MISMATCH |
| MF-062 | WF-115 | Content | Legal | Terms & conditions and Privacy policy | Yes | Terms & conditions and Privacy policy screens load same CMS content | MATCH |
| MF-063 | WF-116 | Content | Branches | Branches | Yes | Dedicated screen: 11 branches, search, Directions and Email buttons | MATCH |

## Mobile-only functionality

| Mobile ID | Web ID | Module | Submodule | Feature | Availability | Notes | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| MX-001 | - | Onboarding | - | Language chooser + 3 onboarding slides on every cold start | Yes (mobile-only) | Executed; shown on each launch (even when logged in) | n/a |
| MX-002 | - | Authentication | - | Welcome screen: Log in / Sign up / Continue as guest | Yes (mobile-only) | Executed; "Continue as guest" re-enters saved session when one exists (BUG-014) | n/a |
| MX-003 | - | Diagnostics | - | In-app "Network log" overlay (long-press floating button) | Yes (mobile-only) | Executed; used for API evidence | n/a |
| MX-004 | - | Staff | - | "Control Panel / Staff" bar and Profile > Control Panel | Yes (mobile-only) | Executed once: Control Panel hands off to the phone's own app drawer (outside the app) - not tested further | n/a |
| MX-005 | - | Search | - | Recent searches list with Clear | Yes (mobile-only) | Executed; entries visible; re-running a recent search did not populate the form reliably in one attempt (not logged as bug) | n/a |
| MX-006 | - | Search | - | Swap origin/destination button | Yes (mobile-only) | Present (not executed) | n/a |
| MX-007 | - | Results | - | Streaming results banner "Still searching more airlines..." and live count | Yes (mobile-only) | Executed | n/a |
| MX-008 | - | Results | - | Price alert threshold (Any/5%/10%/20%) | Yes (mobile-only) | Executed | n/a |
| MX-009 | - | Account | - | Test location country override (testing only) | Yes (mobile-only) | Opened; not executed | n/a |
| MX-010 | - | Help | - | Our branches screen with search, Directions, Email | Yes (mobile-only) | Opened | n/a |
| MX-011 | - | Account | - | Saved traveller types incl. child and infant | Yes (mobile-only) | Listed (6 travellers) | n/a |

## Web features NOT found on mobile

| Web ID | Feature | Status |
| --- | --- | --- |
| WF-005 | Ask Windy assistant (chat) | MISSING ON MOBILE |
| WF-013 | Google / Facebook sign-in and sign-up | MISSING ON MOBILE |
| WF-020 | Account overview dashboard | MISSING ON MOBILE |
| WF-025 | Favourite (saved) flights | MISSING ON MOBILE |
| WF-028 | Notification preferences (Email/SMS/WhatsApp x 5 categories) | MISSING ON MOBILE |
| WF-029 | Connected accounts (Google / Facebook) | MISSING ON MOBILE |
| WF-030 | Delete account | MISSING ON MOBILE |
| WF-042 | Cancelled trips tab | MISSING ON MOBILE |
| WF-046 | Share trip | MISSING ON MOBILE |
| WF-068 | Popular routes shortcuts | MISSING ON MOBILE |
| WF-077 | Baggage filter (checked bag included) | MISSING ON MOBILE |
| WF-079 | Adjacent-date price strip / Other dates | MISSING ON MOBILE |
| WF-111 | Top airlines list and airline pages | MISSING ON MOBILE |
| WF-112 | FAQ page | MISSING ON MOBILE |
| WF-117 | Customer reviews / ratings | NEEDS INVESTIGATION |
| WF-118 | FlyWT wallet / member price (up to 3% back) | NEEDS INVESTIGATION |
| WF-119 | "Keys" switch in user menu | NEEDS INVESTIGATION |
