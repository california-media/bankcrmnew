const LoanProduct = require('../models/LoanProduct');
const User = require('../models/User');
const { resolveAgencyId } = require('../middleware/auth.middleware');
const { notifyWebsiteProductsChanged } = require('../utils/publicCardCache');
const productImageHandlers = require('../utils/productImage');
const { withLevelIds } = require('../utils/productLevels');
const { overlayProducts } = require('../services/smallAgency.service');

const POPULATE = [
  { path: 'bank', select: 'name code isActive logo' },
  { path: 'agency', select: 'name email' },
];

// Admin form "Bank Product Info", "Fees & Charges" and "Source" fields, saved as sent.
// They were left out of create/update, so edits to them were silently dropped.
const DETAIL_FIELDS = ['rateMin', 'rateMax', 'rateType', 'tenureMaxMonths', 'maxAmountNum', 'maxAmountNote', 'tags', 'processingFee', 'earlySettlement', 'lateFee', 'disclosedNote', 'source', 'sourceLabel'];
const pickDetails = (body) => {
  const out = {};
  for (const k of DETAIL_FIELDS) if (body[k] !== undefined) out[k] = body[k];
  // rateBasis is a fixed list: an empty pick means "not set", not an invalid value.
  if (body.rateBasis !== undefined) out.rateBasis = body.rateBasis || undefined;
  return out;
};

const images = productImageHandlers(LoanProduct, 'loan-images', POPULATE, 'Loan product not found');
exports.uploadImage = images.uploadImage;
exports.removeImage = images.removeImage;

exports.list = async (req, res) => {
  try {
    const filter = {};
    // Product Admin's per-agency assignment — empty/absent assignedAgencies
    // stays visible to everyone (unchanged default); admin always sees all.
    if (req.user.role !== 'admin') {
      const agencyId = req.user.role === 'employee' ? resolveAgencyId(req.user) : (req.user.role === 'agency' ? req.user._id : req.user.agency);
      filter.$or = [
        { assignedAgencies: { $exists: false } },
        { assignedAgencies: { $size: 0 } },
        ...(agencyId ? [{ assignedAgencies: agencyId }] : []),
      ];
    }
    const loans = await LoanProduct.find(filter).populate(POPULATE).sort({ name: 1 });
    res.json(await overlayProducts(loans, 'loan', req.user));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.create = async (req, res) => {
  try {
    const { name, loanCategory, loanType, salaryTransferRequired, bank, agency, assignedAgencies, commissionBrackets, isActive, agentVisible, sendConsent, websiteVisible, interestRateRange, minSalary, maxLoanAmount, maxTenure, keyNotes, minTurnover, collateralRequired, minPosHistoryMonths } = req.body;
    if (!name || !loanCategory || !bank) {
      return res.status(400).json({ message: 'name, loanCategory, and bank are required' });
    }
    if (agency) {
      const agencyUser = await User.findOne({ _id: agency, role: 'agency' });
      if (!agencyUser) return res.status(400).json({ message: 'Invalid agency' });
    }

    const { benefits, feesEligibility, redirectUrl, redirectActive, referralVisible } = req.body;
    const loan = await LoanProduct.create({ name, loanCategory, loanType: loanType || undefined, salaryTransferRequired: typeof salaryTransferRequired === 'boolean' ? salaryTransferRequired : null, bank, agency: agency || undefined, assignedAgencies: assignedAgencies || [], commissionBrackets: withLevelIds(commissionBrackets || []), benefits: benefits || '', feesEligibility: feesEligibility || '', isActive, agentVisible, sendConsent, websiteVisible, interestRateRange, minSalary, maxLoanAmount, maxTenure, keyNotes, minTurnover, collateralRequired, minPosHistoryMonths, redirectUrl: redirectUrl || '', redirectActive: !!redirectActive, referralVisible: !!referralVisible, ...pickDetails(req.body) });
    notifyWebsiteProductsChanged();
    const populated = await loan.populate(POPULATE);
    res.status(201).json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.update = async (req, res) => {
  try {
    const { name, loanCategory, bank, agency, assignedAgencies, commissionBrackets, isActive, agentVisible, sendConsent, websiteVisible } = req.body;
    const update = {};
    if (name !== undefined) update.name = name;
    if (loanCategory !== undefined) update.loanCategory = loanCategory;
    // Admin "Loan Type" and "Salary Transfer" selects (were sent but never saved). The app's Explore filters
    // loans by them: Islamic (loanType), Salary Transfer (true), Non Salary Transfer (false). null = Varies.
    if (req.body.loanType !== undefined) update.loanType = req.body.loanType || undefined;
    if (req.body.salaryTransferRequired !== undefined) {
      const v = req.body.salaryTransferRequired;
      update.salaryTransferRequired = typeof v === 'boolean' ? v : null;
    }
    if (bank !== undefined) update.bank = bank;
    if (agency !== undefined) {
      const agencyUser = await User.findOne({ _id: agency, role: 'agency' });
      if (!agencyUser) return res.status(400).json({ message: 'Invalid agency' });
      update.agency = agency;
    }
    if (assignedAgencies !== undefined) update.assignedAgencies = assignedAgencies;
    if (commissionBrackets !== undefined) {
      const before = await LoanProduct.findById(req.params.id).select('commissionBrackets').lean();
      update.commissionBrackets = withLevelIds(commissionBrackets, before?.commissionBrackets);
    }
    if (isActive !== undefined) update.isActive = isActive;
    if (agentVisible !== undefined) update.agentVisible = agentVisible;
    if (sendConsent !== undefined) update.sendConsent = sendConsent;
    if (websiteVisible !== undefined) update.websiteVisible = websiteVisible;
    const { interestRateRange, minSalary, maxLoanAmount, maxTenure, keyNotes, minTurnover, collateralRequired, minPosHistoryMonths } = req.body;
    if (interestRateRange !== undefined) update.interestRateRange = interestRateRange;
    if (minSalary !== undefined) update.minSalary = minSalary;
    if (maxLoanAmount !== undefined) update.maxLoanAmount = maxLoanAmount;
    if (maxTenure !== undefined) update.maxTenure = maxTenure;
    if (keyNotes !== undefined) update.keyNotes = keyNotes;
    if (minTurnover !== undefined) update.minTurnover = minTurnover;
    if (collateralRequired !== undefined) update.collateralRequired = collateralRequired;
    if (minPosHistoryMonths !== undefined) update.minPosHistoryMonths = minPosHistoryMonths;
    const { benefits, feesEligibility } = req.body;
    if (benefits !== undefined) update.benefits = benefits;
    if (feesEligibility !== undefined) update.feesEligibility = feesEligibility;
    const { redirectUrl, redirectActive, referralVisible } = req.body;
    if (redirectUrl !== undefined) update.redirectUrl = redirectUrl || '';
    if (redirectActive !== undefined) update.redirectActive = !!redirectActive;
    if (referralVisible !== undefined) update.referralVisible = !!referralVisible;
    Object.assign(update, pickDetails(req.body));

    const loan = await LoanProduct.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true })
      .populate(POPULATE);
    if (!loan) return res.status(404).json({ message: 'Loan product not found' });
    notifyWebsiteProductsChanged();
    res.json(loan);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.remove = async (req, res) => {
  try {
    const loan = await LoanProduct.findByIdAndDelete(req.params.id);
    if (!loan) return res.status(404).json({ message: 'Loan product not found' });
    if (loan.productImage) images.deleteImage(loan.productImage);
    notifyWebsiteProductsChanged();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
