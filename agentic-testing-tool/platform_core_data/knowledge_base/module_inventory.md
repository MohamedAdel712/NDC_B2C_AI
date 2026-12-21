# Module Inventory and Coverage (status as of 2026-12-21, observed)
Scoring: Explored = every discovered page opened and its actions inspected (unsubmitted forms count); Partial = some pages, actions or states not exercised; scores 1 / 0.5 / 0. Coverage here means discovery inspection, NOT verified behavior or requirement approval.
| ID | Area | Module | Status | Gaps |
|---|---|---|---|---|
| MOD-PORTAL-001 | Portal | Home, deals, location selector | Explored (1) | cashback banner terms |
| MOD-PORTAL-002 | Portal | Flight search and results (one-way, round trip, multi-city, sort, filters, favourites, alerts) | Partial (0.5) | airline/price/time filter interaction, child/infant searches, other cabins, results-card details |
| MOD-PORTAL-003 | Portal | Passenger details and extras | Partial (0.5) | child/infant, validation messages not catalogued |
| MOD-PORTAL-004 | Portal | Checkout and payment (card, hold, coupon, failures) | Partial (0.5) | coupon payment (KO-001), Pay later with deposit, Meeza/other methods |
| MOD-PORTAL-005 | Portal | Confirmation, My trips, Manage booking | Partial (0.5) | modify/cancel flows, hold expiry |
| MOD-PORTAL-006 | Portal | Static content (FAQ, About, Contact, Terms, Privacy) | Explored (1) | - |
| MOD-PORTAL-007 | Portal | Profile (details, travellers, settings, alerts, favourites), sign-in | Partial (0.5) | add/edit traveller, settings save, change password, delete account, sign-up/forgot password not used |
Portal coverage = (1+0.5+0.5+0.5+0.5+1+0.5)/7 = 4.5/7 = 64%.
| MOD-ADMIN-001 | Admin | Home dashboard | Explored (1) | - |
| MOD-ADMIN-002 | Admin | Online Booking Management (queue, detail tabs, actions) | Partial (0.5) | Export, status-change actions (none seen), manual booking records |
| MOD-ADMIN-003 | Admin | Booking Handler (Blank booking, Retrieve PNR) | Explored read-only (1) | forms never submitted by design |
| MOD-ADMIN-004 | Admin | Offer Management (Advertisements) | Explored read-only (1) | no ad created |
| MOD-ADMIN-005 | Admin | Fare Management (Markup, Discount, Coupons, Currency conversions) | Explored (1) | Additional service markup is "Soon" (not built); rule create not exercised |
| MOD-ADMIN-006 | Admin | Payment Management (Direct payment, Gateways, Pay later) | Explored read-only (1) | no link generated from Direct payment page |
| MOD-ADMIN-007 | Admin | Reports (Sales, Top 10, Transaction, Daily) | Explored (1) | not re-read after later test activity |
| MOD-ADMIN-008 | Admin | Admin Management (Roles, Staff, B2C users, Price alerts settings, Staff log) | Partial (0.5) | role denial not verified (AR-005), B2C users and settings pages not changed |
| MOD-ADMIN-009 | Admin | System Management (Resources, Airports, Airlines, POS) | Explored read-only (1) | key edit/publish not done |
| MOD-ADMIN-010 | Admin | Content Management (Deals, About, Contact, Privacy, Terms, FAQ, Reviews) | Explored (1) | Create review invitation, content page edits not exercised |
Admin coverage = (1+0.5+1+1+1+1+1+0.5+1+1)/10 = 9/10 = 90% (discovery inspection only; 0% of role-denial verification).
