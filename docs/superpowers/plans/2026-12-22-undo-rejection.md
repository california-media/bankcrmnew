# Undo Rejection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin/agency can undo a mistaken rejection; the lead returns to the stage it had before.

**Architecture:** New `undoRejection` handler next to `undoApproval` in `backend/controllers/lead.controller.js`,
route `PATCH /api/leads/:id/undo-rejection`. Web buttons beside every "Undo Approval" button.

**Tech Stack:** Express + Mongoose, `node --test` with stubbed models; React + antd (Vite).

**Spec:** `docs/superpowers/specs/2026-12-22-undo-rejection-design.md`

## Global Constraints

- Roles: `admin`, `agency` (agency only when `lead.agency` is its own id).
- Approved before rejection → back to `approved`, commission re-locked via `commissionService.recalcOnStatusChange`.
- History note text: `Rejection undone` (+ `: <note>` when `req.body.note` given).
- Notification title: `Rejection Reverted`, body `<customerName> — moved back to <formatStatus(target)>`.
- Button text: `Undo Rejection`; confirm title `Undo rejection?`; success toast `Rejection undone`.
- Web only. The mobile app is untouched.

## Review Focus

- Rejected straight from submit (no earlier history entry) → `submitted`, label "New Lead".
- Approved → rejected → undo → `approved`, commission re-locked, label "Approved".
- Rejected, undone, rejected again → uses the latest rejection's previous stage.
- Agency undoing another agency's lead → 403, lead unchanged.
- Clawed-back or non-rejected lead → 400, lead unchanged.

---

### Task 1: Backend endpoint

**Files:**
- Modify: `backend/controllers/lead.controller.js` (add `exports.undoRejection` after `undoApproval`)
- Modify: `backend/routes/lead.routes.js` (route next to `undo-approval`)
- Test: `backend/test/undoRejection.test.js` (stub pattern from `test/leadFinalStatusLabel.test.js`)

**Interfaces:**
- Produces: `PATCH /api/leads/:id/undo-rejection` → 200 populated lead; 400/403/404 `{ message }`.

- [ ] **Step 1: Write failing tests** — `undoRejection`:
  - `rejected from submit → submitted, label New Lead, history note "Rejection undone"`
  - `approved then rejected → approved, recalcOnStatusChange called, label = Approved id`
  - `under_review then rejected → under_review; resolveCommissions figures set; commissionStatus stays none`
  - `latest rejection wins: [assigned, rejected, approved(undo), rejected] → approved`
  - `agency on other agency's lead → 403, status still rejected`
  - `not rejected → 400`; `clawed back → 400`
- [ ] **Step 2:** `cd backend && node --test test/undoRejection.test.js` → FAIL (`ctrl.undoRejection is not a function`).
- [ ] **Step 3: Implement** `exports.undoRejection = async (req, res)`. Target = status of the history entry just
  before the last `rejected` entry, if in `['submitted','under_review','assigned','approved']`, else `submitted`.
  `approved` → `recalcOnStatusChange` + `applyFinalStatusLabel(lead, 'approved')`. Otherwise →
  `resolveCommissions` into `grossCommission`/`commission`, and "New Lead" label when the current label is
  none or `/^rejected$/i`. Notify admins + agency + agent.
- [ ] **Step 4:** run the test file → PASS; then `node --test` (whole suite) → no new failures.

### Task 2: Web buttons

**Files:**
- Modify: `frontend/src/pages/leads/LeadDetail.jsx` (agency card + admin card, next to Undo Approval)
- Modify: `frontend/src/pages/admin/Leads.jsx` (Actions column)
- Modify: `frontend/src/pages/agency/Leads.jsx` (Actions column; include in its "no actions → null" check)

- [ ] **Step 1:** add `undoRejection` confirm handler in each file, mirroring `undoApproval`
  (content: `The lead goes back to the stage it was in before it was rejected.`).
- [ ] **Step 2:** show `Undo Rejection` when `status === 'rejected'` (role admin/agency on the detail page).
  Clawed-back leads already render no actions.
- [ ] **Step 3:** `cd frontend && npx eslint <3 files>` and `npm run build` → no errors.
