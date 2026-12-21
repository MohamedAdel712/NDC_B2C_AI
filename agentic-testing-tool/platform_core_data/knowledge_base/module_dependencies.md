# Portal-Admin Dependencies (observed)
| ID | Admin config | Portal effect | Status |
|---|---|---|---|
| D-C1 | Coupon (code, key, base, range, limit, criteria, validity, uses) | Pay-step coupon field: eligibility messages, discount line, total | Verified: criteria, range, cap, fixed, percent, invalid (no payment) |
| D-C2 | Coupon usage counter | Updated after a redeemed payment | Blocked by KO-001 (stays 0) |
| D-C3 | Discount rule (flat 3,000) | Discount line on every booking | Observed; cause not confirmed (BC-021) |
| D-C4 | Payment gateway fee 1,800 (website) | Card processing fee line | Observed (BC-031) |
| D-C5 | POS management key/country map | Currency/prices by country | Read-only observed; WTEGP default |
| D-C6 | Resource management (Tolgee texts) | Website text after Publish | Page not loading (KO-004); not tested |
| D-C7 | Portal checkout start | Admin "Initiated" record (0.00) | Verified (BC-037) |
See also modules/Admin/Admin_Discovery_ReadOnly_Sweep.md (D1-D11).

## Additions (checkpoint 3)
| ID | Admin config | Portal effect | Status |
|---|---|---|---|
| D-C8 | FAQ question with countries | Portal FAQ for that country shows only that country's questions | Verified with QAT question (Kuwait); Egypt unchanged |
| D-C9 | Featured deal (countries, route, days) | Portal home Deals section | Deal appeared, but also in countries not selected (BC-038) |
| D-C10 | Payment link on booking | Public payment page with amount + 1,300 | Verified view only; not paid |
| D-C11 | Internal note | History event only | Verified |
| D-C12 | Advertisements (country, dates) | Search-results ad slots; 3 ads seen for EG | Read-only; not created |

## Additions (checkpoint 4)
| ID | Admin config | Portal effect | Status |
|---|---|---|---|
| D-C13 | Content pages (About, Contact, Terms, Privacy) | Portal static pages | Portal side read; edit not tested |
| D-C14 | Reviews (publish/hide, verified) | Home reviews block | Counts differ: Portal 22 verified reviews vs Admin list 12 records (unexplained) |
| D-C15 | Roles/Staff | Admin menu/page access | Config read only; enforcement Not Tested |
| D-C16 | Discount/Markup/Pay later rules | Price lines and pay-later offer | Rule lists read; no change made |

## Reverse (Portal -> Admin) and forward summary (checkpoint 5)
| Portal action | Admin effect | Verified |
|---|---|---|
| Traveller step saved | "Initiated" booking, History 4 events | Yes |
| Pay clicked, gateway opened | Payment Initiated + itinerary + payment row | Yes |
| Approved payment | Booked, payment Paid, reports | Yes (T-01) |
| Hold | On Hold, airline OnHold | Yes |
| Coupon applied (no pay) | none (no usage change, no coupon line) | Yes |
| Coupon + Pay | Initiated 0.00 (KO-001) | Yes |
| Favourite route / price alert | Not visible in Admin (price alert page is settings only) | Yes (no list) |
| Sign-in | Staff list shows accounts by role | Partial |
| Admin -> Portal: coupons, FAQ (country), deal (country not honoured, BC-038), ads (read), payment link (public page), content pages (read), roles (not tested) | see rows above | Mixed |
Every Admin create appears in Staff Log (module, action, request, changed fields).
