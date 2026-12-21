# Application Architecture

> Project Knowledge: how the application under test is built. Read by Stage 1 when reconciling the
> Project Context; never a source of requirements.

## Technology Stack

_Frontend, backend, database, hosting. The platform also detects the stack mechanically
(`platform_core/tools/mcp/stack_docs/`); this document is where a human records what detection
cannot see._

## Key Components

## Integration Points

_External services, APIs, authentication providers._

## Environments

| Environment | URL | Purpose |
|---|---|---|
| | | |

---
## FlyWT B2C — observed architecture (added 2026-12-21; DRAFT, observation only, not a requirement source)
Everything below comes from browser and network observation during discovery. Nothing is taken from source code or documentation (API docs not provided, AR-004). Anything not listed is Not Discovered.

**Technology (observed):** Angular/PrimeNG single-page applications. Portal routes are /{lang}/{currency}/...; Admin is a hash-routed SPA at /admin/index.html#/..., reached from the Portal account menu "Settings". Portal and Admin share one website.
**Key components (observed):** Portal API at ndc-app-yarp-dev.azurewebsites.net (portal/api/v1: flights/search/stream, flights/latest-deals, bookings/init, bookings/initiated, coupons/apply, me/favourite-routes, me/favourite-flights, me/price-alerts, countries, pos-keys/currencies, airports, auth/external/providers); Admin API under v1/admin (bookings/{id}/actions, coupons, direct-payments, faqs, latest-flight-deals, translations).
**Integration points (observed):** supplier aggregator "WT-NDC" (Admin shows POS keys and offer source for J9); hosted card gateway (Mastercard Gateway, merchant TESTWONDERTEST, STG payment frontend host, hosted-field iframes); Strapi CMS (STG host) for home deals; Tolgee for text resources; Google and Facebook sign-in; Google Maps links; chat widget "Ask Windy".
**Environments:** DEV Portal/Admin https://ndc-b2c-frontend-dev-app.azurewebsites.net/ ; the payment and CMS hosts are STG-named. Sandbox status of payments is supported by these indicators but not proven (PRD assumption A-4).
**Not discovered:** database, backend language/framework, hosting topology, authentication internals, supplier protocol details, why the coupon path returns HTTP 500 (KO-001, cause undetermined).
