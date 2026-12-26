# Web Feature Inventory (source of truth)

Audit date 2026-12-24. Web: https://ndc-b2c-frontend-stg-app.azurewebsites.net/ (routes /en/EGP/...) (STG). Execution: Headless Chromium 156.0.8078.4 (Playwright 1.66.1, headless shell, 1366x900).

Every feature below has a matching row in the parity matrix (same ID). "Web result" states whether the behaviour was executed or only observed.

Discovered logged-out: Home search widget, deals, top airlines, airline pages, FAQ, Contact us, About us, Terms, Privacy, Manage booking (guest retrieve), Sign in / Sign up / Forgot password modals, country-language-currency panel.
Discovered logged-in: account area (Overview, Your details, Trips, Price alerts, Favourites, Travellers, Settings), booking details, favourites and price alerts on results, checkout (Travellers, Extras, Payment), payment gateway.

Related web APIs observed (base https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1 (YARP gateway; headers pos-key=WTEGP, currency-code=EGP)): /auth/login, /auth/refresh, /auth/external/providers, /countries, /currencies, /pos-keys/currencies, /airports, /flights/search, /flights/confirm, /flights/extras, /flights/fare-check, /flights/latest-deals, /bookings/initiated (POST, PUT), /bookings/pay-later/quote, /bookings/hold, /bookings/init, /bookings/process, /coupons/apply, /me/profile, /me/trips?scope=1|2|3, /me/travellers, /me/favourite-flights, /me/favourite-routes, /me/price-alerts, /airlines/top, /airlines/{code}, /reviews/landing; CMS: /faqs, /contact-us-pages, /about-us-pages, /terms-sections, /privacy-policies, /latest-flight-deals, /download-app.

## General

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-001 | Navigation | Main navigation to core areas | Header: Flights, Manage booking, My trips, Deals, Branches | Observed on every page; links resolve |
| WF-002 | Localisation | Language selection (EN / AR) | Language menu offers English and Arabic | Menu lists EN / AR (switch itself not executed on web) |
| WF-003 | Localisation | Currency selection | Currency control lists Egyptian Pound (EGP) only | Only EGP offered |
| WF-004 | Localisation | Country / point-of-sale selection | Country panel with full country list (Country / Language / Currency) | Country list with ~250 countries opened |
| WF-005 | Support | Ask Windy assistant (chat) | "Ask Windy" floating assistant on home and booking pages | Visible on Home and Booking details (not executed) |
| WF-006 | Support | Hotline and support contact | Hotline 19359 in header/footer; Contact us page | Hotline link tel:19359, Contact us page loads |

## Authentication

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-010 | Sign in | Sign in with email and password | Modal: email, password, Sign in; POST /auth/login returns 200 | Login succeeded (200) and session created |
| WF-011 | Sign in | Keep me signed in / Remember me | Checkbox "Keep me signed in on this device" (checked by default) | Present, default checked |
| WF-012 | Sign in | Sign-in validation (empty fields, wrong password) | Inline required-field and credential errors | Not captured - automation selectors returned no message text |
| WF-013 | Social login | Google / Facebook sign-in and sign-up | Google and Facebook buttons on Sign in and Sign up; /auth/external/providers API | Buttons present on both modals |
| WF-014 | Sign up | Create account (sign up) | Full name, email, mobile, password (8+ chars letters+numbers), terms checkbox, Create account | Form observed; account creation not executed |
| WF-015 | Sign in | Forgot password | Inline "Forgot password?" sends reset link to typed email | Link present; not submitted |
| WF-016 | Sign out | Sign out | User menu > Sign out | Present in user menu and Settings |
| WF-017 | Security | Change password | Settings > Change password | Present |

## Account

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-020 | Overview | Account overview dashboard | Greeting, next-trip card with countdown and online check-in date, on-hold card with pay-by countdown, shortcuts | Rendered with live data |
| WF-021 | Profile | Edit personal details (name, phone) | Settings > phone; profile name | Phone field present; save not executed |
| WF-022 | Profile | Own passport / identity details | "Your details": name on passport, DOB, nationality, passport no., issued, expires, issuing country; Edit | Form shown ("Passport missing") |
| WF-023 | Travellers | Saved travellers - list and use at checkout | Saved traveller chips auto-fill passenger form | Auto-fill executed (name, DOB, passport, expiry) |
| WF-024 | Travellers | Saved travellers - add / edit / delete | "+ Add a traveller", Edit per traveller | Present; not executed |
| WF-025 | Favourites | Favourite (saved) flights | Heart on result cards; Favourites tab with "View trip" | Favourites tab lists 4 saved trips |
| WF-026 | Price alerts | Create price alert from results | "Track prices" toggle on results and bell per flight | Toggle present; not executed |
| WF-027 | Price alerts | Manage price alerts (view, toggle, delete, see flights, add) | List shows now / start / target price, alerts on switch, See flights, + Track another route | 5 alerts displayed |
| WF-028 | Settings | Notification preferences (Email/SMS/WhatsApp x 5 categories) | Matrix with switches per channel; booking confirmations required | Matrix shown |
| WF-029 | Settings | Connected accounts (Google / Facebook) | Connect / Disconnect | Google connected, Facebook connectable |
| WF-030 | Settings | Delete account | Settings > Delete account (irreversible) | Present |
| WF-031 | Settings | Contact preferences (phone, preferred currency, preferred country) | Settings > Contact and preferences > Save | Present; not executed |
| WF-032 | Profile | Profile set-up / completion nudge | "Profile set-up - complete 2 more steps" card | Present |
| WF-119 | Settings | "Keys" switch in user menu | User menu item "Keys" with toggle | Visible in menu; purpose unknown |

## My trips

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-040 | List | Upcoming trips list with status and deadline | Cards: status, route, ref WT-.., PNR, price, "pay by" for on hold | 2 upcoming trips incl. on hold with pay-by |
| WF-041 | List | Past trips tab | Past tab | Present |
| WF-042 | List | Cancelled trips tab | Upcoming / Past / Cancelled (2) tabs | Cancelled tab shows 2 trips |
| WF-043 | Booking details | Booking details view | Status badge, booking no., PNR, flights, travellers/tickets, seats/baggage/meals, what we will send, good-to-know, price, Share trip, Ask Windy | Rendered for on-hold booking |
| WF-044 | Booking details | Pay for a held booking from My Booking | Web copy: "Open My Booking ... and pay before the deadline" | On-hold detail page shows NO pay button (only Share trip, Ask Windy, Call) |
| WF-045 | Booking details | Cancel or modify a booking | No self-service control on web detail page (contact support) | No cancel/modify control found |
| WF-046 | Booking details | Share trip | "Share trip" button | Present |
| WF-047 | Retrieve booking | Retrieve booking by PNR + email/phone (guest) | Booking PNR + Email\|Phone Number > Retrieve Booking; invalid -> "No Bookings found with the entered details" | Invalid ref: specific "No Bookings found" message + support contacts |
| WF-048 | Tickets | E-ticket view / download for issued bookings | "Tickets issued - E-tickets for every traveller, as PDF" | Described on detail page; no issued booking opened |

## Flight search

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-060 | Trip type | One-way search | Search CAI-JED 20 Jan 2027 returns results (POST /flights/search) | 600 flights returned, cheapest EGP 19,622.80 (NE 170) |
| WF-061 | Trip type | Round-trip search | CAI-JED 20-25 Jan returns combined outbound+return fares | 600 combined results, cheapest Flynas XY566/XY577 EGP 25,391 |
| WF-062 | Trip type | Multi-city search | Flight 1 + Flight 2 legs, "Add a flight", Search | Form present; search not executed |
| WF-063 | Inputs | Airport autocomplete (origin / destination) | Typing queries GET /airports?Query=&Limit=5 | CAI and JED resolved |
| WF-064 | Inputs | Departure / return date selection | Date fields; return only for round trip | Dates accepted via URL and picker |
| WF-065 | Inputs | Travellers and cabin selection | Adults 12+, Children 2-11, Infants <2 (max 9 + 1 infant/adult), Economy/Premium/Business/First | Options listed |
| WF-066 | Inputs | Direct flights only option | "Direct flights only" toggle and Stops filter | Toggle present; results filter shows Direct count |
| WF-067 | Validation | Search validation messages | "Choose where you are flying from/to." and "Departure date is required." | Messages shown for empty form |
| WF-068 | Shortcuts | Popular routes shortcuts | "Popular:" route chips | Chips present |

## Search results

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-070 | List | Flight result cards | Airline, flight no., times, duration, stops, refundability, baggage, price, Select | Rendered |
| WF-071 | Sorting | Sort: Recommended / Cheapest / Fastest | Three sort tabs with price/duration | Tabs present |
| WF-072 | Filters | Stops filter | Any / Direct / Up to 1 stop with counts | Present |
| WF-073 | Filters | Price range filter | Price range slider | Present |
| WF-074 | Filters | Departure / return time-of-day filter | Night / Morning / Afternoon / Evening | Present |
| WF-075 | Filters | Layover time and layover airport filters | Layover hours; layover airport list with min price | Present |
| WF-076 | Filters | Fare type filter (Refundable / Non-refundable) | Fare Type section with counts | Present |
| WF-077 | Filters | Baggage filter (checked bag included) | "Bags - Checked bag included" filter | Present |
| WF-078 | Filters | Airline filter and best price per airline | Airline chips + Airlines filter (multi-select, Show all N) | Present |
| WF-079 | Dates | Adjacent-date price strip / Other dates | Previous/next day with lowest fare + "Other dates" | Present (EGP 18,642 / 23,155) |
| WF-080 | Details | Flight details, baggage and fare rules | Drawer: Flight details / Fare and price / Baggage info; fare rules (cancellation, date change, no-show, baggage) | Rendered; baggage shown as "7KG cabin / 30KG checked" |
| WF-081 | Details | Fare re-confirmation before booking | POST /flights/confirm; "Your fare is confirmed"; price-change handling (oldPrice/newPrice) | Executed; fare confirmed banner |
| WF-082 | Fares | Fare bundles / brand selection | "Plus fare" with "Change fare" (Flynas) | Bundle auto-selected (+EGP 2,652) |

## Booking

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-090 | Passengers | Passenger details form | Title, first/last, gender, DOB, nationality, passport no., expiry, middle name/frequent flyer, save traveller | Filled via saved traveller and submitted (POST /bookings/initiated, PUT, /flights/extras) |
| WF-091 | Contact | Contact details (email + phone) with required validation | Email and mobile required | "Email/Mobile is required" messages; not prefilled |
| WF-092 | Timing | Fare hold timer during checkout | "Price held for you" countdown (15:00) | 14:55 at start |
| WF-093 | Extras | Extras step availability message | "The airline offers no extras or seat selection for this flight." | Shown for NE 170 |
| WF-094 | Extras | Ancillary baggage / meal selection and pricing | Extras step lists purchasable bags/meals | Not available for tested airline; Flynas errored at extras (airline rejected) |
| WF-095 | Extras | Seat selection | Seat map in extras | Not available for tested airline |
| WF-096 | Pricing | Promo / coupon code | Promo code (optional) + Apply; invalid -> 404 "Invalid coupon code." | Executed: invalid code rejected with message |
| WF-097 | Payment | Payment method choice (Pay now by card / Hold now, pay later) | Two options, none preselected; "Please select a payment method." validation | Executed; validation shown |
| WF-098 | Pricing | Payment fee / discount / markup shown at payment | Total = search price; "No fees are added at payment" | Total EGP 19,622.80 equals search price |
| WF-099 | Terms | Terms acceptance before booking | Checkbox "By completing this booking I agree..."; "Please accept the terms and conditions to proceed." | Executed |
| WF-100 | Payment | Pay now by card - gateway redirect | POST /bookings/init -> 201 + checkoutUrl -> NDC Portal checkout | 201 with checkoutUrl; redirected to checkout; card entered; AUTHORIZED |
| WF-101 | Hold | Hold booking (pay later) | Hold now, pay later -> POST /bookings/hold | 409 NDC_CONFLICT "The airline could not complete the request. Please search again." |
| WF-102 | Payment | Booking confirmation after successful payment | Redirect to processing then confirmation | Authorised, then /booking/booking-error?reason=3 "Authorised, not charged" |
| WF-103 | Payment | Payment failure / cancellation / expiry handling | Booking-error page with Contact Support / Go back to search | Booking-error page shown after airline failure |
| WF-104 | Errors | Supplier error message mapping | Hold failure message (UI text not captured on web) | API 409 detail captured; UI text not captured |

## Content

| ID | Submodule | Feature | Expected behaviour (web) | Web result |
| --- | --- | --- | --- | --- |
| WF-110 | Deals | Deals / hot deals with prices | Deals section (All, block seats, cheapest this month) fed by /flights/latest-deals | 4 deals, e.g. CAI-JED EGP 20,081, DXB-KWI EGP 25,345.26 |
| WF-111 | Airlines | Top airlines list and airline pages | Airline list on Home; /airline/{code} pages with search CTA | Pages load |
| WF-112 | FAQ | FAQ page | /faq from CMS | Loads (test content) |
| WF-113 | Contact | Contact us | CMS contact cards (hotline, e-mails) | Hotline 19359 plus placeholder CMS e-mails |
| WF-114 | About | About us / company info | CMS About page | Renders paragraphs correctly |
| WF-115 | Legal | Terms & conditions and Privacy policy | CMS pages | Load (T&C holds placeholder text) |
| WF-116 | Branches | Branches | Header "Branches" link; branch list on About page | Link is a "#" anchor; branches on About page |
| WF-117 | Reviews | Customer reviews / ratings | GET /reviews/landing called on Home | API called; review UI not located in rendered text |
| WF-118 | Loyalty | FlyWT wallet / member price (up to 3% back) | "Member price on ... up to 3% back in your FlyWT wallet" | Banner on results |

