# MOD-PORTAL-001 — Home (Portal, unauthenticated, DEV)

Status: Partially explored (search form interaction deferred to Flight-Search module). Awaiting Business Owner module approval.

## Page
- URL: `/` redirects to `/en/EGP` (pattern `/{lang}/{currency}`). Title "Book Flights". Initial "Loading" splash with logo, ~4s.
- Role: public (explored logged out). Evidence: `evidence/Portal_Home_LocationSelector_Currency.png`.

## Observed components (Observed Behavior, not confirmed requirements)
| ID | Component | Observation |
|---|---|---|
| HOME-C01 | Header nav | Flights (`/en/EGP`), Manage booking (`/booking/my-booking`), My trips (`/account/trips`), Deals (`#`), Branches (`#`) |
| HOME-C02 | Location selector | 3 tabs: Country (Egypt + ~250 countries), Language (English, عربي), Currency (only Egyptian Pound listed, has search box) |
| HOME-C03 | Sign in button | Header |
| HOME-C04 | Search form "Search flights" | Trip type: Round trip / One way / Multi-city (One way shown pressed by default); Direct flights only checkbox; Leaving from; Going to; swap; Departure; Return; Travellers & cabin (default "1 traveller · Economy"); Search; Popular chips (Cairo-Jeddah, Cairo-Riyadh, Cairo-Dubai) |
| HOME-C05 | Windy chat widget | "Ask Windy" button and greeting bubble |
| HOME-C06 | Deals section | Filter chips All / "aa"; cards CAI-DXB 23–27 Dec (round trip), DXB-KWI 22 Dec, CAI-JED 23 Dec (airline XY); prices showed "Loading prices" |
| HOME-C07 | Airlines list | 12 airlines linking to `/airline/{code}`: J9, G9, MS, SM, XY, GF, QR, SV, TK, LO, RJ, 6E |
| HOME-C08 | Early-booking cashback banner | "Up to 3% back… book at least 21 days before"; "Sign in to earn"; text "Sample terms, to be confirmed." |
| HOME-C09 | Reviews | 4.6/5 from 22 reviews, filters All/Booking/Support/Refunds & changes/Umrah/Other, "Show more reviews (5)", "Write a review" |
| HOME-C10 | Footer | Links: Flights, Deals(#), Price alerts(#), Manage booking, My trips, FlyWT Rewards(#), FAQ, Help centre(#), Contact us, About us, Branches(#), Terms, Privacy; hotline; payment logos VISA/Mastercard/Meeza |

## Technical observations
- Console errors on load: "Provider's accounts list is empty" and Google GSI FedCM NetworkError (Google sign-in likely integrated).
- Page URL shows prices in EGP; Default One way pressed while "Round trip" is first button.

## Potential defects / oddities (unconfirmed — need Business Owner)
- Several links point to `#` (Deals, Branches, Price alerts, FlyWT Rewards, Help centre).
- Deals filter chip labelled "aa" and test-like reviews ("testastaetaet") — likely test data.
- Banner text "Sample terms, to be confirmed."
- Hero paragraph ends with many dots ("every day..........").

## Open questions → see business_clarifications.md (BC-004 to BC-007)
