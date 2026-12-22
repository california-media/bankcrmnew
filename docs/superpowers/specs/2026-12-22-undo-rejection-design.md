# Undo Rejection — design (short)

**Why:** an admin sometimes rejects a lead by mistake. Today a rejected lead is final: no way back, and
Change Product is hidden. Undo Approval already exists for the mirror case.

**What:** an "Undo Rejection" button, same rules and places as "Undo Approval".

- Who: admin and agency (agency only its own leads). Same as Undo Approval.
- Where: web only: lead detail page (admin + agency action cards), admin Leads list, agency Leads list.
  The mobile app is not in scope (it would need a store build).
- Endpoint: `PATCH /api/leads/:id/undo-rejection`.
- Target stage: the stage before the latest rejection, read from `statusHistory`.
  `submitted` / `under_review` / `assigned` / `approved` go back as they were (user decision 2026-12-22:
  approved → back to **Approved**). Nothing before the rejection in history → `submitted`.
- Commission: rejection zeroed it. Back to Approved → re-lock exactly like approval
  (`recalcOnStatusChange`). Back to an earlier stage → show the expected figures like a fresh lead
  (`resolveCommissions`, statuses stay `none`), same as Undo Approval.
- Label: back to Approved → "Approved" label (`applyFinalStatusLabel`). Earlier stage → "New Lead" label if
  the current one is "Rejected" or none.
- History: push the target status with note `Rejection undone[: note]`.
- Notification: "Rejection Reverted" to admins, agency, agent.
- Refused: lead not found (404), agency not its lead (403), clawed back (400), status not `rejected` (400).
- Change Product: no change needed. It already works for submitted…approved, so it comes back by itself.

**Approaches considered:** (1) new endpoint mirroring undo-approval — picked, keeps the rule in one place
and matches the existing button; (2) let admin set any status through `/status` — rejected, it would skip
the history lookup and commission rules and open other moves nobody asked for.
