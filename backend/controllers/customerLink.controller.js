const crypto = require('crypto');
const mongoose = require('mongoose');
const CustomerLink = require('../models/CustomerLink');
const User = require('../models/User');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const commissionService = require('../services/commission.service');
const { saveReferralLead } = require('../services/referralLead.service');
const { normalizePhone, isValidUAEPhone } = require('../utils/uaePhone');
const notify = require('../utils/notify');

const PHONE_MESSAGE = 'Invalid UAE mobile number. Must be 12 digits starting with 9715 (e.g. 971501234567 or 0501234567)';
const TEXT_FIELDS = ['email', 'nationality', 'city', 'visaType', 'companyName', 'jobTitle'];
const DETAIL_FIELDS = ['customerName', 'phone', 'salary', 'yearsOfExperience', ...TEXT_FIELDS];

// The link opens a customer's details, so the code must be short but impossible to guess: 10 of these
// 56 characters give 3 x 10^17 codes. No 0/O or 1/l/I, which are mixed up when typed by hand.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const newToken = () => Array.from({ length: 10 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const number = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

const PRODUCT_MODELS = { credit_card: ['cardProduct', CardProduct], loan: ['loanProduct', LoanProduct] };

// The product of a link while it can still be applied for, else null.
async function findProduct(productType, productId) {
  const [, Model] = PRODUCT_MODELS[productType];
  if (!mongoose.isValidObjectId(productId)) return null;
  const product = await Model.findById(productId)
    .populate({ path: 'bank', select: 'name isActive' })
    .populate({ path: 'agency', select: 'role isActive' })
    .lean();
  return product?.isActive && product.bank && product.bank.isActive !== false ? product : null;
}
const linkProduct = (link) => findProduct(link.productType, link[PRODUCT_MODELS[link.productType][0]]);

// As in a direct lead: the product's agency while it is active, else the agent's own.
const agencyFor = (product, agent) => (
  product.agency?.role === 'agency' && product.agency.isActive ? product.agency._id : agent.agency
);

// What the agent's waiting list shows.
const toAgentView = (l) => ({
  _id: l._id,
  token: l.token,
  customerName: l.customerName,
  phone: l.phone,
  productType: l.productType,
  productName: l.productName,
  bankName: l.bankName,
  createdAt: l.createdAt,
  expiresAt: l.expiresAt,
  expired: new Date(l.expiresAt) <= new Date(),
});

// What the customer's page needs. Commission money, the bank URL and the agency stay private.
const toPublicProduct = (p) => ({
  _id: p._id,
  name: p.name,
  bank: { _id: p.bank._id, name: p.bank.name },
  cardType: p.cardType,
  cardImage: p.cardImage,
  loanCategory: p.loanCategory,
  productImage: p.productImage,
  commissionBrackets: (p.commissionBrackets || []).map(({ minimumSalary, feeType }) => ({ minimumSalary, feeType })),
});

/** POST /api/leads/customer-links (agent) — same body as POST /api/leads. */
exports.create = async (req, res) => {
  try {
    const { productType, loanAmount, loanType } = req.body;
    const customerName = text(req.body.customerName);
    if (!customerName || !req.body.phone) return res.status(400).json({ message: 'customerName and phone are required' });
    if (!isValidUAEPhone(req.body.phone)) return res.status(400).json({ message: PHONE_MESSAGE });
    if (!Object.hasOwn(PRODUCT_MODELS, productType)) return res.status(400).json({ message: 'A customer link is only for a card or a loan' });

    const [field] = PRODUCT_MODELS[productType];
    const product = await findProduct(productType, req.body[field]);
    if (!product) return res.status(400).json({ message: 'This product is not active' });
    if (!product.referralVisible) return res.status(400).json({ message: 'This product is not on the referral form. Submit the lead directly.' });
    if (!agencyFor(product, req.user)) return res.status(400).json({ message: 'This product has no agency assigned. Ask an admin to edit the product and select an agency.' });

    const salary = number(req.body.customerSalary);
    if (productType === 'credit_card') {
      const min = commissionService.salaryBelowCardMinimum(product.commissionBrackets, salary);
      if (min != null) return res.status(400).json({ message: `Client salary is below this card's minimum of AED ${min.toLocaleString()}` });
    } else if (!(number(loanAmount) > 0)) {
      return res.status(400).json({ message: 'loanAmount is required for loan leads' });
    }

    const link = await CustomerLink.create({
      token: newToken(),
      expiresAt: CustomerLink.newExpiry(),
      agent: req.user._id,
      productType,
      [field]: product._id,
      productName: product.name,
      bankName: product.bank.name,
      ...(productType === 'loan' ? { loanAmount: number(loanAmount), loanType: text(loanType) } : {}),
      customerName,
      phone: normalizePhone(req.body.phone),
      salary,
      yearsOfExperience: number(req.body.yearsOfExperience),
      ...Object.fromEntries(TEXT_FIELDS.map((k) => [k, text(req.body[k])])),
      notes: text(req.body.notes),
    });
    res.status(201).json(toAgentView(link));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/** GET /api/leads/customer-links (agent) — the links no customer has submitted yet, newest first. */
exports.listMine = async (req, res) => {
  try {
    const links = await CustomerLink.find({ agent: req.user._id, usedAt: null }).sort({ createdAt: -1 }).lean();
    res.json(links.map(toAgentView));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/** POST /api/leads/customer-links/:id/renew (agent) — a new link with the same details; the old one stops working. */
exports.renew = async (req, res) => {
  try {
    const filter = { _id: req.params.id, agent: req.user._id, usedAt: null };
    const link = mongoose.isValidObjectId(req.params.id) ? await CustomerLink.findOne(filter).lean() : null;
    if (!link) return res.status(404).json({ message: 'Link not found' });
    if (!(await linkProduct(link))) return res.status(400).json({ message: 'This product is not active' });
    const renewed = await CustomerLink.findOneAndUpdate(filter, { $set: { token: newToken(), expiresAt: CustomerLink.newExpiry() } }, { returnDocument: 'after' }).lean();
    if (!renewed) return res.status(404).json({ message: 'Link not found' });
    res.json(toAgentView(renewed));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// The link a customer opened with its agent and product, or `refused`: why it cannot be used.
async function openLink(token) {
  const refuse = (status, reason, message, extra) => ({ refused: { status, body: { reason, message, ...extra } } });
  const invalid = refuse(404, 'invalid', 'This link is not valid or has expired.');
  const link = await CustomerLink.findOne({ token: String(token) }).lean();
  if (!link) return invalid;
  if (link.usedAt) return refuse(410, 'used', 'This application was already submitted.', { redirectUrl: link.redirectUrl || null });
  if (new Date(link.expiresAt) <= new Date()) return refuse(410, 'expired', 'This link has expired. Please ask your agent for a new one.');
  const agent = await User.findOne({ _id: link.agent, role: 'agent', isActive: true });
  if (!agent) return invalid;
  const product = await linkProduct(link);
  if (!product) return refuse(410, 'product', 'This product is no longer available. Please ask your agent.');
  return { link, agent, product };
}

/** GET /api/public/customer-links/:token — the prefilled form. */
exports.open = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const { refused, link, product } = await openLink(req.params.token);
    if (refused) return res.status(refused.status).json(refused.body);
    res.json({
      expiresAt: link.expiresAt,
      productType: link.productType,
      product: toPublicProduct(product),
      loanAmount: link.loanAmount,
      loanType: link.loanType,
      details: Object.fromEntries(DETAIL_FIELDS.filter((k) => link[k] != null).map((k) => [k, link[k]])),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// The customer submitted: tell the people a direct lead tells (admins, agency), and the agent who waits for it.
async function notifySubmitted(link, lead, agent) {
  try {
    const { bankName = '', productName = '' } = link;
    // Many product names already start with the bank ("ADCB 365 Cashback"): it is not repeated.
    const named = `${productName} `.toLowerCase().startsWith(`${bankName} `.toLowerCase());
    const what = `${lead.customerName} — ${named ? productName : `${bankName} ${productName}`.trim()}`;
    await notify.createAndEmit([...(await notify.getAdminIds()), String(lead.agency)], { type: 'lead_created', title: 'New Lead', body: what, lead: lead._id });
    await notify.createAndEmit([String(agent._id)], { type: 'lead_created', title: 'Customer submitted the form', body: what, lead: lead._id });
  } catch (err) {
    console.error('[customerLink] notification failed:', err.message);
  }
}

/**
 * POST /api/public/customer-links/:token/submit — the customer sends the form. They may correct their own
 * details; the agent, the product and the loan come from the saved link, never from the request.
 */
exports.submit = async (req, res) => {
  try {
    const { refused, link, agent, product } = await openLink(req.params.token);
    if (refused) return res.status(refused.status).json(refused.body);

    const b = req.body || {};
    const details = {
      customerName: text(b.customerName),
      salary: number(b.salary),
      yearsOfExperience: number(b.yearsOfExperience),
      ...Object.fromEntries(TEXT_FIELDS.map((k) => [k, text(b[k])])),
    };
    if (!isValidUAEPhone(b.phone)) return res.status(400).json({ message: 'Enter a valid UAE mobile number' });

    // Claim first, so two taps (or two people with the link) can never make two leads.
    const claimed = await CustomerLink.findOneAndUpdate(
      { _id: link._id, token: link.token, usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!claimed) return res.status(410).json({ reason: 'used', message: 'This application was already submitted.', redirectUrl: null });

    let saved;
    try {
      saved = await saveReferralLead({
        agent,
        agency: agencyFor(product, agent),
        body: {
          ...details,
          phone: normalizePhone(b.phone),
          notes: link.notes,
          productType: link.productType,
          cardProduct: link.cardProduct,
          loanProduct: link.loanProduct,
          loanAmount: link.loanAmount,
          loanType: link.loanType,
        },
      });
    } catch (err) {
      saved = { failure: err };
    }
    if (!saved.lead) {
      await CustomerLink.updateOne({ _id: link._id }, { $set: { usedAt: null } });
      if (saved.failure) throw saved.failure;
      return res.status(400).json({ message: saved.error });
    }

    await CustomerLink.updateOne({ _id: link._id }, { $set: { lead: saved.lead._id, redirectUrl: saved.redirectUrl || undefined } });
    await notifySubmitted(link, saved.lead, agent);
    res.status(201).json({ message: 'Lead submitted successfully', redirectUrl: saved.redirectUrl });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
