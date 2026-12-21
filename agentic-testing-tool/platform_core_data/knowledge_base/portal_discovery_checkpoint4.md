# Portal Discovery - Checkpoint 4 (observed behavior only)

Navigation: account menu (signed in) has My Profile, My bookings, Settings (to /admin/index.html), Keys, Sign out.

| Page | URL | Observed | Evidence (modules/Portal/...) |
|---|---|---|---|
| About | /en/EGP/about-us | Marketing text, branch list with mailto and "View on map" links (all to the same Tahrir Square query); no inputs | Static-Content/evidence/Portal_StaticContent_about_Default.png |
| Contact | /en/EGP/contact-us | Phone 19359 (tel link) and test-like text/e-mails; no form | ..._contact_Default.png |
| Terms | /en/EGP/terms-and-conditions | Short placeholder page | ..._terms_Default.png |
| Privacy | /en/EGP/privacy-policy | ~21k characters, 1. Privacy Policy Overview onward | ..._privacy_Default.png |
| Sign in dialog | header Sign in | Email, Password, Keep me signed in, Forgot password, Google, Facebook, Create account; empty submit shows "Enter your email address." and "Enter your password." | Profile/evidence/Portal_Auth_SignIn_Validation.png |
| Profile | /en/EGP/account/profile | Left menu: Overview, Your details (passport missing), Trips (Upcoming 15, Past 5, Cancelled 5), Price alerts (empty state "No price alerts yet"), Favourites (empty "Nothing saved yet"), Travellers (saved travellers, passports masked, Add/Edit), Settings (email, mobile, change password, preferred currency EGP, preferred country "—", notification matrix Email/SMS/WhatsApp, language, connect/disconnect, Delete account). Delete account, Change password, Save not used | Profile/evidence/Portal_Profile_*.png |
| Search form | /en/EGP | Trip types Round trip, One way, Multi-city, Direct only toggle. Empty submit: "Choose where you are flying from.", "Choose where you are flying to.", date prompts. Multi-city: Flight 1 and Flight 2 rows, Flight 2 origin pre-fills Flight 1 destination, "Add a flight"; full multi-city search NOT completed (date picker not driven) | Flight-Search/evidence/ |
| Round trip results | booking/search?...tripType=2&returnDate=... (CAI-DXB 23-27 Dec) | 1,361 flights, cheapest EGP 12,968.80 Kuwait Airways; airline strip with 12 airlines; filters Stops, Price range, Time (dep/return), Layover time, Layover airport; 15 Select buttons; API: flights/search/stream | Flight-Results/evidence/Portal_FlightResults_RoundTrip_Default.png |
| Sorting | Sort group Recommended / Cheapest / Fastest | Order changes; first card Recommended 13,298; Cheapest 12,968.80; Fastest 22,183.50; cards show a struck price 3,000 higher than the price (matches rule discount) | ..._Sort_Fastest.png |
| Filter Direct | URL gains depStops=DIRECT | list narrows (first card 19,876.80 Emirates); Stops facet counts: Any 1,361, Direct 308 | ..._Filter_Direct.png |
| Empty / invalid | URL searches | CAI-JED J9: 1 flight, Direct (0); CAI-CAI and past date: "No flights for this search... Edit search" | ..._EmptyState.png, ..._PastDate.png |
Not done: responsive/mobile views, multi-city completion, price-range and time filter interaction, filter combinations, Price alert creation, Favourite creation, any booking init or payment.
Portal-Admin dependencies: contact, about, terms, privacy and FAQ content are Admin Content Management pages; deals/FAQ verified earlier; reviews shown on home match Admin Reviews (22 verified reviews on Portal vs 12 records in Admin list: unexplained, observed only).
