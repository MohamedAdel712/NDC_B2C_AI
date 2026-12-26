# Recommendations

1. **Align environments first.** Point the mobile Staging build at the same backend as web STG (or provide a DEV web build) and repeat TC-010..TC-013; ENV-001/ENV-003 make price, deal, traveller and booking comparisons unreliable today.
2. **Fix the UAT build configuration** (192.168.1.73) so it is usable by QA.
3. **Unblock booking creation** on STG/DEV: investigate NDC_CONFLICT on hold and the airline rejection at extras/confirmation; until then no end-to-end purchase or post-booking flow can be certified on either platform.
4. **Fix DEV payment initiation** (POST /bookings/init 500 PAYMENT_INITIATION_FAILED).
5. **Decide scope for missing mobile features** with the business owner: social login, favourites, notification preferences, delete account (store policy), connected accounts, FAQ, date strip, cancelled tab, bags filter, share trip, Ask Windy, airline pages, popular routes. Record decisions so rows can become NOT APPLICABLE with evidence.
6. **Correct small defects:** raw baggage text (BUG-013), literal <p> in Company info (BUG-015), misleading NDC_CONFLICT copy (BUG-003), generic booking-not-found copy (BUG-016), guest-mode session restore and welcome flow on every launch (BUG-014).
7. **Hide staff tooling in release builds:** the Network-log button overlaps the date-picker OK button and "Control Panel" exits the app.
8. **Enable headless mobile automation:** install an Android system image + AVD and Appium (UiAutomator2) so this suite can run unattended in CI.
9. **Confirm pricing rules:** payment fees/discounts appear only at the last mobile step while web promises no payment fees.
10. **Re-run the NEEDS INVESTIGATION items** (24) once bookings can be created, in particular extras/seats, coupon, ticket issue, past/cancelled lists, multi-city search, sort and remaining filters.
