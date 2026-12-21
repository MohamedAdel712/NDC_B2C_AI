# Payment Lifecycle (observed, not confirmed requirements)
Full comparison: modules/Shared/Payment_Lifecycle_Portal_Admin.md. Open questions: BC-009, BC-011, BC-012, BC-013, BC-020, BC-024, BC-025, BC-035.

Gateway outcomes by test-card expiry (sandbox: STG hosts, merchant TESTWONDERTEST): 01/39 approved; 05/39 declined; 04/27 expired card; 08/28 timed out; 01/37 acquirer error; 02/37 unspecified; 05/37 unknown/pending dead-end. A retry limit applies within one checkout session (4th attempt terminal).
Coupon payments: not possible, see KO-001_coupon_bookings_init_500.md.
Pricing at payment: pricing_discovery.md (BR-001 confirmed order; fee treatment BC-031).

## Admin payment links (checkpoint 3)
- Booking detail > Create payment link / Payments tab form: Amount (default booking total), Email (default guest e-mail), Expires in hours (24), Remarks. POST v1/admin/direct-payments returned 200.
- Result row: Payment link, amount, URL, e-mail, status "Sent · unpaid", actions Copy and Resend. Public page (not paid): "Payment request", amount to pay 6,217.00 = 4,917.00 + 1,300.00 service charge, remark text, expiry countdown, "Pay EGP 6,217.00" leading to the card partner's page. Sandbox gateway for links not separately confirmed; the link was NOT paid.
- Booking status stayed Payment Initiated; link creation not in History (KO-009); BC-040.
- Take action menu offers only "Add internal note" ("Saved to the history; nothing else changes"). More actions: Print; Send ticket and Download ticket labelled Soon. Edit changes the guest mobile only.

## Checkpoint 5
- Payment link creation is recorded in Staff Log (not booking History). Direct payment screen lists all links (82) with amount, service charge and total. Link was not paid.
- Gateway sandbox indicators (STG hosts, TESTWONDERTEST) unchanged; coupon payment blocked by KO-001.
