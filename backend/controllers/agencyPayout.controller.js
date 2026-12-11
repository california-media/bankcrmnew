const Lead = require('../models/Lead');
const AgencyPayout = require('../models/AgencyPayout');
const BucketRequest = require('../models/BucketRequest');
const User = require('../models/User');
const { createAndEmit, getAdminIds } = require('../utils/notify');
const { getFilename } = require('../middleware/upload.middleware');
const { resolveAgencyId } = require('../middleware/auth.middleware');
const { creditWallet, clawbackDebtNote, NOT_ENOUGH_IN_WALLET } = require('../services/clawback.service');

const aed = (n) => `AED ${Number(n).toLocaleString()}`;

exports.getPending = async (req, res) => {
  try {
    const leads = await Lead.find({
      agency: resolveAgencyId(req.user),
      status: 'disbursed',
      agencyPaymentStatus: { $in: ['pending', 'agency_paid'] },
    })
      .populate('bank', 'name')
      .populate('cardProduct', 'name cardType')
      .populate('loanProduct', 'name loanCategory')
      .populate('accountProduct', 'name accountCategory')
      .populate('agent', 'name email')
      .sort({ createdAt: -1 });
    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getHistory = async (req, res) => {
  try {
    const payouts = await AgencyPayout.find({ agency: resolveAgencyId(req.user) })
      .populate('leads', 'leadNumber customerName grossCommission')
      .sort({ createdAt: -1 });
    res.json(payouts);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getBucket = async (req, res) => {
  try {
    const agency = await User.findById(resolveAgencyId(req.user)).select('bucketBalance');
    res.json({ bucketBalance: agency.bucketBalance || 0 });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.addToWallet = async (req, res) => {
  try {
    const { amount, note } = req.body;
    const receiptFile = req.file ? getFilename(req.file) : undefined;
    if (!amount || Number(amount) <= 0)
      return res.status(400).json({ message: 'Valid amount required' });

    const request = await BucketRequest.create({
      agency: resolveAgencyId(req.user),
      amount: Number(amount),
      note: note || undefined,
      receiptFile,
    });

    try {
      const agency = await User.findById(resolveAgencyId(req.user)).select('name email');
      const adminIds = await getAdminIds();
      await createAndEmit(
        adminIds,
        {
          type: 'bucket_request',
          title: 'Bucket Top-Up Request',
          body: `${agency.name || agency.email} requested AED ${Number(amount).toLocaleString()} wallet top-up`,
        },
        req.user._id,
      );
    } catch (_) {}

    res.status(201).json({ request, message: 'Request submitted — pending admin approval' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getMyBucketRequests = async (req, res) => {
  try {
    const requests = await BucketRequest.find({ agency: resolveAgencyId(req.user) })
      .sort({ createdAt: -1 });
    res.json(requests);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.adminGetBucketRequests = async (req, res) => {
  try {
    const { status } = req.query;
    const filter = status ? { status } : {};
    const requests = await BucketRequest.find(filter)
      .populate('agency', 'name email')
      .populate('reviewedBy', 'name email')
      .sort({ createdAt: -1 });
    res.json(requests);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.approveBucketRequest = async (req, res) => {
  try {
    // Approved with a conditional update (still pending): of two approvals at
    // once only one matches, so the wallet is credited once.
    const reviewedAt = new Date();
    const request = await BucketRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'approved', reviewedBy: req.user._id, reviewedAt } },
      { returnDocument: 'after' },
    ).populate('agency', 'name email');
    if (!request) {
      const found = await BucketRequest.exists({ _id: req.params.id });
      return found
        ? res.status(400).json({ message: 'Already reviewed' })
        : res.status(404).json({ message: 'Request not found' });
    }

    // Admin confirmed this money: what the agency owes from clawbacks is repaid
    // first; only the rest is added. Agency gone (nothing written) → back to pending.
    const credited = request.agency ? await creditWallet(request.agency._id, request.amount) : null;
    if (!credited) {
      await BucketRequest.updateOne(
        { _id: request._id, status: 'approved', reviewedAt },
        { $set: { status: 'pending' }, $unset: { reviewedBy: 1, reviewedAt: 1 } },
      );
      return res.status(404).json({ message: 'Agency not found' });
    }
    const { repaid, added } = credited;
    if (repaid > 0) {
      request.clawbackRepaid = repaid;
      request.walletNote = clawbackDebtNote(repaid);
      await BucketRequest.updateOne(
        { _id: request._id },
        { $set: { clawbackRepaid: request.clawbackRepaid, walletNote: request.walletNote } },
      );
    }

    let body = `${aed(request.amount)} added to your wallet`;
    if (repaid > 0 && added > 0) body = `${aed(added)} added to your wallet — ${clawbackDebtNote(repaid)}`;
    else if (repaid > 0) body = `${aed(request.amount)} top-up used for clawback debt`;
    try {
      await createAndEmit(
        [String(request.agency._id)],
        {
          type: 'bucket_request',
          title: 'Wallet Top-Up Approved',
          body,
          // Wallet money and clawback debt: no Coordinator copy.
          noCoordinatorCopy: true,
        },
        req.user._id,
      );
    } catch (_) {}

    res.json({ message: 'Approved', request });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.rejectBucketRequest = async (req, res) => {
  try {
    const { reason } = req.body;
    // Rejected with a conditional update (still pending), like approve: of two
    // reviews at once only one matches, the other gets "Already reviewed".
    const request = await BucketRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'rejected', reviewedBy: req.user._id, reviewedAt: new Date(), ...(reason ? { rejectionReason: reason } : {}) } },
      { returnDocument: 'after' },
    ).populate('agency', 'name email');
    if (!request) {
      const found = await BucketRequest.exists({ _id: req.params.id });
      return found
        ? res.status(400).json({ message: 'Already reviewed' })
        : res.status(404).json({ message: 'Request not found' });
    }

    try {
      await createAndEmit(
        [String(request.agency._id)],
        {
          type: 'bucket_request',
          title: 'Wallet Top-Up Rejected',
          body: `AED ${Number(request.amount).toLocaleString()} request rejected${reason ? ` — ${reason}` : ''}`,
          // Wallet money: no Coordinator copy.
          noCoordinatorCopy: true,
        },
        req.user._id,
      );
    } catch (_) {}

    res.json({ message: 'Rejected', request });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.submitPayout = async (req, res) => {
  try {
    const rawIds = req.body.leadIds;
    const leadIds = Array.isArray(rawIds) ? rawIds : JSON.parse(rawIds || '[]');
    const { amountPaid, bucketUsedAmount, receiptNote } = req.body;
    const receiptFile = req.file ? getFilename(req.file) : undefined;

    if (!Array.isArray(leadIds) || !leadIds.length)
      return res.status(400).json({ message: 'Select at least one lead' });
    if (Number(amountPaid) < 0)
      return res.status(400).json({ message: 'Valid amount required' });

    const agencyId = resolveAgencyId(req.user);
    const leads = await Lead.find({
      _id: { $in: leadIds },
      agency: agencyId,
      agencyPaymentStatus: { $in: ['pending', 'agency_paid'] },
      clawedBackAt: null,
    });

    if (leads.length !== leadIds.length)
      return res.status(400).json({ message: 'Some leads not found or already confirmed received' });

    const totalSelected = leads.reduce((sum, l) => sum + (l.grossCommission || 0), 0);

    const agency = await User.findById(agencyId);
    const bucketAvailable = agency.bucketBalance || 0;
    const bucketUsed = Math.max(0, Math.min(Number(bucketUsedAmount) || 0, bucketAvailable));
    const effectiveTotal = Number(amountPaid) + bucketUsed;

    if (effectiveTotal < totalSelected) {
      return res.status(400).json({
        message: `Insufficient payment. Required AED ${totalSelected.toLocaleString()}, effective AED ${effectiveTotal.toLocaleString()}.`,
      });
    }

    // Bucket-only payment → auto-mark received (no admin confirmation needed)
    const isBucketOnly = Number(amountPaid) === 0 && bucketUsed >= totalSelected;
    const newStatus = isBucketOnly ? 'received' : 'agency_paid';

    // The bucket used goes out first, only while the wallet still holds it
    // (conditional $inc, never below 0; the check above used the read): not
    // enough → 400, nothing else moves. $inc, not read-then-save: a clawback
    // refund ($inc) that lands meanwhile is kept.
    if (bucketUsed > 0 && !(await creditWallet(agencyId, 0, { debit: bucketUsed }))) {
      return res.status(400).json({ message: NOT_ENOUGH_IN_WALLET });
    }
    // Puts the bucket used back (a write failed / nothing was paid): its own money, a plain credit.
    const giveBack = () => (bucketUsed > 0 ? creditWallet(agencyId, bucketUsed, { repayDebt: false }) : null);

    // Never marks a clawed-back lead paid (a clawback can land between the read and this write).
    let marked;
    try {
      marked = await Lead.updateMany(
        { _id: { $in: leadIds }, clawedBackAt: null },
        {
          agencyPaymentStatus: newStatus,
          agencyPaymentNote: receiptNote || undefined,
          ...(isBucketOnly ? { agencyPaymentReceivedAt: new Date() } : {}),
        }
      );
    } catch (err) {
      await giveBack();
      throw err;
    }
    // A lead clawed back meanwhile is not charged: what was sent for it goes
    // to the bucket with the overage. All of them clawed back → the bucket used
    // goes back, nothing else is written.
    let paidLeads = leads;
    if ((marked?.matchedCount ?? leads.length) < leads.length) {
      const clawed = await Lead.find({ _id: { $in: leadIds }, clawedBackAt: { $ne: null } }).select('_id').lean();
      const gone = new Set(clawed.map((l) => String(l._id)));
      paidLeads = leads.filter((l) => !gone.has(String(l._id)));
    }
    if (!paidLeads.length) {
      await giveBack();
      return res.status(400).json({ message: 'These leads were clawed back meanwhile — nothing was paid' });
    }
    const paidIds = paidLeads.map((l) => l._id);
    const charged = paidLeads.reduce((sum, l) => sum + (l.grossCommission || 0), 0);
    const overage = effectiveTotal - charged;

    // If auto-received, flip commissionStatus to payable so agent payout queue updates
    if (isBucketOnly) {
      await Lead.updateMany(
        { _id: { $in: paidIds }, clawedBackAt: null, commissionStatus: { $in: ['pending', 'none'] }, commission: { $gt: 0 } },
        { commissionStatus: 'payable' }
      );
    }

    // The overage goes into the bucket ($inc) as a plain credit: it comes from
    // the amount the agency typed, which admin has not confirmed, so it never
    // repays clawback debt (only admin-approved top-ups and refunds do).
    const wallet = await creditWallet(agencyId, overage, { repayDebt: false });

    const payout = await AgencyPayout.create({
      agency: agencyId,
      leads: paidIds,
      totalSelected: charged,
      amountPaid: Number(amountPaid),
      bucketUsed,
      bucketAdded: wallet?.added || 0,
      receiptNote,
      receiptFile,
    });

    try {
      const adminIds = await getAdminIds();
      if (isBucketOnly) {
        // Notify admin that bucket payment auto-cleared
        await createAndEmit(
          adminIds,
          {
            type: 'agency_payout_submitted',
            title: 'Agency Paid via Bucket',
            body: `${agency.name || agency.email} settled ${paidLeads.length} lead(s) (${`AED ${charged.toLocaleString()}`}) via bucket — auto marked received`,
          },
          req.user._id,
        );
        // Notify agency + agents that commission is now payable
        const fullLeads = await Lead.find({ _id: { $in: paidIds }, clawedBackAt: null })
          .select('customerName agency agent commission').lean();
        await Promise.all(
          fullLeads.map((l) =>
            createAndEmit(
              [String(l.agency), String(l.agent)],
              {
                type: 'commission_payable',
                title: 'Commission Ready',
                body: `${l.customerName} — AED ${Number(l.commission || 0).toLocaleString()} now payable`,
                lead: l._id,
                // The agent's money: no Coordinator copy.
                noCoordinatorCopy: true,
              },
              req.user._id,
            )
          )
        );
      } else {
        await createAndEmit(
          adminIds,
          {
            type: 'agency_payout_submitted',
            title: 'Agency Payout Submitted',
            body: `${agency.name || agency.email} submitted payout of AED ${Number(amountPaid).toLocaleString()} for ${paidLeads.length} lead(s)`,
          },
          req.user._id,
        );
      }
    } catch (_) {}

    res.status(201).json({ payout, bucketBalance: wallet?.bucketBalance });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
