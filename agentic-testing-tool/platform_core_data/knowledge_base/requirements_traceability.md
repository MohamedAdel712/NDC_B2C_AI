# Requirement Traceability Matrix — FlyWT B2C (DRAFT)

Requirement ID → Module → Page/Submodule → Business Journey → Evidence → Related KO/BC IDs.
Status: DRAFT — PENDING BUSINESS OWNER REVIEW. Questions live only in business_clarifications.md.

| Requirement ID | Classification | Module | Page / Submodule | Journey | Evidence | Related KO / BC / AR |
|---|---|---|---|---|---|---|
| REQ-PORTAL-001 | Observed Functional Behavior | Home | Home (/{lang}/{currency}) | JR-01 | modules/Portal/Home/discovery.md | BC-005, BC-006, BC-028 |
| REQ-PORTAL-002 | Observed Functional Behavior | Home | Navigation links | JR-01 | modules/Portal/Home/discovery.md | BC-004 |
| REQ-PORTAL-003 | Observed Functional Behavior | Home | Location selector | JR-01 | modules/Portal/Home/discovery.md | BC-005, BC-023 |
| REQ-PORTAL-004 | Open Business Decision | Home | Search form | JR-01 | Home evidence | BC-007 |
| REQ-PORTAL-005 | Observed Functional Behavior | Flight search | Search form validation | JR-01 | portal_discovery_checkpoint4.md | BC-043 |
| REQ-PORTAL-006 | Observed Functional Behavior | Flight search | Search URL | JR-01 | portal_discovery_checkpoint4.md | BC-043, KO-018 |
| REQ-PORTAL-007 | Observed Functional Behavior | Flight results | One-way results | JR-01 | Flight-Results/evidence; pricing_discovery.md | BC-021, KO-021 |
| REQ-PORTAL-008 | Observed Functional Behavior | Flight results | Round trip | JR-02 | Flight-Results/evidence | - |
| REQ-PORTAL-009 | Observed Functional Behavior | Flight search | Multi-city | JR-03 | Flight-Search/evidence; portal_discovery_checkpoint4.md | - |
| REQ-PORTAL-010 | Observed Functional Behavior | Flight results | Filters and sorting persistence | JR-01 | portal_discovery_checkpoint4.md | BC-044, KO-020 |
| REQ-PORTAL-011 | Observed Functional Behavior | Flight results | Responsive | JR-01 | Home/Flight-Results evidence | - |
| REQ-PORTAL-012 | Observed Functional Behavior | Booking | Fare check and traveller step | JR-04 | Passenger-Details evidence; test_booking_log.md | BC-008 |
| REQ-PORTAL-013 | Observed Functional Behavior | Booking | Extras | JR-04 | test_booking_log.md T-01, T-06 | - |
| REQ-PORTAL-014 | Observed Functional Behavior | Checkout | Payment methods | JR-04 | Checkout-Payment evidence | BC-017 |
| REQ-PORTAL-015 | Observed Functional Behavior | Checkout | Promo code | JR-07 | pricing_discovery.md | BC-032, BC-036, KO-003, KO-006 |
| REQ-PORTAL-016 | Observed Functional Behavior | Checkout | Card processing fee | JR-04 | pricing_discovery.md | BC-031, BC-039, KO-008 |
| REQ-PORTAL-017 | Observed Functional Behavior | Checkout | Gateway page | JR-04 | Payment_Lifecycle_Portal_Admin.md | AR-004 |
| REQ-PORTAL-018 | Observed Functional Behavior | Payment outcomes | Approved payment | JR-04 | test_booking_log.md | BC-009, BC-010 |
| REQ-PORTAL-019 | Observed Functional Behavior | Payment outcomes | Failed payments and retry | JR-05 | test_booking_log.md T-02 to T-05; Payment_Lifecycle_Portal_Admin.md | BC-011, BC-012, BC-013, BC-020 |
| REQ-PORTAL-020 | Observed Functional Behavior | Hold | Hold now, pay later (EgyptAir) | JR-06 | test_booking_log.md T-06 | BC-016, BC-017, BC-018, BC-022 |
| REQ-PORTAL-021 | Observed Functional Behavior | My trips | Trips list | JR-09 | Profile evidence; Payment_Lifecycle_Portal_Admin.md | BC-011, KO-016 |
| REQ-PORTAL-022 | Observed Functional Behavior | Profile | Profile areas | JR-11 | portal_discovery_checkpoint4.md | - |
| REQ-PORTAL-023 | Observed Functional Behavior | Profile | Favourites | JR-11 | portal_discovery_checkpoint4.md | - |
| REQ-PORTAL-024 | Observed Functional Behavior | Profile | Price alerts | JR-11 | portal_discovery_checkpoint4.md | - |
| REQ-PORTAL-025 | Observed Functional Behavior | Static content | FAQ | JR-12 | test_records_created.md | - |
| REQ-PORTAL-026 | Observed Functional Behavior | Static content | About, Contact, Terms, Privacy | JR-12 | portal_discovery_checkpoint4.md | BC-028, KO-014 |
| REQ-PORTAL-027 | Observed Functional Behavior | Home | Deals | JR-12 | test_records_created.md | BC-038, KO-012 |
| REQ-PORTAL-028 | Open Business Decision | Manage booking | Modify and cancel | JR-10 | - | Section 18 |
| REQ-ADMIN-001 | Observed Functional Behavior | Home | Dashboard | JR-15 | modules/Admin/Home; Admin_Discovery_ReadOnly_Sweep.md | BC-014, BC-041, KO-011 |
| REQ-ADMIN-002 | Observed Functional Behavior | Online Booking Management | Transaction Queue | JR-15 | Admin_Sitemap_Observed.md | BC-037, BC-041, KO-010 |
| REQ-ADMIN-003 | Observed Functional Behavior | Online Booking Management | Booking detail | JR-15 | Payment_Lifecycle_Portal_Admin.md | BC-015, BC-019, KO-013 |
| REQ-ADMIN-004 | Observed Functional Behavior | Online Booking Management | Actions | JR-13 | admin_readonly_checkpoint4.md | - |
| REQ-ADMIN-005 | Observed Functional Behavior | Online Booking Management | Payment link | JR-13 | Payment_Lifecycle_Portal_Admin.md | BC-040, KO-009 |
| REQ-ADMIN-006 | Observed Functional Behavior | Online Booking Management | Initiated records | JR-15 | booking_lifecycle.md | BC-037, BC-041, KO-010 |
| REQ-ADMIN-007 | Observed Functional Behavior | Booking Handler | Blank booking and Retrieve PNR | JR-15 | admin_readonly_checkpoint4.md | - |
| REQ-ADMIN-008 | Observed Functional Behavior | Offer Management | Advertisements | JR-12 | admin_readonly_checkpoint4.md | - |
| REQ-ADMIN-009 | Observed Functional Behavior | Fare Management | Markup and discount rules | JR-15 | admin_readonly_checkpoint4.md; pricing_discovery.md | BC-021, BC-029 |
| REQ-ADMIN-010 | Observed Functional Behavior | Fare Management | Coupon generation | JR-07 | pricing_discovery.md; test_records_created.md | BC-035, KO-005 |
| REQ-ADMIN-011 | Observed Functional Behavior | Payment Management | Gateways, pay later, direct payment | JR-13 | Admin_Discovery_ReadOnly_Sweep.md | BC-024, BC-025, BC-027, KO-019 |
| REQ-ADMIN-012 | Observed Functional Behavior | Reports Management | Reports | JR-15 | Admin_Discovery_ReadOnly_Sweep.md | BC-026 |
| REQ-ADMIN-013 | Observed Functional Behavior | Admin Management | Roles, staff, permissions | JR-16 | admin_readonly_checkpoint4.md | BC-042, KO-017, AR-005 |
| REQ-ADMIN-014 | Observed Functional Behavior | System Management | Resources and POS | JR-12 | Admin_Discovery_ReadOnly_Sweep.md | KO-004, KO-007 |
| REQ-ADMIN-015 | Observed Functional Behavior | Content Management | Deals, FAQ, reviews, content pages | JR-12 | test_records_created.md | BC-038, KO-012 |
| REQ-ADMIN-016 | Observed Functional Behavior | Admin forms | Client-side validation | JR-12 | admin_readonly_checkpoint4.md | - |
| REQ-SHARED-001 | Observed Functional Behavior | Portal + Admin | Paid booking T-01 | JR-04 | test_booking_log.md | BC-009, BC-010 |
| REQ-SHARED-002 | Observed Functional Behavior | Portal + Admin | Booking statuses | JR-15 | booking_lifecycle.md | BC-010, BC-018 |
| REQ-SHARED-003 | Open Business Decision | Portal + Admin | Ticketed vs Booked | JR-04 | test_booking_log.md T-01 | BC-010 |
| REQ-SHARED-004 | Open Business Decision | Portal + Admin | Failed and abandoned records | JR-05 | booking_lifecycle.md | BC-011, BC-037, BC-041 |
| REQ-SHARED-005 | Inferred Behavior — Requires Validation | Portal + Admin | Hold expiry | JR-14 | booking_lifecycle.md | BC-018 |
| REQ-SHARED-006 | Observed Functional Behavior | Portal + Admin | Payment outcomes | JR-05 | Payment_Lifecycle_Portal_Admin.md | BC-011, BC-012, BC-013, BC-020 |
| REQ-SHARED-007 | Observed Functional Behavior | Portal + Admin | Amount consistency | JR-04 | test_booking_log.md | BC-009, BC-015 |
| BR-001 | Confirmed Business Rule | Pricing | Calculation order | JR-04 | business_clarifications.md (BC-030) | BC-030 |
| REQ-SHARED-008 | Observed Functional Behavior | Pricing | Observed components (J9 Basic, 1 adult) | JR-04 | pricing_discovery.md | BC-021, BC-029 |
| REQ-SHARED-009 | Observed Functional Behavior | Pricing | Coupon calculation | JR-07 | pricing_discovery.md | BC-031, BC-034, BC-036 |
| REQ-SHARED-010 | Open Business Decision | Pricing | Fees in discount/coupon base | JR-07 | pricing_discovery.md | BC-031 |
| REQ-SHARED-011 | Open Business Decision | Pricing | Coupon use consumption | JR-08 | pricing_discovery.md | BC-035 |
| REQ-SHARED-012 | Observed Functional Behavior | Pricing | Coupon eligibility | JR-07 | pricing_discovery.md | BC-033 |
| REQ-SHARED-013 | Observed Functional Behavior | Pricing | Link and pay-later charges | JR-13 | payment_lifecycle.md | BC-025, BC-040 |
| REQ-SHARED-014 | Observed Functional Behavior | Portal <- Admin | Admin config to Portal | JR-12 | module_dependencies.md | BC-038, KO-012 |
| REQ-SHARED-015 | Observed Functional Behavior | Admin <- Portal | Portal action to Admin data | JR-15 | module_dependencies.md | BC-037 |
| REQ-SHARED-016 | Observed Functional Behavior | Admin | Payment link e-mail | JR-13 | payment_lifecycle.md | BC-040, AR-003 |
| REQ-SHARED-017 | Inferred Behavior — Requires Validation | Portal | Customer e-mails | JR-04 | access_requests.md | AR-003 |
| REQ-SHARED-018 | Observed Functional Behavior | Portal | Checkout validation | JR-04 | Checkout evidence | - |
| REQ-SHARED-019 | Observed Functional Behavior | Portal | Error handling | JR-05 | test_booking_log.md | KO-002, KO-022, BC-020 |
| REQ-SHARED-020 | Observed Functional Behavior | Admin | Supplied account | JR-16 | admin_readonly_checkpoint4.md | BC-001 |
| REQ-SHARED-021 | Observed Functional Behavior | Admin | Role configuration | JR-16 | admin_readonly_checkpoint4.md | BC-042, KO-017 |
| REQ-SHARED-022 | Known Defect / Technical Blocker | Admin | Read-only access verification | JR-16 | access_requests.md | AR-005 |
| REQ-SHARED-023 | Observed Functional Behavior | Portal | Stability and performance | JR-01 | known_observations.md | KO-002, KO-004, KO-022 |
| REQ-SHARED-024 | Observed Functional Behavior | Portal | Localisation | JR-07 | pricing_discovery.md | BC-032, KO-003 |
| REQ-SHARED-033 | Observed Functional Behavior | Portal | Session | JR-11 | known_observations.md | KO-015 |
| REQ-SHARED-025 | Observed Functional Behavior | Platform | External systems seen | JR-04 | Payment_Lifecycle_Portal_Admin.md; network logs | AR-004 |
| REQ-SHARED-026 | Known Defect / Technical Blocker | Checkout | Coupon + Pay | JR-08 | KO-001_coupon_bookings_init_500.md | KO-001 |
| REQ-SHARED-027 | Known Defect / Technical Blocker | Checkout | Fee wording | JR-04 | pricing_discovery.md | KO-008, BC-039 |
| REQ-SHARED-028 | Known Defect / Technical Blocker | Admin | List/detail and count mismatches | JR-15 | known_observations.md | KO-010, KO-011, BC-041 |
| REQ-SHARED-029 | Known Defect / Technical Blocker | Portal | Deal country targeting | JR-12 | known_observations.md | KO-012, BC-038 |
| REQ-SHARED-030 | Known Defect / Technical Blocker | Portal | Placeholder content | JR-12 | known_observations.md | KO-014, BC-028 |
| REQ-SHARED-031 | Known Defect / Technical Blocker | Admin | Role permission count | JR-16 | known_observations.md | KO-017, BC-042 |
| REQ-SHARED-032 | Known Defect / Technical Blocker | Admin | Booking data mismatches | JR-15 | Payment_Lifecycle_Portal_Admin.md | BC-015, BC-019 |

## Journeys
- JR-01 One-way search to results, filters and sorting — Complete
- JR-02 Round-trip search to results — Complete (search/results only)
- JR-03 Multi-city search to results — Complete (search/results only)
- JR-04 Paid booking with extras and approved card (T-01) — Complete
- JR-05 Payment failure scenarios and retry (T-02 to T-05) — Complete
- JR-06 Hold now, pay later (T-06) — Creation complete; expiry and payment OPEN
- JR-07 Coupon application, rejection, removal (no payment) — Complete (non-transactional)
- JR-08 Coupon payment through to Admin and reports — BLOCKED by KO-001
- JR-09 My trips and booking view — Complete for viewing
- JR-10 Modify / cancel booking — NOT explored
- JR-11 Profile, favourites, price alerts, sign-in — Complete
- JR-12 Admin content/config to Portal (FAQ, deals, ads, pages) — Partial (FAQ and deals created; ads read-only)
- JR-13 Admin payment link: creation and completion — Creation complete; payment through link NOT tested
- JR-14 Hold expiry (22 Dec 00:00) — OPEN - not observed
- JR-15 Admin booking review (queue, detail, history, reports) — Complete for viewing
- JR-16 Role and permission verification — OPEN - configuration only (AR-005)
