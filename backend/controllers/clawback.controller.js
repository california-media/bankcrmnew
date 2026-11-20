const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const CardProduct = require('../models/CardProduct');
const Clawback = require('../models/Clawback');
const CreditNote = require('../models/CreditNote');
const { createAndEmit, getAdminIds } = require('../utils/notify');
const { clawbackWindow, planClawback, isClawedBack } = require('../services/clawback.service');
const { POPULATE_FIELDS } = require('./lead.controller');

const REASON_MAX = 300;
const ALREADY = 'This lead was already clawed back';

const notify = async (recipients, data, actorId) => {
  try {
    await createAndEmit(recipients, { type: 'reward_clawed_back', ...data }, actorId);
  } catch (err) {
    console.error(`[clawback] notification "${data.title}" failed:`, err);
  }
};

const NOTE_TRIES = 5;

// CN-YYYY-NNNN like creditNote.controller (count + 1), but past the highest
// number of this year too (admin can delete notes, so count + 1 may be taken).
// A number taken meanwhile (E11000) → the next one, up to NOTE_TRIES.
const createCreditNote = async (fields) => {
  const prefix = `CN-${new Date().getFullYear()}-`;
  const count = await CreditNote.countDocuments();
  const last = await CreditNote.findOne({ noteNumber: { $regex: `^${prefix}\\d+$` } })
    .sort({ noteNumber: -1 })
    .select('noteNumber')
    .lean();
  let n = Math.max(count, Number(last?.noteNumber?.slice(prefix.length)) || 0) + 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await CreditNote.create({ ...fields, noteNumber: `${prefix}${String(n).padStart(4, '0')}` });
    } catch (err) {
      if (err?.code !== 11000 || attempt >= NOTE_TRIES) throw err;
      n += 1;
    }
  }
};

/**
 * POST /api/leads/:id/clawback  (agency owner)
 * Body: { reason }
 * The bank took this card's commission back: the agency gets the gross back in
 * its bucket (or the lead leaves its bill), the agent and super agent owe what
 * they were paid. Runs once per lead (atomic claim on clawedBackAt). The lead
 * writes keep updatedAt as it is (monthly bonus counts by updatedAt).
 */
exports.clawback = async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return res.status(400).json({ message: 'Reason is required' });
  if (reason.length > REASON_MAX) return res.status(400).json({ message: `Reason must be ${REASON_MAX} characters or fewer` });

  let claimed = null;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Lead not found' });
    const lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    const card = lead.cardProduct
      ? await CardProduct.findById(lead.cardProduct).select('clawbackDays clawbackMonths')
      : null;
    const now = new Date();
    const win = clawbackWindow(lead, card, now);
    if (!win.allowed) {
      return res.status(isClawedBack(lead) ? 409 : 400).json({ message: win.reason });
    }

    // Claim: only one request can set clawedBackAt (a double tap gets 409).
    // Returns the lead as it was at the claim, so the plan uses current money fields.
    claimed = await Lead.findOneAndUpdate(
      { _id: lead._id, clawedBackAt: null },
      { $set: { clawedBackAt: now, clawbackReason: reason, clawedBackBy: req.user._id } },
      { timestamps: false },
    );
    if (!claimed) return res.status(409).json({ message: ALREADY });

    const plan = planClawback(claimed, { clawingAgencyId: req.user._id });
    const { agent, override, agency } = plan;

    const money = { commissionStatus: 'clawed_back', agencyPaymentStatus: agency.paymentStatus, holdAmount: 0 };
    if (['pending', 'paid'].includes(claimed.agencyOverrideStatus)) money.agencyOverrideStatus = 'clawed_back';
    await Lead.updateOne({ _id: claimed._id }, { $set: money }, { timestamps: false });

    if (agent.userId && agent.debt > 0) {
      await User.updateOne({ _id: agent.userId }, { $inc: { clawbackDue: agent.debt } });
    }
    if (override.userId && override.debt > 0) {
      await User.updateOne({ _id: override.userId }, { $inc: { clawbackDue: override.debt } });
    }
    if (agency.refund > 0) {
      await User.updateOne({ _id: req.user._id }, { $inc: { bucketBalance: agency.refund } });
    }

    const record = await Clawback.create({
      lead: claimed._id,
      agency: req.user._id,
      createdBy: req.user._id,
      reason,
      grossRefunded: agency.refund,
      agent: agent.userId,
      agentLost: agent.lost,
      agentHoldCancelled: agent.holdCancelled,
      agentDebt: agent.debt,
      overrideRecipient: override.userId,
      overrideLost: override.lost,
      overrideDebt: override.debt,
    });

    const leadNo = claimed.leadNumber || String(claimed._id);
    const { customerName } = claimed;
    // Money lines are not copied to Coordinators ("all access except payment").
    const rewardNote = (amount) => ({
      title: 'Reward Clawed Back',
      body: `Reward of AED ${amount} for ${customerName} was clawed back. ${reason}`,
      lead: claimed._id,
      noCoordinatorCopy: true,
    });
    if (agent.userId && agent.lost + agent.holdCancelled + agent.debt > 0) {
      await notify([agent.userId], rewardNote(claimed.commission), req.user._id);
    }
    if (override.userId && override.lost + override.debt > 0) {
      await notify([override.userId], rewardNote(claimed.agencyOverrideAmount), req.user._id);
    }
    // The agency's own confirmation: no actor, or createAndEmit would skip the agency itself.
    await notify([req.user._id], {
      title: 'Clawback Done',
      body: agency.refund > 0
        ? `${customerName} — AED ${agency.refund} added to your bucket`
        : `${customerName} — taken off your bill`,
      lead: claimed._id,
      noCoordinatorCopy: true,
    }, null);
    try {
      const agencyName = req.user.name || req.user.email;
      await notify(await getAdminIds(), {
        title: 'Clawback',
        body: `${agencyName} clawed back ${leadNo} (${customerName}). ${reason}`,
        lead: claimed._id,
      }, req.user._id);
    } catch (err) {
      console.error('[clawback] admin notification failed:', err);
    }

    // Accounting record of the refund. The money has already moved and everyone
    // has been told: a failure here is logged for admin, never a failed clawback.
    if (agency.refund > 0) {
      try {
        await createCreditNote({
          agency: req.user._id,
          lead: claimed._id,
          amount: agency.refund,
          reason: `Clawback ${leadNo}: ${reason}`,
          status: 'settled',
          createdBy: req.user._id,
          settledBy: req.user._id,
          settledAt: now,
        });
      } catch (err) {
        console.error(`[clawback] credit note for lead ${claimed._id} (AED ${agency.refund}) not created:`, err);
      }
    }

    const fresh = await Lead.findById(claimed._id).populate(POPULATE_FIELDS);
    // The agency never sees the agent's money (D17): only its own refund.
    res.json({
      lead: fresh,
      clawback: {
        _id: record._id,
        lead: record.lead,
        reason: record.reason,
        grossRefunded: record.grossRefunded,
        createdAt: record.createdAt,
      },
    });
  } catch (err) {
    if (claimed) console.error(`[clawback] lead ${req.params.id} claimed but not finished:`, err);
    res.status(500).json({ message: err.message });
  }
};
