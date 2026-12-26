# Mobile (Staging build -> DEV backend) API trace - from the in-app Network log

Base: https://ndc-b2c-backend-dev-app.azurewebsites.net/api/v1 (no /portal prefix). Captured on screen (see screenshots EV-036..EV-039).

| Time (device) | Request | Status | Notes |
| --- | --- | --- | --- |
| 16:50:01 | GET /api/v1/flights/latest-deals | 200 | CAI-KWI 4,474.00 (web API: 30,686.88); mobile cards show DXB-KWI 7,345.26 / CAI-JED 2,081 |
| 17:00:48 | POST /api/v1/bookings/init | 500 | {"title":"PAYMENT_INITIATION_FAILED","detail":"We could not start the payment. Please try again."} (612 ms) |
| 17:02:27 | POST /api/v1/bookings/hold | 409 | {"title":"NDC_CONFLICT","detail":"The airline could not complete the request. Please search again."} (370 ms) |
| 17:03 | POST /api/v1/bookings/hold (Nile Air NP 427) | failure | Same UI error; response body not separately captured |
| 16:53 (UAT build) | POST http://192.168.1.73:5001/api/v1/auth/refresh | error | No route to host |
| 16:53 (UAT build) | GET strapi-stg /api/latest-flight-deals | 200 | CMS shared with web |
