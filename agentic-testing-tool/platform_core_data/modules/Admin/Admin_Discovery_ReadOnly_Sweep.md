# Admin — Read-Only Discovery Sweep (2026-12-21)

Method: navigated every sidebar route with the supplied Admin account; read page text; screenshots in `evidence_sweep/`. **No Create/Update/Delete/Take action/Generate/Send was performed.** All content below is Observed Behavior. Personal data of other users is intentionally omitted. Questions are in `knowledge_base/business_clarifications.md` (BC IDs only referenced here).

Status legend: Explored-RO = page opened and read, interactions not exercised; Partial = list read, detail/forms not opened.

| Section | Page | Observed purpose and content | Status |
|---|---|---|---|
| Home | Dashboard | Status tiles (All 175, On hold 5, Paylater payment done 12, Hold expired 12, Booked 33, Booking failed 29, Ticketed 33, Cancelled 3, Manual 3); "Bookings last 14 days" chart; Booking Details lookup | Explored-RO |
| Online Booking Management | Transaction Queue | 297+ bookings, filters status/source/created, columns, export; detail tabs Overview/Itinerary/Passengers/Payments/Extras/History; "Take action", "Create payment link", "Edit" not used | Partial |
| Booking Handler | Blank booking | Form to record an offline sale (customer, passengers, flights, optional extras, PNR/amount). "No supplier call or automatic customer notification" | Explored-RO |
| Booking Handler | Retrieve PNR | Import an order made directly at WT-NDC by WT-NDC key + booking reference, preview then Import | Explored-RO |
| Offer Management | Advertisements | 3 ads for search results (type External link / Flight), position, dates, country targeting, Active, Edit | Explored-RO |
| Fare Management | Markup | 4 rules, all Inactive; "new rule waits for approval unless an approver creates it" | Explored-RO |
| Fare Management | Additional service markup | Route not captured in sweep | Not explored |
| Fare Management | Discount | 2 rules: `dis2` Active (WTEGP, 1 Dec 2026 – 17 Nov 2037, changed 16 Dec), `sfvs` Inactive | Explored-RO |
| Fare Management | Coupon generation | 3 coupons (e.g. fixed 500, 90 %, 12 %), usage 0/N, validity; "discount comes on top of any discount rule; one coupon per booking; holds take none". New coupon form opened, not saved (code 4–6 chars, POS key, reusability, messages EN/AR, validity, criteria, apply on total/base fare, % or fixed, price ranges, limit amount) | Explored-RO |
| Fare Management | Currency Conversions | POS key EGY (EGP): AED 1=5 EGP, KWD 1=138.8889, SAR 1=11.9048, USD 1=50; "visitors can book only in the key's currency and currencies with a conversion" | Explored-RO |
| Payment Management | Direct payment | Send a secure payment link for offline sale/held booking; default currency shown AED; 81 links with Paid/Expired states | Explored-RO |
| Payment Management | Payment gateways | Two "Payment Card" gateways: one On for both channels (website charge EGP 1,800, payment links EGP 1,300), one website-only with no charge. "Immediate payment only · No refund support · Service reports no authorize and capture" | Explored-RO |
| Payment Management | Pay later | 1 rule: All APIs, Active, every trip, down payment 1477, pay-later charge 650 | Explored-RO |
| Reports | Sales report | Filters (dates, channel, more); 67 records for 1–21 Dec; Transaction total 1,029,173.671 EGP, Ticketed amount 203,133.226 EGP, Net profit -435,355.849 EGP; T-01 shown as "Payment done" 8,124 | Explored-RO |
| Reports | Top 10 airlines | Ranking by bookings (Jazeera 29, EgyptAir 12, ...) | Explored-RO |
| Reports | Transaction report | Sales/refunds with payment mode, PNR; T-01 8,124 EGP, DXB-KWI, Payment Card | Explored-RO |
| Reports | Daily transaction | Gateway transactions: T-01 amount 8,124 + commission 1,800 = 9,924 | Explored-RO |
| Admin Management | Role management | Roles: Admin (system, all permissions, 4 users), Default (system, none, 14), "read only" (26 permissions, 2 users, editable) | Explored-RO |
| Admin Management | Staff | 6 back-office users with roles, status, Lock action | Explored-RO |
| Admin Management | B2C registered users | 14 customers, Lock action | Explored-RO |
| Admin Management | Price Alerts | Settings: alerts on/off, default/min/max drop %, check interval, e-mail wait, search price retention | Explored-RO |
| Admin Management | Staff Log | 682 entries (who, module, action, request, changes) incl. API requests such as currency-rate updates and review publish | Explored-RO |
| System Management | Resource management | Tolgee-managed website/mobile text, publish; page stayed "Loading…" in the sweep | Partial |
| System Management | Airport management | 3,171 airports, active/inactive, edit/delete, rank | Explored-RO |
| System Management | Airlines | 120 airlines, active, edit/delete, sync stats | Explored-RO |
| System Management | POS management | 5 POS keys (country→key→currency), per-key WT-NDC API key (encrypted), sign-in code needed for key changes | Partial |
| Content Management | Featured flight deals | 3 deals feeding Home "Deals worth packing for" (e.g. DXB→KWI any airline, CAI→JED XY, CAI→DXB round trip), per-country, Active | Explored-RO |
| Content Management | About us / Contact us / Privacy / Terms / FAQ | Per-country page records, EN/AR, active/inactive; FAQ has test-like entries | Explored-RO |
| Content Management | Reviews | 12 reviews, publish/hide, verified-booking flag, rating panel, "Create review invitation" | Explored-RO |

## Portal-Admin dependency map (what is observed, and what would have to change to verify it)
No change has been made. "Change needed" is a proposal only and requires Business Owner approval first.

| # | Admin configuration | Portal effect observed or suspected | Verified how today | Change needed to verify | Risk |
|---|---|---|---|---|---|
| D1 | Payment gateways: card service charge EGP 1,800 (website) | Pay page "Processing fee 1,800" and gateway "Service charge" for Jazeera; Admin booking PG service charge 1,800; Daily transaction commission 1,800 | Observed on T-01 (match) | Editing charges (shared global setting) | High - shared |
| D2 | Discount rule `dis2` (Active) | EGP 3,000 discount on every booking; Admin margin -3,000 | Observed (cause inferred, not confirmed: BC-021) | Deactivate rule (shared) or create an isolated rule | High - shared |
| D3 | Currency Conversions (AED, KWD, SAR, USD) | Portal currency list showed only EGP (BC-005) | Observed contradiction | Change conversions (shared) | High - shared |
| D4 | Pay later rule (down payment 1477, charge 650) | Hold showed "Nothing is charged now" and no fee | Observed difference (BC-025) | Edit rule (shared) | High - shared |
| D5 | Featured flight deals | Home Deals section cards | Observed 3 matching cards | Create one test deal | Low-Medium - public Home |
| D6 | Advertisements | Ads on search results | Observed 3 ads | Create one test ad | Low-Medium |
| D7 | Reviews (publish/hide) | Home reviews block | Observed | Create/publish own test review | Low-Medium |
| D8 | FAQ / Terms / About / Contact | Portal /faq, /terms-and-conditions etc. | Not yet compared in Portal | Create an inactive item, then activate | Low |
| D9 | Coupons | Promo code field on pay page | Not tested | Create own coupon, use it on a test booking | Low (own code) |
| D10 | Booking "Create payment link" / Take action on own test bookings (e.g. T-06 hold) | Customer payment link / status changes | Not tested | Click on own booking | Medium - state change (ticket/cancel need approval) |
| D11 | POS keys, airports, airlines, price alert settings, roles | Search availability, currency, alerts, permissions | Not tested | Shared settings | High - shared |

Recommended first isolated test (needs approval): **D9** — one coupon, see approval request in the report.
