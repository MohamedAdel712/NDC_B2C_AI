# Web (STG) API trace - captured with Playwright response listeners

Tokens, offer ids and credentials are intentionally omitted.

| Step | Request | Status | Notes |
| --- | --- | --- | --- |
| Login | POST /portal/api/v1/auth/login | 200 | Session created |
| Token refresh | POST /auth/refresh | 200 |  |
| Search | POST /flights/search {tripType, cabinClass, passengers[], legs[]} | 200 | 600 flights CAI-JED |
| Select | POST /flights/confirm {offerId, oldPrice} | 200 | offerStatus 1, refundability NotRefundable |
| Checkout | POST /bookings/initiated -> 201 (WT-2612...), POST /flights/extras 200, PUT /bookings/initiated/{ref} 200, POST /flights/fare-check | 201/200 |  |
| Promo | POST /coupons/apply {code: INVALID123} | 404 | "Invalid coupon code." |
| Pay later quote | POST /bookings/pay-later/quote | 200 | data.available=false |
| Hold | POST /bookings/hold | 409 | NDC_CONFLICT "The airline could not complete the request. Please search again." |
| Pay now | POST /bookings/init | 201 | paymentOrderReference + checkoutUrl (ndc-wt-payment-stg-frontend) |
| Gateway | Mastercard Gateway hosted fields, test merchant TESTWONDERTEST | AUTHORIZED | Redirect /booking/processing/{orderRef}?orderStatus=AUTHORIZED |
| Process | PUT /bookings/process | 409 | BOOKING_PROCESSING, then /booking/booking-error?reason=3 "Authorised, not charged" |
| Account | GET /me/profile, /me/trips?scope=1\|2\|3, /me/travellers, /me/favourite-flights, /me/price-alerts | 200 |  |
