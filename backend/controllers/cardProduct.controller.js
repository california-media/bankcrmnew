const CardProduct = require('../models/CardProduct');
const User = require('../models/User');
const { getFilename, deleteFromS3 } = require('../middleware/upload.middleware');
const { resolveAgencyId } = require('../middleware/auth.middleware');
const { clearPublicCardCache, notifyWebsiteProductsChanged } = require('../utils/publicCardCache');
const { cleanCardTypes } = require('./cardType.controller');
const { withLevelIds } = require('../utils/productLevels');
const { overlayProducts } = require('../services/smallAgency.service');

const POPULATE = [
  { path: 'bank', select: 'name code isActive logo' },
  { path: 'agency', select: 'name email' },
  { path: 'cashbackCategories.category', select: 'name' },
];

const deleteCardImage = (filename) => deleteFromS3('card-images', filename);

const parseJsonField = (raw) => {
  if (!raw) return [];
  if (typeof raw === 'string') return JSON.parse(raw);
  return raw;
};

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
    const cards = await CardProduct.find(filter).populate(POPULATE).sort({ name: 1 });
    res.json(await overlayProducts(cards, 'credit_card', req.user));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.create = async (req, res) => {
  try {
    const { name, bank, agency, isActive, agentVisible, sendConsent, websiteVisible } = req.body;
    if (!name || !bank) {
      if (req.file) deleteCardImage(getFilename(req.file));
      return res.status(400).json({ message: 'name and bank are required' });
    }
    // Older admin page sends a single cardType
    const types = await cleanCardTypes(req.body.cardTypes !== undefined ? req.body.cardTypes : req.body.cardType);
    if (types.error) {
      if (req.file) deleteCardImage(getFilename(req.file));
      return res.status(400).json({ message: types.error });
    }
    if (agency) {
      const agencyUser = await User.findOne({ _id: agency, role: 'agency' });
      if (!agencyUser) {
        if (req.file) deleteCardImage(getFilename(req.file));
        return res.status(400).json({ message: 'Invalid agency' });
      }
    }

    const commissionBrackets = withLevelIds(parseJsonField(req.body.commissionBrackets));
    const cashbackCategories = parseJsonField(req.body.cashbackCategories);
    const rewardBadges = parseJsonField(req.body.rewardBadges);
    const benefits = req.body.benefits || '';
    const feesEligibility = req.body.feesEligibility || '';
    const keyFeatures = req.body.keyFeatures || '';
    const additionalBenefits = req.body.additionalBenefits || '';
    const clawbackMonths = req.body.clawbackMonths ? Number(req.body.clawbackMonths) : 0;
    const clawbackDays = req.body.clawbackDays ? Number(req.body.clawbackDays) : 0;
    const redirectUrl    = req.body.redirectUrl || '';
    const redirectActive = req.body.redirectActive === 'true' || req.body.redirectActive === true;
    const referralVisible = req.body.referralVisible === 'true' || req.body.referralVisible === true;
    const rate           = req.body.rate || '';
    const feeTooltip     = req.body.feeTooltip || '';
    const rateTooltip    = req.body.rateTooltip || '';
    const salaryTooltip  = req.body.salaryTooltip || '';
    const transferTooltip = req.body.transferTooltip || '';
    const salaryTransfer = req.body.salaryTransfer || '';
    const feeNotes       = parseJsonField(req.body.feeNotes).filter(Boolean);
    const card = await CardProduct.create({
      name,
      cardTypes: types.cardTypes,
      cardType: types.cardTypes[0],
      bank,
      agency: agency || undefined,
      assignedAgencies: parseJsonField(req.body.assignedAgencies),
      commissionBrackets,
      cashbackCategories,
      rewardBadges,
      benefits,
      feesEligibility,
      keyFeatures,
      additionalBenefits,
      rate,
      feeTooltip,
      rateTooltip,
      salaryTooltip,
      transferTooltip,
      salaryTransfer,
      feeNotes,
      clawbackMonths,
      clawbackDays,
      isActive: isActive === undefined ? true : isActive !== 'false' && isActive !== false,
      agentVisible: agentVisible === undefined ? true : agentVisible !== 'false' && agentVisible !== false,
      sendConsent: sendConsent === undefined ? true : sendConsent !== 'false' && sendConsent !== false,
      websiteVisible: websiteVisible === undefined ? true : websiteVisible !== 'false' && websiteVisible !== false,
      cardImage: req.file ? getFilename(req.file) : undefined,
      redirectUrl,
      redirectActive,
      referralVisible,
    });
    clearPublicCardCache();
    notifyWebsiteProductsChanged();
    const populated = await card.populate(POPULATE);
    res.status(201).json(populated);
  } catch (err) {
    if (req.file) deleteCardImage(getFilename(req.file));
    res.status(500).json({ message: err.message });
  }
};

exports.update = async (req, res) => {
  try {
    const { name, bank, agency, isActive, agentVisible, sendConsent, websiteVisible } = req.body;
    const update = {};
    if (name !== undefined) update.name = name;
    if (req.body.cardTypes !== undefined || req.body.cardType !== undefined) {
      let rawTypes = req.body.cardTypes;
      if (rawTypes === undefined) {
        // Older admin page sends a single cardType: it replaces the main type, the card's other types stay
        const current = await CardProduct.findById(req.params.id).select('cardTypes').lean();
        const extras = (current?.cardTypes || []).slice(1).filter((t) => t && t !== req.body.cardType);
        rawTypes = [req.body.cardType, ...extras];
      }
      const types = await cleanCardTypes(rawTypes);
      if (types.error) {
        if (req.file) deleteCardImage(getFilename(req.file));
        return res.status(400).json({ message: types.error });
      }
      update.cardTypes = types.cardTypes;
      update.cardType = types.cardTypes[0];
    }
    if (bank !== undefined) update.bank = bank;
    if (agency !== undefined) {
      const agencyUser = await User.findOne({ _id: agency, role: 'agency' });
      if (!agencyUser) {
        if (req.file) deleteCardImage(getFilename(req.file));
        return res.status(400).json({ message: 'Invalid agency' });
      }
      update.agency = agency;
    }
    if (req.body.assignedAgencies !== undefined) {
      update.assignedAgencies = parseJsonField(req.body.assignedAgencies);
    }
    if (req.body.commissionBrackets !== undefined) {
      const before = await CardProduct.findById(req.params.id).select('commissionBrackets').lean();
      update.commissionBrackets = withLevelIds(parseJsonField(req.body.commissionBrackets), before?.commissionBrackets);
    }
    if (req.body.cashbackCategories !== undefined) {
      update.cashbackCategories = parseJsonField(req.body.cashbackCategories);
    }
    if (req.body.rewardBadges !== undefined) {
      update.rewardBadges = parseJsonField(req.body.rewardBadges);
    }
    if (req.body.benefits !== undefined) update.benefits = req.body.benefits || '';
    if (req.body.feesEligibility !== undefined) update.feesEligibility = req.body.feesEligibility || '';
    if (req.body.keyFeatures !== undefined) update.keyFeatures = req.body.keyFeatures || '';
    if (req.body.additionalBenefits !== undefined) update.additionalBenefits = req.body.additionalBenefits || '';
    if (req.body.clawbackMonths !== undefined) update.clawbackMonths = Number(req.body.clawbackMonths) || 0;
    if (req.body.clawbackDays !== undefined) update.clawbackDays = Number(req.body.clawbackDays) || 0;
    if (isActive !== undefined) update.isActive = isActive !== 'false' && isActive !== false;
    if (agentVisible !== undefined) update.agentVisible = agentVisible !== 'false' && agentVisible !== false;
    if (sendConsent !== undefined) update.sendConsent = sendConsent !== 'false' && sendConsent !== false;
    if (websiteVisible !== undefined) update.websiteVisible = websiteVisible !== 'false' && websiteVisible !== false;
    if (req.body.redirectUrl !== undefined) update.redirectUrl = req.body.redirectUrl || '';
    if (req.body.redirectActive !== undefined) update.redirectActive = req.body.redirectActive === 'true' || req.body.redirectActive === true;
    if (req.body.referralVisible !== undefined) update.referralVisible = req.body.referralVisible === 'true' || req.body.referralVisible === true;
    if (req.body.rate !== undefined) update.rate = req.body.rate || '';
    if (req.body.feeTooltip !== undefined) update.feeTooltip = req.body.feeTooltip || '';
    if (req.body.rateTooltip !== undefined) update.rateTooltip = req.body.rateTooltip || '';
    if (req.body.salaryTooltip !== undefined) update.salaryTooltip = req.body.salaryTooltip || '';
    if (req.body.transferTooltip !== undefined) update.transferTooltip = req.body.transferTooltip || '';
    if (req.body.salaryTransfer !== undefined) update.salaryTransfer = req.body.salaryTransfer || '';
    if (req.body.feeNotes !== undefined) update.feeNotes = parseJsonField(req.body.feeNotes).filter(Boolean);

    if (req.file) {
      const existing = await CardProduct.findById(req.params.id, 'cardImage');
      if (existing?.cardImage) deleteCardImage(existing.cardImage);
      update.cardImage = getFilename(req.file);
    }

    const card = await CardProduct.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true })
      .populate(POPULATE);
    if (!card) {
      if (req.file) deleteCardImage(getFilename(req.file));
      return res.status(404).json({ message: 'Card product not found' });
    }
    clearPublicCardCache();
    notifyWebsiteProductsChanged();
    res.json(card);
  } catch (err) {
    if (req.file) deleteCardImage(getFilename(req.file));
    res.status(500).json({ message: err.message });
  }
};

exports.remove = async (req, res) => {
  try {
    const card = await CardProduct.findByIdAndDelete(req.params.id);
    if (!card) return res.status(404).json({ message: 'Card product not found' });
    if (card.cardImage) deleteCardImage(card.cardImage);
    clearPublicCardCache();
    notifyWebsiteProductsChanged();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/card-products/auto-tag-cashback  (admin)
 * Finds all cards where any text field contains "cashback" and adds the Cashback category if missing.
 */
exports.autoTagCashback = async (req, res) => {
  try {
    const CardCategory = require('../models/CardCategory');
    const cashbackCat = await CardCategory.findOne({ name: /^cashback$/i });
    if (!cashbackCat) return res.status(404).json({ message: 'Cashback category not found. Create it first.' });

    const cards = await CardProduct.find();
    let updated = 0;
    for (const card of cards) {
      const already = card.cashbackCategories.some(c => String(c.category) === String(cashbackCat._id));
      if (already) continue;
      const blob = [card.name, card.benefits, card.feesEligibility, card.keyFeatures, card.additionalBenefits].join(' ').toLowerCase();
      if (blob.includes('cashback')) {
        card.cashbackCategories.push({ category: cashbackCat._id, rate: null });
        await card.save();
        updated++;
      }
    }
    if (updated) { clearPublicCardCache(); notifyWebsiteProductsChanged(); }
    res.json({ updated, total: cards.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
