# Data and API Differences

## Environment and configuration

| ID | Finding | Detail | Evidence |
| --- | --- | --- | --- |
| ENV-001 | Mobile "Staging" build calls the DEV backend | GET/POST requests go to https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 while web STG uses https://ndc-b2c-yarp-stg.azurewebsites.net/portal/api/v1. Prices, deals, travellers, bookings and payment configuration differ, so many comparisons are not like-for-like. | EV-038 |
| ENV-002 | UAT build points to a developer LAN address | com.flywt.uat uses http://192.168.1.73:5001/api/v1 ("No route to host"). It cannot be used for testing on any network except that machine. | EV-039 |
| ENV-003 | Constant EGP 18,000 price offset between mobile (DEV) and web (STG) | Nesma 1,622.80 vs 19,622.80; Flynas 2,341 vs 20,341; F3 5,173.05 vs 23,173.05; round-trip Flynas 7,391 vs 25,391. Base fare on checkout: 145 (mobile) vs 15,145 (web), identical taxes (4,477.80). Likely a markup rule present only on STG. | EV-031,EV-003 |
| ENV-004 | Airline/NDC supplier errors on web STG as well | Hold returns 409 NDC_CONFLICT; Flynas extras returns "The airline rejected the request"; after a successful card authorisation the booking ends at /booking/booking-error?reason=3 ("Authorised, not charged"). No end-to-end booking completed on either platform. | EV-010,EV-037 |

## API differences observed

| Area | Web (STG) | Mobile (DEV) | Assessment |
| --- | --- | --- | --- |
| API base | ndc-b2c-yarp-stg ... /portal/api/v1 (headers pos-key, currency-code) | ndc-b2c-backend-dev-app ... /api/v1 | Different backend / gateway (ENV-001) |
| Booking creation | POST /bookings/initiated, PUT /bookings/initiated/{ref}, POST /flights/extras, POST /flights/fare-check (stepwise) | POST /bookings/init (pay now) and POST /bookings/hold (hold) after local checkout | Different call sequence; same response envelope {requestId, succeeded, statusCode, data} |
| Pay now | POST /bookings/init -> 201 checkoutUrl | POST /bookings/init -> 500 PAYMENT_INITIATION_FAILED | Environment-related (BUG-001) |
| Hold | POST /bookings/hold -> 409 NDC_CONFLICT | POST /bookings/hold -> 409 NDC_CONFLICT | Identical: supplier-side (BUG-002) |
| Deals | GET /flights/latest-deals: DXB-KWI 25,345.26; CAI-KWI 30,686.88; CMS cards CAI-JED 20,081 | Same endpoint: CAI-KWI 4,474.00; cards show DXB-KWI 7,345.26 and CAI-JED 2,081 | Data differs by backend (BUG-018) |
| Pricing | Fare 15,145 + taxes 4,477.80 = 19,622.80; no payment fees | Fare 145 + taxes 4,477.80; discount -3,000; service charge 1,800 / pay-later 650+1,300 | Pricing config differs (ENV-003, BUG-017) |
| Hold window | Pay by 23:59 today (pay-later quote available:false) | Pay later: pay EGP 3,572.80 by 27 Dec 16:59 | Configuration differs |
| Booking currency | EGP | Booking detail amounts in USD (e.g. USD 1,589.65) | Dev data; confirm intended currency display |
| Saved travellers | 2 travellers | 6 travellers (adult, child, infant) | Different data sets |
| Price alerts | 5 alerts | 0 alerts at start | Different data sets |
| Contact us | CMS cards with placeholder e-mails | Hard-coded support@flywt.com + social links | Content source differs (WF-113) |
