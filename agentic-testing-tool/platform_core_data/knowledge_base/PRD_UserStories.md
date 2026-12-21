# FlyWT User Stories — Draft Intake

No user stories are approved yet. Add stories after discovery and product-owner confirmation. Each story should include actor, goal, business value, acceptance criteria, dependencies, and relevant module slug.

## Draft stories from observed behavior (unconfirmed; status Pending Business Owner confirmation)
- US-C01 As a customer I can enter a coupon on the pay step and see the discount and total update (observed). Rules for eligibility: BC-031, BC-036.
- US-C02 As a customer I see a message when a coupon is invalid, out of range or not for my airline (observed).
- US-C03 As a customer I can pay with a coupon applied (NOT working - KO-001).
- US-A01 As an admin I can create a coupon for a POS key with validity, criteria, base, type and price ranges (observed).
- US-A02 As an admin I can see how many times a coupon was used (observed, always 0).

## Additional draft stories (observed, unconfirmed)
- US-S01 As a customer I can search multi-city with 2-3 flights and see combined results.
- US-S02 As a customer I can sort and filter results; filters in the URL survive date change (sort does not - BC-044).
- US-P01 As a customer I can save a route as favourite and create/delete a price alert from the results page.
- US-P02 As a customer I see my trips split into Upcoming, Past and Cancelled with next steps.
- US-A03 As an admin I can create a payment link on an unpaid booking and add internal notes.
- US-A04 As an admin I can manage roles with View/Manage permissions per area (52 permissions).
- US-A05 As an admin I can review a Staff Log of all admin write requests.
Evidence: modules/Portal/*/evidence, modules/Admin/evidence_sweep. Status: all Pending Business Owner confirmation.
