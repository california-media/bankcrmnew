const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const CardProduct = require('../models/CardProduct');
const Clawback = require('../models/Clawback');
const CreditNote = require('../models/CreditNote');
const { createAndEmit, getAdminIds } = require('../utils/notify');
const {
  clawbackWindow, planClawback, isClawedBack, AWAITING_CONFIRMATION_MESSAGE,
  paidInvoiceLeadIds, creditWallet, takeFromWallet,
} = require('../services/clawback.service');
const { takeBackSlabExtra } = require('../services/slabBonus.service');
const { POPULATE_FIELDS, leadLinkFor } = require('./lead.controller');
const { removeClawedBackLead } = require('./invoice.controller');
const { resolveAgencyId } = require('../middleware/auth.middleware');

const REASON_MAX = 300;
const ALREADY = 'This lead was already clawed back';

const notify = async (recipients, data, actorId) => {
  try {
    await createAndEmit(recipients, { type: 'reward_clawed_back', ...data }, actorId);
  } catch (err) {
    console.error(`[clawback] notification "${data.title}" failed:`, err);
  }
};

// What an agency owed on a clawback and what its wallet covered, for its note.
const walletDebtText = (owes, fromWallet) => {
  const still = owes - fromWallet;
  if (!still) return `you owed AED ${owes}; AED ${fromWallet} was taken from your wallet to cover it`;
  const taken = fromWallet > 0 ? `AED ${fromWallet} was taken from your wallet; ` : '';
  return `${taken}you owe AED ${still}; it will be taken from your wallet as money comes in`;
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
 * they were paid. A lead on a paid invoice counts as paid by the agency (and as
 * admin's confirmation: agency_paid does not block it). The refund first repays
 * what the agency already owed from earlier clawbacks; what the agency owes on
 * this lead is taken from its wallet now, the rest is its clawbackDue. A
 * referral agency that owes its override back: same, from its own wallet.
 * Runs once per lead (atomic claim on clawedBackAt). The lead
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
    // Admin marked an invoice (of this agency) holding the lead paid (bank
    // transfer): admin confirmed the agency's payment, so agency_paid does not
    // block it. This read only decides that guard; the plan uses a fresh read
    // after the claim (an invoice marked paid meanwhile still counts).
    const invoicePaid = (await paidInvoiceLeadIds([lead._id], req.user._id)).has(String(lead._id));

    const now = new Date();
    const win = clawbackWindow(lead, card, now, { invoicePaid });
    if (!win.allowed) {
      return res.status(isClawedBack(lead) ? 409 : 400).json({ message: win.reason });
    }

    // Claim: only one request can set clawedBackAt (a double tap gets 409).
    // Returns the lead as it was at the claim, so the plan uses current money fields.
    // A payment the agency sent meanwhile (awaiting admin) blocks it like the
    // window does, unless the lead is on a paid invoice.
    const claimFilter = { _id: lead._id, clawedBackAt: null };
    if (!invoicePaid) claimFilter.agencyPaymentStatus = { $ne: 'agency_paid' };
    claimed = await Lead.findOneAndUpdate(
      claimFilter,
      { $set: { clawedBackAt: now, clawbackReason: reason, clawedBackBy: req.user._id } },
      { timestamps: false },
    );
    if (!claimed) {
      const awaiting = !invoicePaid
        && await Lead.exists({ _id: lead._id, clawedBackAt: null, agencyPaymentStatus: 'agency_paid' });
      return awaiting
        ? res.status(400).json({ message: AWAITING_CONFIRMATION_MESSAGE })
        : res.status(409).json({ message: ALREADY });
    }

    // Paid invoices again, now that the lead is ours: the plan uses what is true
    // at the claim (paid for it → refund). Nothing has moved yet, so a failed
    // read gives the claim back and the agency can try again.
    let paidAtClaim;
    try {
      paidAtClaim = (await paidInvoiceLeadIds([claimed._id], req.user._id)).has(String(claimed._id));
    } catch (err) {
      await Lead.updateOne(
        { _id: claimed._id, clawedBackAt: now },
        { $set: { clawedBackAt: null }, $unset: { clawbackReason: 1, clawedBackBy: 1 } },
        { timestamps: false },
      );
      claimed = null;
      throw err;
    }

    const plan = planClawback(claimed, { clawingAgencyId: req.user._id, invoicePaid: paidAtClaim });
    const { agent, override, agency } = plan;

    const money = { commissionStatus: 'clawed_back', agencyPaymentStatus: agency.paymentStatus };
    // A hold not released is cancelled (agentHoldCancelled); a released one was
    // paid and stays on the lead as history.
    if (!claimed.holdReleased) money.holdAmount = 0;
    if (['pending', 'paid'].includes(claimed.agencyOverrideStatus)) money.agencyOverrideStatus = 'clawed_back';
    await Lead.updateOne({ _id: claimed._id }, { $set: money }, { timestamps: false });

    // The agent's and the override recipient's debts (the agency's own part,
    // when it is one of them, is agency.owes below).
    const clawingId = String(req.user._id);
    if (agent.userId && agent.debt > 0 && agent.userId !== clawingId) {
      await User.updateOne({ _id: agent.userId }, { $inc: { clawbackDue: agent.debt } });
    }
    // A referral AGENCY's debt comes out of its wallet now like the clawing
    // agency's (never below 0), the rest is its clawbackDue (its next wallet
    // credits repay it first). A super agent / agent: all of it is clawbackDue,
    // repaid from their next payouts.
    let referralAgencyOwes = false;
    let overrideFromWallet = 0;
    if (override.userId && override.debt > 0 && override.userId !== clawingId) {
      const recipient = await User.findById(override.userId).select('role').lean();
      referralAgencyOwes = recipient?.role === 'agency';
      if (referralAgencyOwes) overrideFromWallet = await takeFromWallet(override.userId, override.debt);
      const overrideStillOwes = override.debt - overrideFromWallet;
      if (overrideStillOwes > 0) {
        await User.updateOne({ _id: override.userId }, { $inc: { clawbackDue: overrideStillOwes } });
      }
    }
    // Its extra in a monthly bonus that was already paid. A failure here is no
    // failed clawback: opening the bonus list takes back what is still missing.
    let slabExtra = 0;
    if (claimed.smallAgency) {
      try {
        slabExtra = await takeBackSlabExtra(claimed._id);
      } catch (err) {
        console.error(`[clawback] slab extra of lead ${claimed._id} not taken back yet:`, err);
      }
    }
    // The refund is a wallet credit: what the agency already owed is repaid first
    // (refunded.repaid, recorded as agencyRefundToDebt).
    const refunded = agency.refund > 0 ? await creditWallet(req.user._id, agency.refund) : { repaid: 0, added: 0 };
    if (!refunded) throw new Error(`refund of AED ${agency.refund} not credited: agency ${req.user._id} not found`);
    // What the agency owes on this lead comes out of its wallet now (never below
    // 0); the rest is its debt, repaid by its next wallet credits.
    const fromWallet = agency.owes > 0 ? await takeFromWallet(req.user._id, agency.owes) : 0;
    const stillOwes = agency.owes - fromWallet;
    if (stillOwes > 0) {
      await User.updateOne({ _id: req.user._id }, { $inc: { clawbackDue: stillOwes } });
    }

    const record = await Clawback.create({
      lead: claimed._id,
      agency: req.user._id,
      createdBy: req.user._id,
      reason,
      grossRefunded: agency.refund,
      agencyRefundToDebt: refunded.repaid,
      agencyPaid: agency.paymentStatus === 'refunded',
      agencyNetted: agency.netted,
      agencyTakenFromWallet: fromWallet,
      agent: agent.userId,
      agentLost: agent.lost,
      agentHoldCancelled: agent.holdCancelled,
      agentDebt: agent.debt,
      overrideRecipient: override.userId,
      overrideLost: override.lost,
      overrideDebt: override.debt,
      overrideTakenFromWallet: overrideFromWallet,
    });

    const leadNo = claimed.leadNumber || String(claimed._id);
    const { customerName } = claimed;
    // Money lines are not copied to Coordinators ("all access except payment").
    // The lead link only for someone who can open the lead (not a referral
    // agency earning the override on another agency's lead).
    const rewardNote = (amount, recipientId) => ({
      title: 'Reward Clawed Back',
      body: `Reward of AED ${amount} for ${customerName} was clawed back. ${reason}`,
      lead: leadLinkFor(claimed, recipientId),
      noCoordinatorCopy: true,
    });
    if (agent.userId && agent.lost + agent.holdCancelled + agent.debt > 0) {
      await notify([agent.userId], rewardNote(claimed.commission, agent.userId), req.user._id);
    }
    if (override.userId && override.lost + override.debt > 0) {
      const note = rewardNote(claimed.agencyOverrideAmount, override.userId);
      // A referral agency: what came out of its wallet / what it still owes.
      if (referralAgencyOwes) {
        note.body = `Reward of AED ${claimed.agencyOverrideAmount} for ${customerName} was clawed back — ${walletDebtText(override.debt, overrideFromWallet)}. ${reason}`;
      }
      await notify([override.userId], note, req.user._id);
    }
    if (slabExtra > 0) {
      const note = rewardNote(slabExtra, String(claimed.smallAgency));
      note.title = 'Monthly Bonus Clawed Back';
      note.body = `AED ${slabExtra} of a monthly bonus for ${customerName} was clawed back. ${reason}`;
      await notify([claimed.smallAgency], note, req.user._id);
    }
    // What the agency itself still owes: its own reward (its own lead) or the
    // override it was paid, past what its refund covered. The notes above skip
    // it (it is the actor), so this one says it.
    let doneBody;
    if (agency.refund > 0 && !refunded.repaid) doneBody = `${customerName} — AED ${agency.refund} added to your wallet`;
    else if (agency.refund > 0 && refunded.added > 0) {
      doneBody = `${customerName} — AED ${refunded.added} added to your wallet, AED ${refunded.repaid} used for clawback debt`;
    } else if (agency.refund > 0) doneBody = `${customerName} — your AED ${agency.refund} refund was used for clawback debt`;
    else if (agency.paymentStatus === 'cancelled') doneBody = `${customerName} — taken off your bill`;
    else doneBody = `${customerName} — clawed back, your reward on it was taken from the refund`;
    if (agency.owes > 0) doneBody += ` — ${walletDebtText(agency.owes, fromWallet)}`;
    // The agency's own confirmation: no actor, or createAndEmit would skip the agency itself.
    await notify([req.user._id], {
      title: 'Clawback Done',
      body: doneBody,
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

    // The lead leaves any invoice not paid yet (paid ones stay: the credit note
    // records the refund). Same rule: logged for admin, never a failed clawback.
    try {
      await removeClawedBackLead(claimed);
    } catch (err) {
      console.error(`[clawback] lead ${claimed._id} not removed from its unpaid invoices:`, err);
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

const amount = (n) => Number(n) || 0;
const NAMES = 'name companyName isSuperAgent isSmallAgency';
// A small agency is shown by its company.
const named = (u) => (u ? {
  _id: u._id, name: u.name,
  ...(u.isSuperAgent ? { companyName: u.companyName, isSuperAgent: true, isSmallAgency: !!u.isSmallAgency } : {}),
} : null);
const leadRef = (l) => (l ? { _id: l._id, leadNumber: l.leadNumber, customerName: l.customerName } : null);
const refId = (x) => (x ? String(x._id || x) : null);
// The clawing agency's own money on the record (fine for D17). A record written
// before agencyPaid existed: a refund means the agency had paid.
const agencyMoney = (c) => ({
  agencyPaid: typeof c.agencyPaid === 'boolean' ? c.agencyPaid : amount(c.grossRefunded) > 0,
  agencyNetted: amount(c.agencyNetted),
  agencyTakenFromWallet: amount(c.agencyTakenFromWallet),
  agencyRefundToDebt: amount(c.agencyRefundToDebt),
});
// Another agency's clawback, seen by the agency that got the referral reward
// (override) on it: only that agency's own part. No lead _id (it cannot open
// another agency's lead), no agent money, no refund of the clawing agency (D17).
const referralRow = (c) => ({
  _id: c._id,
  createdAt: c.createdAt,
  kind: 'referral',
  reason: c.reason,
  lead: c.lead ? { leadNumber: c.lead.leadNumber, customerName: c.lead.customerName } : null,
  referralLost: amount(c.overrideLost),
  referralOwed: amount(c.overrideDebt),
  referralTakenFromWallet: amount(c.overrideTakenFromWallet),
});

/**
 * GET /api/clawbacks  (admin, agency owner, agency Account Access employee)
 * Every clawback, newest first.
 * - admin:  { clawbacks: [{ _id, createdAt, kind: 'own', reason, lead, agency, agent, overrideRecipient,
 *             grossRefunded, agencyPaid, agencyNetted, agencyTakenFromWallet, agencyRefundToDebt,
 *             agentLost, agentHoldCancelled, agentDebt,
 *             overrideLost, overrideDebt, overrideTakenFromWallet }],
 *             stillOwed: { total, people } }  (stillOwed = everyone's clawbackDue today)
 *           overrideTakenFromWallet = what of overrideDebt a referral agency's wallet
 *           covered at the clawback (admin only: other parties' money, D17).
 * - agency: { clawbacks: [row], owed }, rows of two kinds:
 *           kind 'own' (its own clawbacks): { _id, createdAt, kind, reason, lead, agent: { name },
 *             grossRefunded, agencyPaid, agencyNetted, agencyTakenFromWallet, agencyRefundToDebt }
 *             only its own money (D17: never the agent's money): agencyPaid = it had paid
 *             for the lead; agencyNetted = kept from its refund to cover a reward it had
 *             received itself; agencyTakenFromWallet = what it still owed on the lead,
 *             taken from its wallet at the clawback; agencyRefundToDebt = the part of its
 *             refund that repaid what it already owed from earlier clawbacks.
 *           kind 'referral' (another agency's clawback of a lead it got the referral
 *             reward on): { _id, createdAt, kind, reason, lead: { leadNumber, customerName },
 *             referralLost, referralOwed, referralTakenFromWallet } — referralLost = the
 *             pending reward it will not get; referralOwed = the paid reward it owes back
 *             (all of it); referralTakenFromWallet = what of that came out of its wallet.
 *             Nothing else of that clawback (no agent money, no refund of the other agency).
 *           owed = the agency's own clawbackDue (its own money, not an agent's).
 *           An Account Access employee sees its agency's list (same as agency payouts).
 */
exports.list = async (req, res) => {
  try {
    const isAgency = req.user.role !== 'admin';
    const agencyId = isAgency ? resolveAgencyId(req.user) : null;
    // An agency: its own clawbacks and those where it got the referral reward.
    const filter = isAgency ? { $or: [{ agency: agencyId }, { overrideRecipient: agencyId }] } : {};
    const records = await Clawback.find(filter)
      .sort({ createdAt: -1 })
      .populate('lead', 'leadNumber customerName')
      .populate('agency', 'name')
      .populate('agent', NAMES)
      .populate('overrideRecipient', NAMES)
      .lean();

    if (isAgency) {
      // Matched by overrideRecipient, not by agency: another agency's clawback.
      const isReferral = (c) => refId(c.overrideRecipient) === String(agencyId) && refId(c.agency) !== String(agencyId);
      const own = await User.findById(agencyId).select('clawbackDue').lean();
      return res.json({
        owed: amount(own?.clawbackDue),
        clawbacks: records.map((c) => (isReferral(c) ? referralRow(c) : {
          _id: c._id,
          createdAt: c.createdAt,
          kind: 'own',
          reason: c.reason,
          lead: leadRef(c.lead),
          agent: c.agent ? { name: c.agent.name } : null,
          grossRefunded: amount(c.grossRefunded),
          ...agencyMoney(c),
        })),
      });
    }

    const owing = await User.find({ clawbackDue: { $gt: 0 } }).select('clawbackDue').lean();
    res.json({
      clawbacks: records.map((c) => ({
        _id: c._id,
        createdAt: c.createdAt,
        kind: 'own',
        reason: c.reason,
        lead: leadRef(c.lead),
        agency: named(c.agency),
        agent: named(c.agent),
        overrideRecipient: named(c.overrideRecipient),
        grossRefunded: amount(c.grossRefunded),
        ...agencyMoney(c),
        agentLost: amount(c.agentLost),
        agentHoldCancelled: amount(c.agentHoldCancelled),
        agentDebt: amount(c.agentDebt),
        overrideLost: amount(c.overrideLost),
        overrideDebt: amount(c.overrideDebt),
        overrideTakenFromWallet: amount(c.overrideTakenFromWallet),
      })),
      stillOwed: {
        total: owing.reduce((sum, u) => sum + amount(u.clawbackDue), 0),
        people: owing.length,
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
