# Functional specification: reviewed PRF upload

Phase 14 offers an upload-only Settings selector: existing LLM providers or optional local PDF parser v2. Existing provider credentials remain configured and rescan still uses LLM. No silent fallback from local to cloud is allowed.

Choose document → Preview extraction → compare source and edit fields/items → acknowledge source review → Save reviewed PRF. New file selection resets the preview. Save never extracts the file again and does not generate a missing PR number from filename. Header/item validation runs server-side. Changed quantities/prices must reconcile to the explicitly reviewed total. The original extracted total stays visible. Removing a cancelled proposal requires explicit review and total reconciliation.

Source PDF/image, native text, OCR text and review flags remain available before saving. Inferred row numbers are separate from blank printed row numbers. Local parsing does not certify visual cancellation status or every image note. Failed extraction/save preserves the selected document/edits. Concurrent or repeated saves cannot create a second PRF from the same receipt. Attachment copy failures are surfaced after a successful PRF creation.

Scope excludes local rescan integration, automatic taxonomy decisions, new permission roles and automatic production enablement.

# Functional specification: Immediate Action (Phase 29)

The sidebar menu **Immediate Action** (under PRF Monitoring) lists the requisitions in the Pronto Immediate Action queue (PO M094, "Approve/Review Requisitions (Immediate Action Req'd)") that belong to POMON: the order number is a PRF number or a split PO number recorded on a PRF item. The menu shows a count badge, red when at least one is rejected. Every signed-in user who can open PRF Monitoring can open the page.

Requisitions are grouped as **Rejected** (the latest Approval Status entry is a rejection; its user, date and comment are shown), **Needs IT review and approve / acknowledge** (Next Action By is MTI IT), and **Waiting for others**. Each row shows the order number, the PRF it belongs to (split POs say "Split of PRF n", linking to PRF Monitoring), supplier, total, due date, the latest Pronto action, Next Action By, and a details popover with the full Approval Status and Next Action By lists. Requisitions in the queue that match no POMON PRF are listed behind a toggle.

The list is read from Pronto every hour. The page shows when it was last read and the error of a failed read. There are no notifications.

## Acknowledge from the Immediate Action page (Phase 30)

Rows in **Needs IT review and approve / acknowledge** have an **Acknowledge** button for admin and doccon users. It asks for confirmation (order, supplier, total, PRF, and that Pronto records the action under the worker's account), then queues the request. The row shows the request status (waiting for the worker, acknowledging, acknowledged, not acknowledged with the reason, failed with nothing changed, or clicked but not confirmed) and the page refreshes itself every 15 seconds while a request is open. A **Recent requests** list shows the last 14 days with the action, who asked, the reject reason and the result.

## Reject from the Immediate Action page (Phase 31)

The same rows show a **Reject** button for admin and doccon users, only when the last hourly read saw "Reject for approval" enabled in Pronto's Approve menu for that requisition; Acknowledge is hidden when the read saw the menu without "Acknowledge for approval". Reject asks for a reason (5 to 500 characters), shown in the confirmation dialog, the row status and the recent requests list. The reason is kept in POMON; it is not typed into Pronto. Approving and converting stay in Pronto.

# Functional specification: Dashboard PRF status (Phase 32)

- **Status pipeline** replaces the Total / Approved / Pending cards: Waiting approval → Approved → On order → Completed, with Cancelled / rejected and Unknown status below. Counts are PRFs submitted in the current year. Each number opens PRF Monitoring filtered by that group and year (`/prf?statusGroup=...&year=...`); PRF Monitoring's Status filter also offers the groups ("Group: ...") next to the exact statuses.
- Groups: Waiting approval = Req. Approval Reqd, PO Approval required; Approved = Req. Approved; On order = On order, In transit; Completed = Completed, and Pronto's `Updated:<number>` (status code 70: goods received in full, supplier invoice not recorded yet; Pronto changes it to Completed once invoiced; product owner, 2026-12-05); Cancelled / rejected = Cancelled, Rejected; Unknown = anything else.
- **Cards**: Budget utilization (with the number of budget lines at or over 100%, opens Budget Overview) and Immediate Action (requisitions waiting for IT and rejected ones in Pronto, opens Immediate Action).
- **Recent PRFs**: the five PRFs whose status changed most recently, showing the Pronto status text with the group colour, submitter, change date, and who acts next in Pronto. A row opens the PRF in PRF Monitoring.
- **Budget alerts**: a budget line at 100% or more reads "over budget"; below that, "near limit".
- The header shows the last Pronto sync time, and says when the last run failed.

# Functional specification: Follow-up marks (Phase 33)

The **Need Follow-up** list (rules: `GET /api/prfs/follow-up`) opens automatically after login as before, and now also from a **Need Follow-up (n)** button on PRF Monitoring at any time. "Remind me later" and "Don't show again today" only affect the automatic opening; the button always works. `n` counts the PRFs still to follow up.

- The list has two tabs: **To follow up** and **Followed up**. Reason filters, buyer filter, search (now also over the note) and sort apply to the open tab.
- **Followed up** on a row asks for a note (5–1000 characters, required): what was done, who was contacted. Saving hides the PRF from **To follow up** for 3 days. After that it comes back if it still matches a follow-up rule, showing its last follow-up note under the reasons. A PRF that no longer matches a rule leaves the list on its own.
- **Followed up** tab: who marked it, when, the note and when it shows again.
- The history icon opens every note of the PRF, newest first. **Undo** on the active mark returns the PRF to **To follow up**; undone marks stay in the history, struck through, with who undid them. Undo is allowed for the author and for admin/doccon.
- Marks are shared: every user sees the same notes and the same hidden PRFs. Any signed-in user can mark; API keys cannot.
- Follow-up notes are kept in POMON only; nothing is written to Pronto.
