# Non-Working Mobile Features

Features present on mobile that failed when executed. Status NOT WORKING ON MOBILE: 0. Failures caused by a verified API/integration problem are listed separately below because they are not mobile defects until re-tested on a healthy backend.

_None._

## Blocked by API / integration problems (2)

| ID | Feature | Mobile result | Web result | Evidence | Bugs |
| --- | --- | --- | --- | --- | --- |
| WF-100 | Pay now by card - gateway redirect | Pay now -> POST /bookings/init returned 500 PAYMENT_INITIATION_FAILED; UI "We couldn't create your booking" | 201 with checkoutUrl; redirected to checkout; card entered; AUTHORIZED | EV-035,EV-036,EV-009 | BUG-001 |
| WF-101 | Hold booking (pay later) | POST /bookings/hold -> 409 NDC_CONFLICT on Nesma and Nile Air; UI "The airline didn't accept some details" | 409 NDC_CONFLICT "The airline could not complete the request. Please search again." | EV-037 | BUG-002 |
