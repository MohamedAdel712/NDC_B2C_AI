# Test Records Created / Updated in Admin (own records only; none deleted, none disabled)

| ID | Type | Value | Effect observed |
|---|---|---|---|
| QAT521 | Coupon | WTEGP, 1 use, 21-31 Dec 2026, 5% Total fare, range 0-10,000,000 | Applies on Portal; payment blocked KO-001; used 0/1 |
| QAT522 | Coupon | WTEGP, 5 uses, 5% Total fare, 0-100,000 | same; 0/5 |
| QAT523 | Coupon | WTEGP, 3 uses, Fixed 200 on Base fare, 1-10,000,000 | same; 0/3 |
| QAT525 | Coupon | WTEGP, 2 uses, criteria Airline Code is any of MS, 5% | Rejected for J9, accepted for MS; 0/2 |
| QAT526 | Coupon | WTEGP, 2 uses, 5%, range 10,000-20,000 | Rejected at 4,917 and 25,783.35; 0/2 |
| QAT527 | Coupon | WTEGP, 5 uses, 10% Total fare, limit 100, range 0-10,000,000 | Capped at 100; 0/5 |
| (QAT524) | Coupon | NOT created: Admin refuses past dates | KO-005 |
| Payment link | On booking WT-26122134344 (admin id 348) | Amount 4,917.00, email = test account, 24 h, remark "QAT discovery payment link - test only, do not pay" | Status "Sent · unpaid"; public page shows total 6,217 incl. 1,300 service charge; link was opened (view only), NOT paid; token not recorded here |
| Internal note | On booking id 348 | "QAT internal note: discovery test record" | History event 7 "Internal note" by Staff member; status unchanged |
| FAQ | New question, country Kuwait (KW) only, position 1, Active | "QAT test question: is this a test?" / answer in EN and AR | Shows on Portal FAQ when country = Kuwait; not shown for Egypt |
| Deal | New deal CAI to KWI, one way, economy, 1 adult, departure +3 days, countries KW, Active, generated 960x640 test image | | Appears on Portal home "Deals worth packing for" (Cairo-Kuwait City 24 Dec) in BOTH Egypt and Kuwait views (BC-038) |
Portal country selector was switched to Kuwait for checks and switched back to Egypt.
Not created: advertisement, review, Resource management key (publish is global), markup/discount/pay-later rules (pricing/global).
