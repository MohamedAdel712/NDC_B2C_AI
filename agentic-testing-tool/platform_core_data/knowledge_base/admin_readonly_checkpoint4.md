# Admin Read-Only Exploration - Checkpoint 4 (nothing submitted or saved)

| Module | Route | Fields / controls observed | Notes |
|---|---|---|---|
| Blank booking | #/blank-booking | Sections: 1 Customer contact (Email*, Phone* with +20), 2 Passengers (Title*, First*, Middle, Last*, Passenger type*, Birth date*, Gender, Ticket number; Add/Remove passenger), 3 Flights (Origin*, Destination*, Local departure*, Local arrival*, Carrier code*, Flight number*, Stops*; Add/Remove flight; optional seat/baggage/meal), 4 References and amount (Airline PNR, Supplier, Amount, currency EGP, note). Buttons Reset, Create booking | "Record an offline flight sale. No supplier call or automatic customer notification." Not submitted |
| Retrieve PNR | #/retrieve-pnr | WT-NDC key* (WTEGP), WT-NDC booking reference*, Retrieve; steps Find the order, Check the preview, Import | "nothing is saved until you press Import". Not used |
| Advertisements | #/advertisements | List of 3 (2 external links, 1 flight ad) with dates, countries, position; New advertisement form not captured (button did not navigate in my script) | Ads country-scoped; Portal EG shows them |
| Reviews | #/reviews | Search; filters Published/Hidden, Verified/Not verified, Topic, Rating; buttons Rating panel, Create review invitation; 12 records; per-row actions | New reviews hidden until published |
| Roles | #/roles | 3 roles: Admin (all, system, 4 users), Default (none, system, 14 users), read only (26 listed, 2 users, Edit/Delete). Create role: 52 permissions across 26 areas as View/Manage pairs (manage includes view) | Catalogue in role matrix below |
| Staff | #/users | 6 staff (4 Admin, 2 read only), search, role filter, Locked only, Lock action, Create user | Admin accounts listed include the supplied one with role Admin |
| Markup | #/pricing-rules/markup | 4 rules, all Inactive (mark15, qwe, 222, New). New rule form: Name, Description, Applies from/to, WT-NDC key*, scope all/by passenger type, fare type Total/Base, type %/Fixed, Markup %*, criteria builder | "A new rule waits for approval unless an approver creates it" |
| Discount | #/pricing-rules/discount | 2 rules: dis2 Active (1 Dec 2026 - 17 Nov 2037), sfvs Inactive. Same form as markup | Likely source of the flat 3,000 (not confirmed, BC-021) |
| Pay later | #/pay-later | 1 rule: All APIs, Active, down payment 1477, charge 650, every trip. New rule: property, API, journey type, active, down payment %/amount, charge %/amount, airline/country/airport include-exclude lists. Settings: hours before departure, validity days (1-365), reminder days, admin mail | BC-025 |
| Direct payment | #/direct-payment | Generate link: Customer name*, Email*, Phone, Amount (AED)*, Currency (AED), expires hours (72), language, booking reference, details; buttons Generate Link, Send Link To Customer. Links table (82) with amount, service charge, total, status, Cancel | Text: "emails a payment link... logged with your name and reason". The link created from booking WT-26122134344 appears here (Amount 4,917 + 1,300 = 6,217) |
Not captured: New advertisement form; validation behavior of any form (no submit attempted).

## Role and permission matrix (from Admin Roles page; NOT verified by logging in as other roles)
Permission catalogue (view/manage pairs unless noted): staff, b2cUsers, staff-logs, roles, price-alerts, bookings, pos-keys, airports, airlines, directPayments, currency-rates, payment-gateways, advertisements, featuredFlightDeals, reviews, aboutUsPages, contactUsPages, privacyPolicies, termsSections, faqs, rules, coupons, payLater, resources; view only: currencies, dashboard, reports, countries.

| Role | Users | Permissions (as configured, observed) | Verified by access test |
|---|---|---|---|
| Admin (system) | 4 | All permissions, read-only role definition | Supplied account is Admin (staff list); its actual access to every page observed as Allowed - Verified for pages opened |
| Default (system) | 14 | None (customer accounts) | Not tested |
| read only (custom) | 2 | staff-logs.view, roles.view, currencies.view, dashboard.view, price-alerts.view, bookings.view, pos-keys.view, countries.view, airports.view, airlines.view, directPayments.view, currency-rates.view, payment-gateways.view, advertisements.view, featuredFlightDeals.view, aboutUsPages.view, contactUsPages.view, privacyPolicies.view, termsSections.view, faqs.view, rules.view, coupons.view, payLater.view, resources.view, resources.manage | Not tested (no second account; AR needed to verify denial) |
Not in "read only": staff, b2cUsers, reviews, reports views and all other .manage. Absence of a permission is configuration, not proof of denial; denial and route-level enforcement are Not Tested. Access request needed: a read-only staff account to verify Denied behavior (AR-005 proposed). Questions: BC-042.
