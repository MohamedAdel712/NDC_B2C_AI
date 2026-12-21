# FlyWT Web — Product Requirements Document (Discovery Baseline)

> **Status: DRAFT / NOT APPROVED.** This is a scope shell, not a completed PRD. Requirements must be derived from approved business rules and verified product behavior. Do not infer intended behavior from current UI alone.

## 1. Product overview
FlyWT Web is a flight-booking website with a customer-facing Portal and a role-gated Admin Control Panel within the same website.

## 2. User roles
- `ROLE-PORTAL-USER`: customer/normal user.
- `ROLE-ADMIN`: authorized administrator with access to the Control Panel.
- Additional roles/permission levels: TBD during Admin Management exploration.

## 3. Scope
### 3.1 Portal
Candidate modules: Home, Flight Search, Flight Results, Booking, Checkout/Payment, Booking Confirmation, My Trips, Profile, Static Content. Confirm the real sitemap during exploration.

### 3.2 Admin
Screenshot-confirmed navigation labels: Home, Online Booking Management, Booking Handler, Offer Management, Fare Management, Payment Management, Reports Management, Admin Management, System Management, Content Management. Submodules and pages are TBD.

## 4. Requirements
Requirements will be added after discovery and business confirmation using stable IDs: `REQ-PORTAL-###` and `REQ-ADMIN-###`.

## 5. Business rules
Business rules are added only when confirmed by the Business Owner, using `BR-###`.

### BR-001 Pricing sequence (CONFIRMED, BC-030, 2026-12-21)
Price components must be applied in this order: (1) supplier base fare; (2) applicable markup; (3) discount calculated on the fare after markup; (4) additional fees and charges according to their own rules.
Example: base 10,000 + markup 2,000 = 12,000; discount 10% = 1,200; fare after discount 10,800.
Not yet confirmed: whether service charge, payment fee or coupons are inside the discount base (BC-031). Terms to keep distinct: Base Fare, Markup, Discount, Service Charge, Payment Fee, Final Payable Amount.
Source: Business Owner. Observed behavior (not requirement): see knowledge_base/pricing_discovery.md.

## 6. Assumptions to validate
- Portal and Admin are two role-based surfaces of one website.
- Admin navigation is exposed through Settings to an Admin user.
- Direct URL/API authorization must be validated independently of menu visibility.

## 7. Out of scope until approved
- Production data changes or destructive Admin actions.
- Real payment transactions.
- Unverified assumptions about portal page inventory or admin submodules.

## Discovery Addendum 2026-12-21 (DRAFT - observed behavior, not confirmed requirements)
- Confirmed: BR-001 (BC-030) pricing sequence. All items below are Observed Behavior until the Business Owner confirms them.
- Coupons: observed behavior and test results in pricing_discovery.md; potential defect KO-001 (KO-001_coupon_bookings_init_500.md) blocks coupon payments; questions BC-031 to BC-037.
- Lifecycle references: booking_lifecycle.md, payment_lifecycle.md, business_flows.md, module_dependencies.md.
- Admin pages now read: Resource management (KO-004), POS management (KO-007).

## Discovery Addendum - checkpoint 3 (DRAFT, observed behavior)
- Admin Transaction Queue actions, payment links, FAQ and deals dependencies: see payment_lifecycle.md, module_dependencies.md, test_records_created.md.
- Potential defects KO-008 to KO-013; business questions BC-038 to BC-041.
- KO-001 report: KO-001_coupon_bookings_init_500.md (escalation not yet sent by assistant).
- Not yet observed: EgyptAir hold expiry (due 22 Dec 00:00).

## Discovery Addendum - checkpoint 4 (DRAFT, observed)
- Portal pages and search scenarios: portal_discovery_checkpoint4.md. Admin read-only forms and the role/permission matrix: admin_readonly_checkpoint4.md. New items KO-014 to KO-019, BC-042, BC-043, AR-005.
- Still unverified: EgyptAir hold expiry; multi-city search result; role denial behavior; responsive views.
