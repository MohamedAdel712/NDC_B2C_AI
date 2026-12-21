# Documentation Consistency Report — FlyWT B2C PRD (DRAFT)

Date: 2026-12-21 (updated after the verification pass). Scope: PRD.md compared with the supporting documents. Underlying evidence was not changed. Files written or appended: PRD.md, requirements_traceability.md, business_owner_review_queue.md, business_clarifications.md (notes appended), discovery_coverage.md, open_questions.md, evidence_verification_report.md, architecture.md, glossary.md and status lines in stack.md, automation_framework.md, reference_automation_project.md. Other files were not edited, so "follow-up" items remain open in those source documents.

## Result
PRD.md was rewritten (19 sections, 78 requirements: 1 Confirmed Business Rule, 61 Observed, 2 Inferred, 6 Open Business Decision, 8 Known Defect / Blocker). Updated 2026-12-21 after the verification pass (see evidence_verification_report.md). The previous shell is kept as `PRD_previous_draft_shell_2026-12-21.md` and was folded into the new PRD. Verification pass done: Admin counts re-checked live; messages and calculations checked against the evidence files.

## Conflicts and gaps found

| # | Item | Documents | Resolution in PRD | Follow-up |
|---|---|---|---|---|
| 1 | BC-041 says the 176 vs 309 gap matches "Initiated/Payment Initiated"; status counts show gap = Initiated (133) only; Payment Initiated (49) is inside 176. | business_clarifications.md vs Admin counts | PRD uses the status counts (REQ-ADMIN-001). | RESOLVED: dated note added under "Clarification notes" in business_clarifications.md; original row unchanged. |
| 2 | BC-014 uses older counts (171 vs 297); later counts are 176 vs 309. | business_clarifications.md | PRD uses 2026-12-21 counts and labels date. | RESOLVED: dated note added; Initiated count at the 171/297 reading was not recorded, so that gap is not attributed. |
| 3 | T-06 amount: hold page 28,783.35 vs My trips/Admin 25,783.35. | test_booking_log.md, payment lifecycle | Both stated (REQ-PORTAL-020); question is BC-016/BC-017. | None. |
| 4 | KO-004 first logged as "Loading…" stuck; later downgraded to intermittent. | Admin_Sitemap/Sweep vs known_observations.md | PRD uses intermittent (REQ-SHARED-023, REQ-ADMIN-014). | Early sweep docs still carry the older wording. |
| 5 | KO-009 first read as "no audit"; Staff Log does record payment-link creation. | known_observations.md | PRD states audited in Staff Log, absent from booking History. | Check wording elsewhere. |
| 6 | KO-016 (12+3=15 upcoming) is explained, not a mismatch. | known_observations.md | PRD does not list it as a defect; the explanation stays in known_observations.md. | Keep status as explained. |
| 7 | "read only" role: list says 26, editor says 25 (+ the 25 vs 26 may include resources.manage). | admin_readonly_checkpoint4.md | KO-017 retained as defect/question (BC-042). | None. |
| 8 | A-06 booking origin untraced; A-08 EgyptAir validation booking reference not captured. | test_booking_log.md | Not claimed in PRD. | Cannot be recovered without new activity. |
| 9 | BC header totals (44 / 4 answered / 40 pending) vs BC-021 "partially answered". | business_clarifications.md | PRD cites totals as stated. | Decide whether BC-021 counts as answered. |
| 10 | Stub files `architecture.md`, `glossary.md`, `onboarding.md`, `run_configuration.md`, `stack.md` not reconciled; `discovery_coverage.md` and `open_questions.md` (original prompt) not created. | knowledge_base/ | PRD section 15/18 reference only what exists. | RESOLVED: discovery_coverage.md, open_questions.md created; architecture.md and glossary.md populated (observed only); stack.md, automation_framework.md, reference_automation_project.md marked pending (automation phase); onboarding.md and run_configuration.md contain setup facts and were left unchanged. |
| 11 | PRD_UserStories.md, business_flows.md drafts use observed behavior as story text. | those files | PRD classifies them Observed; stories are not confirmed. | Mark stories "unconfirmed" header if missing. |
| 12 | module_inventory.md coverage (Portal 4.5/7, Admin 9/10) measures inspection, not verified behavior. | module_inventory.md | PRD section 18 repeats this limit. | None. |

## Verification limits
- Browser activity was read-only and limited to Admin Home and the Transaction Queue (counts and Status filter). The Portal was not re-opened; screenshots were not re-opened.
- Exact UI messages and calculations were compared against the written evidence files, not re-run (details in evidence_verification_report.md).
- Hold expiry, coupon payment, Modify/Cancel, payment-link completion and role denial are not complete and are marked as such.

## Unresolved assumptions
See the end of PRD.md (A-1 to A-4).
