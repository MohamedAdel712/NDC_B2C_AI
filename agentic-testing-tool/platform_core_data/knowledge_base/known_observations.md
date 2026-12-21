# Known Observations (potential defects, not business rules)

| ID | Area | Observation | Evidence | Status |
|---|---|---|---|---|
| KO-001 | Coupon + payment | With any coupon applied (percentage on Total fare, fixed on Base fare; EN and AR; J9 and EgyptAir card), clicking Pay makes POST portal/api/v1/bookings/init return HTTP 500 (body succeeded=false, no message). The same offer without a coupon returns 201 and opens the gateway. UI shows no error. Request contains couponCode and shownTotalAmount. Left as Initiated 0.00 records in Admin (test_booking_log.md A-02 to A-05). | 5 attempts, 3 coupons | Open. Cause not isolated; BC not needed unless intended behavior is unclear |
| KO-002 | Portal search | One J9 search returned "Something went wrong on our side" (Try again fixed it) | 2026-12-21 | Intermittent |
| KO-003 | Coupons (BC-032) | Arabic UI shows English coupon success text | pricing_discovery.md | Open |

## Additions 2026-12-21 (checkpoint 2)
| ID | Area | Observation | Status |
|---|---|---|---|
| KO-001 | Coupon + payment | Developer report: KO-001_coupon_bookings_init_500.md. Treated as confirmed reproducible (5/5 attempts, 3 coupons). No coupon payments until resolved and verified. | Open - escalated |
| KO-004 | Admin Resource management | Page stays "Loading…" after 8 s (text is managed in Tolgee; Add key and Publish buttons visible) | Open |
| KO-005 | Admin coupon form | Admin refuses a past Valid from/to ("Can't be before today."), so an expired coupon cannot be created today; expiry behavior untestable until a coupon ends | Observation |
| KO-006 | Portal coupon messages | Ineligible/out-of-range rejections show a message (see pricing_discovery.md) but the pay-page Apply button leaves the field editable; success message shows configured English text in AR UI (KO-003) | Observation |
| KO-007 | Admin POS list | POS key EGY (display name "egys") is Inactive with no countries; WTEGP is Default for BA, EG, ME, SN; key activity log shows admin@gmail.com edits on 16 Dec 2026 | Observation (BC not needed unless intent unclear) |

## Additions 2026-12-21 (checkpoint 3)
| ID | Area | Observation | Status |
|---|---|---|---|
| KO-008 | Portal pay page | Text "No fees are added at payment" shown while an EGP 1,800 processing fee is in the total (BC-039) | Open |
| KO-009 | Admin payment link | Link creation (POST v1/admin/direct-payments, 200) is not logged in booking History (still 6 events); amount default = booking total | Open |
| KO-010 | Admin queue | Queue shows total 0.00 for Initiated bookings whose detail page shows total 4,917.00 | Open |
| KO-011 | Admin dashboard | Tiles total 176 vs queue 309; "Created per day" shows 7 for 21 Dec although ~16 records were created that day (observed; likely excludes Initiated states) | Open (BC-041) |
| KO-012 | Portal deals | Country targeting of deals not reflected on Portal (BC-038) | Open |
| KO-013 | Admin passenger tab | Passport numbers masked by API (f6••5s). Informational. | Info |

## Additions 2026-12-21 (checkpoint 4)
| ID | Area | Observation | Status |
|---|---|---|---|
| KO-014 | Portal content | Contact page shows test-like text and addresses ("contact us please", "you can call us here man", omar@gmail.com, adawy@gmail.com, "line 2"); Terms page has placeholder text ("heading-example", "descriptions") with a 204-character body; About page: every branch "View on map" link goes to the same Tahrir Square query (BC-028) | Open |
| KO-015 | Portal session | Session was found signed out after earlier country switching and page loads; cause not isolated (single occurrence) | Observed once |
| KO-016 | Portal profile | Overview says "12 trips coming up and 3 booking waiting for payment" while Trips tab shows Upcoming 15 / Past 5 / Cancelled 5; profile labels T-01 "Booked" while confirmation says "Ticketed" (BC-010); grammar "3 booking" | Open |
| KO-017 | Admin roles | Role list shows 26 permissions for "read only", editor 25 of 52 (BC-042) | Open |
| KO-018 | Portal search | URL searches with same origin/destination or a past date show "No flights" (no validation message) (BC-043) | Observation |
| KO-019 | Admin direct payment | Direct payment list (82 links) includes the booking-level payment link; link has service charge 1,300; "Amount (AED)" default currency AED (BC-027) | Observation |

## Status review 2026-12-21 (checkpoint 5) - evidence-based
Descriptions of KO-014 to KO-019 are exactly as logged above (KO-018: URL searches with same origin/destination or a past date show "No flights"; KO-019: Direct payment list includes the booking-level link, service charge 1,300, default currency AED). No defect text was invented.
| ID | Review result | Evidence | New status |
|---|---|---|---|
| KO-008 | Fee text vs 1,800 fee unchanged | Portal_Coupon_Applied_EgyptAir_Card.png shows "No fees are added at payment" with Pay-now-by-card option | Open (BC-039) |
| KO-009 | Link creation is not in booking History, BUT it is audited in Staff Log (module Booking, POST /api/v1/admin/direct-payments -> 200, 22 fields changed; note action POST bookings/348/actions) and in the Direct payment list | Admin Staff Log read 2026-12-21 | Reclassified: audit exists elsewhere; History omission is an observation (BC-040) |
| KO-010 | Reproduced: Initiated booking list total 0.00 vs detail 4,917.00 labelled "Price shown to the customer; re-checked when they pay"; Payment Initiated rows show the amount | admin id 352, queue | Open, may be by design (BC-041) |
| KO-011 | Gap explained arithmetically: queue 309 = dashboard ALL 176 + Initiated 133 (queue status filter Initiated = 133, Payment Initiated = 49 is inside the 176). Dashboard tiles add to 130, not 176 (other statuses have no tile). "Created per day" counting not re-examined | Queue filters, dashboard | Partially explained; intent is BC-041 -> remains Open |
| KO-012 | Portal home fetches deals from the CMS (Strapi host ndc-b2c-strapi-stg...) with filters isActive only; no country parameter is sent in that client request; the Portal then calls flights/latest-deals. Whether the server filters by country is not shown | Network log home load | Open; cause not determined (BC-038) |
| KO-013 | Info | - | Info |
| KO-014 | Confirmed in detail: About has 11 "View on map" links, all identical (https://maps.google.com/?q=Tahrir+Square+Cairo), for 10 branch headings (Head Office, Alexandria, Zagazig, Sohag, Qena, Cairo, Mansoura, Menoufia, ElMinia, Bani Suif) | About page DOM | Confirmed observation (content owner decision BC-028) |
| KO-015 | No 401 or session-expiry entries in the console logs reviewed; not reproduced in later sessions | console logs | Open, unreproduced |
| KO-016 | Largely explained: overview "12 trips coming up and 3 booking waiting for payment" and Trips Upcoming 15 = 12 + 3 holds (3 "On hold" cards). Remaining items: grammar "3 booking"; T-01 shown "Booked" (profile) vs "Ticketed" (confirmation) (BC-010) | Profile Trips tab | Downgraded: not a count defect; wording only |
| KO-017 | Reproduced: role list 26, editor 25 of 52 | roles page | Open |
| KO-018, KO-019 | Described above; further safe investigation needs product intent | - | Open (BC-043 / BC-027) |
| KO-020 | Sort choice does not persist when changing the date; stops filter persists via URL | results pages | Observation (BC-044) |
| KO-021 | Portal home deals and results prices show a struck price exactly 3,000 higher than the price on every card seen (rule discount; BC-021) | result screenshots | Observation |
| KO-022 | Intermittent loading: search once showed "Something went wrong on our side", and a results page stayed on the splash screen >50 s before a reload worked | session | Observation |
