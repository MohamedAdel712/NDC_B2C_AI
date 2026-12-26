# Missing Mobile Features

Web features completely absent on mobile (status MISSING ON MOBILE): 14.

| ID | Module | Feature | Web functionality | Mobile finding | Severity | Priority | Evidence | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WF-005 | General | Ask Windy assistant (chat) | "Ask Windy" floating assistant on home and booking pages | No assistant / chat entry on any mobile screen (only hotline and email) | Low | P4 | EV-018 |  |
| WF-013 | Authentication | Google / Facebook sign-in and sign-up | Google and Facebook buttons on Sign in and Sign up; /auth/external/providers API | No Google or Facebook button on Log in or Sign up screens | Medium | P2 | EV-002,EV-020 | BUG-004 |
| WF-020 | Account | Account overview dashboard | Greeting, next-trip card with countdown and online check-in date, on-hold card with pay-by countdown, shortcuts | Profile has only a completion card and menu list; Home has no next-trip or on-hold card | Low | P3 | EV-011 | BUG-019 |
| WF-025 | Account | Favourite (saved) flights | Heart on result cards; Favourites tab with "View trip" | No heart on result cards; no Favourites screen in Profile | Medium | P3 | EV-013 | BUG-005 |
| WF-028 | Account | Notification preferences (Email/SMS/WhatsApp x 5 categories) | Matrix with switches per channel; booking confirmations required | No notification settings anywhere in Profile / Log-in & security | Medium | P3 | EV-012 | BUG-006 |
| WF-029 | Account | Connected accounts (Google / Facebook) | Connect / Disconnect | Not present | Low | P4 | EV-012 | BUG-008 |
| WF-030 | Account | Delete account | Settings > Delete account (irreversible) | Not present in Profile or Log-in & security | Medium | P2 | EV-012 | BUG-007 |
| WF-042 | My trips | Cancelled trips tab | Upcoming / Past / Cancelled (2) tabs | Only "Upcoming" and "Past" tabs; no Cancelled grouping | Medium | P3 | EV-017 | BUG-011 |
| WF-046 | My trips | Share trip | "Share trip" button | Not present | Low | P4 | EV-018 | BUG-020 |
| WF-068 | Flight search | Popular routes shortcuts | "Popular:" route chips | No popular-route chips (Recent searches provided instead) | Low | P4 | EV-001 |  |
| WF-077 | Search results | Baggage filter (checked bag included) | "Bags - Checked bag included" filter | Not present in sheet or quick filters | Low | P4 | EV-031 | BUG-012 |
| WF-079 | Search results | Adjacent-date price strip / Other dates | Previous/next day with lowest fare + "Other dates" | No date strip or flexible-date control on results | Medium | P3 | EV-003 | BUG-010 |
| WF-111 | Content | Top airlines list and airline pages | Airline list on Home; /airline/{code} pages with search CTA | No airline list or airline pages | Low | P4 | EV-022 |  |
| WF-112 | Content | FAQ page | /faq from CMS | No FAQ entry in Profile, Help & info or About | Medium | P3 | EV-021 | BUG-009 |
