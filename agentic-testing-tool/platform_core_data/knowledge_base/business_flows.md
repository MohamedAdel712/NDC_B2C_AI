# Business Flows (observed)
1. Search (route/date/pax/cabin/airline) -> results -> Select -> fare check -> traveller + contact -> extras (or none) -> pay step.
2. Pay step: optional coupon (coupons/apply), card fee shown, T&C, Pay now (gateway) or Hold now, pay later (EgyptAir). See booking_lifecycle.md and payment_lifecycle.md.
3. Admin: Fare Management > Coupon generation defines coupons per POS key; Portal applies them at the pay step; Admin booking, payment and reports are expected to show the result (not verifiable while KO-001 is open).
4. Admin POS management maps countries to a POS key (WTEGP default for EG, BA, ME, SN); Resource management (Tolgee text) loads slowly or not at all (KO-004).

## Checkpoint 5 flows (observed)
- Multi-city: form with 2+ flights (Add/Remove flight 1-3 seen, Flight 2 origin follows Flight 1 destination), URL tripType=3 with repeated origin/destination/departureDate, results via flights/search/stream (Cairo-Kuwait City example: 125 flights).
- Round trip: tripType=2 with returnDate. Sorting Recommended/Cheapest/Fastest; stops/price/time/layover filters; stops filter in URL (depStops).
- Favourites: heart saves a route (POST me/favourite-routes), listed in Profile > Favourites, removable. Price alerts: "Track prices" switch creates an alert (me/price-alerts; "We will email you when CAI -> DXB gets cheaper"), listed in Profile > Price alerts, deletable without confirmation; Admin Price Alerts page is global settings only.
- Create actions in Admin write to the Staff Log (693 entries).
- Test cleanup performed: favourite route and price alert created for the test were removed by me (own records, reversible).
