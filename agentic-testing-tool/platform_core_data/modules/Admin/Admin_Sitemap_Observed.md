# Admin Control Panel — Observed Navigation (`/admin/index.html#/...`)

Logged in with the supplied Admin account. Discovery status: **navigation inventoried only; pages not yet explored** except Home, Transaction Queue (list + 2 detail pages).

| Section (MOD-ADMIN) | Menu item | Route |
|---|---|---|
| Home | Home | `#/dashboard` |
| Online Booking Management | Transaction Queue (Flight) | `#/flight-bookings` (+ `?status=`, `?source=`; detail `#/flight-bookings/{id}?tab=`) |
| Booking Handler | Blank booking | `#/blank-booking` |
| | Retrieve PNR | `#/retrieve-pnr` |
| Offer Management | New advertisement | `#/advertisements` |
| Fare Management | Markup | `#/pricing-rules/markup` |
| | Additional service markup | (route not captured) |
| | Discount | `#/pricing-rules/discount` |
| | Coupon generation | `#/coupons` |
| | Currency Conversions | `#/currency-conversions` |
| Payment Management | Direct payment | `#/direct-payment` |
| | Payment gateways | `#/payment-gateways` |
| | Pay later | `#/pay-later` |
| Reports Management | Sales report / Top 10 airlines / Transaction report / Daily transaction | `#/reports/sales`, `/top-airlines`, `/transactions`, `/daily-transactions` |
| Admin Management | Role management / Staff / B2C registered users / Price Alerts / Staff Log | `#/roles`, `#/users`, `#/b2c-users`, `#/price-alerts`, `#/staff-logs` |
| System Management | Resource management / Airport management / Airlines / POS management | `#/translations`, `#/airports`, `#/airlines`, `#/pos-management` |
| Content Management | Featured flight deals / About us / Contact us / Privacy policy / Terms & conditions / FAQ / Reviews | `#/latest-deals`, `#/content/about-us`, `/contact-us`, `/privacy-policy`, `/terms`, `/faq`, `#/reviews` |

Global header: global search (Ctrl K: PNR, reference, last name, phone), "Website" link, Arabic toggle, "Keys" (translation keys) switch.

## Home dashboard (observed 2026-12-21)
Actions: Open the queue, "New booking for a customer". Booking Details lookup (text + "Select Flight" dropdown + Find booking). Status tiles (Transactions – Flight): All 171, On hold 4, Paylater payment done 12, Hold expired 12, Booked 33, Booking failed 29, Partially ticketed 0, Ticketed 33, Ticketing failed 0, Booking cancelled 3, Void 0, Waiting for refund 0, Manual bookings 3.

## Transaction Queue (observed)
297 bookings; filters Status / Source / Created / Search, Columns, Export; 10 per page. Booking statuses seen: Payment Initiated, Booked, Initiated. Detail tabs: Overview, Itinerary, Passengers, Payments, Extras, History; buttons "Create payment link", "Take action", "Edit" (customer). Not clicked (state-changing): Take action, Create payment link, Edit.
