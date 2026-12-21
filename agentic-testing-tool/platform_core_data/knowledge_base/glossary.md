# Glossary

> Domain terms specific to this application, so generated test cases and reports use the team's own
> vocabulary rather than paraphrasing it.

| Term | Definition |
|---|---|
| | |

## FlyWT B2C terms observed during discovery (added 2026-12-21; DRAFT)
Definitions marked "(observed)" describe how the product uses the word, not a Business Owner definition. Terms with open questions are not defined.

| Term | Definition |
|---|---|
| Portal | Customer-facing part of the website (observed). |
| Admin / Control Panel | Back-office part of the same website, reached from the account menu "Settings" (observed). |
| POS key | Point-of-sale key in Admin POS management (e.g. WTEGP); selects country/currency configuration; coupons are bound to one (observed). |
| Base fare / Taxes / Total fare | Fare components in the fare breakdown; exact definitions beyond BR-001 order are not confirmed (BC-021, BC-036). |
| Markup | Amount added to the supplier base fare by an Admin markup rule; all 4 rules currently Inactive (observed). |
| Discount (rule) | Admin discount rule; dis2 is Active and the Portal shows a flat 3,000 reduction (cause unconfirmed, BC-021). |
| Coupon | Code created in Fare Management > Coupon generation, applied on the Portal pay step (observed). |
| Card fee / Service charge | EGP 1,800 added on website card payments; EGP 1,300 on payment links (observed; BC-031, BC-039, BC-040). |
| Hold / Pay later | "Hold now, pay later" creates an On Hold booking with a pay-by time (observed; BC-016, BC-018). |
| Initiated | Admin booking status for a record created at the traveller step, before any payment (observed; BC-037). |
| Payment Initiated | Admin status after Pay is clicked and before a result (observed). |
| Booked / Ticketed | Admin statuses; Portal shows Ticketed where Admin shows Booked - meaning undecided (BC-010). |
| Transaction Queue | Admin list of all flight bookings (observed). |
| Payment link / Direct payment | Admin-generated link to pay an amount; two creation paths (booking level and Direct payment page) (observed). |
| KO / BC / AR / BR / REQ | Discovery IDs: known observation / business clarification / access request / business rule / requirement. |
