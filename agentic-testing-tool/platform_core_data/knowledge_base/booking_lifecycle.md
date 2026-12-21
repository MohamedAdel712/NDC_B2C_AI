# Booking Lifecycle (observed, not confirmed requirements)
Source: discovery 2026-12-21. Open questions: BC-010, BC-011, BC-017, BC-018, BC-037. Details per booking in test_booking_log.md.

| Stage | Portal | Admin booking status |
|---|---|---|
| Traveller step passed | no visible booking | "Initiated", total 0.00, no itinerary (created by bookings/initiated) |
| Pay clicked, gateway opened (bookings/init 201) | gateway page | "Payment Initiated" / Not paid, with itinerary and total |
| Payment approved | confirmation "Ticketed", My trips lists it | "Booked", payment Paid |
| Payment failed or abandoned | error page / Try Again | stays "Payment Initiated" / Not paid; not in My trips; no History entry for failed attempts |
| Hold now, pay later (EgyptAir) | "On hold, pay by <deadline>" | "On Hold" / Not paid, airline OnHold |
| Old hold past deadline | not re-observed | "Hold Expired" (older records); T-06 expiry due 22 Dec 00:00, not yet observed |
| Pay with coupon | no navigation (KO-001) | "Initiated", 0.00 |

## Orphaned Initiated records (read-only inspection, checkpoint 3)
Inspected admin id 352 (WT-26122189105) and the queue.
- Created by Portal calls bookings/initiated as soon as traveller/contact data is saved. History shows 4 events: Contact details saved, Passenger details saved, Extras step completed, Price checked (all by Customer). No "Payment initiated" event, no payment rows ("Payments 0"), no supplier references, no itinerary row, fare breakdown empty.
- Detail header shows "Price shown to the customer; re-checked when they pay" = 4,917.00 while the queue shows 0.00 (KO-010).
- Admin actions available: Create payment link (the tab says links are for unpaid held, blank or imported bookings) and Take action > Add internal note. No cancel/delete action seen.
- Counters: dashboard tiles total 176, queue 309 (difference 133); "Created per day" for 21 Dec shows 7 (KO-011, BC-041). Initiated records appear in the queue and not obviously in tiles/reports (Sales/Transaction reports were not re-read after the orphans; earlier reports listed only paid bookings).
- Cleanup: no automatic cleanup or status transition observed within hours; older Initiated records were not looked for beyond today. Not tested: whether a time-based job later changes them. Records were not modified or deleted.
- Open question: BC-037, BC-041.

## Checkpoint 5
- Status vocabulary in the Admin queue filter (19): Initiated, Itinerary Saved, Payment Initiated, On Hold, Hold Expired, Waiting for Payment, Paid, Booked, Partially Ticketed, Ticketed, Paylater Paid, Booking Failed, Ticketing Failed, Amended, Cancel Request, Cancelled, Waiting for Refund, Refunded. Counts: Initiated 133, Payment Initiated 49 (2026-12-21). Observed vocabulary only; transitions beyond those seen are NOT confirmed.
- Portal profile: Upcoming 15 = 12 confirmed + 3 on hold; Past 5; Cancelled 5.
- EgyptAir hold WT-26122138731: Portal profile countdown to 22 Dec 00:00; expiry NOT yet observed.
