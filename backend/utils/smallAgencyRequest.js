const mongoose = require('mongoose');
const User = require('../models/User');
const { PRODUCT_TYPES } = require('./productLevels');

// What the small agency controllers share.

const SAVED_MEANWHILE = 'Someone else just changed these amounts. Reload the page and try again.';

/** An answer that is not an error of ours: the message is shown to the person. */
class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const answer = (handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (err) {
    if (err.code === 11000 || err instanceof mongoose.Error.VersionError) return res.status(409).json({ message: SAVED_MEANWHILE });
    res.status(err instanceof Refused ? err.status : 500).json({ message: err.message });
  }
};

const nameOf = (user) => user.companyName || user.name || user.email;

const findAgency = async (id) => {
  const agency = mongoose.isValidObjectId(id) ? await User.findOne({ _id: id, role: 'agent', isSmallAgency: true }) : null;
  if (!agency) throw new Refused(404, 'Small agency not found');
  return agency;
};

const checkType = (productType) => {
  if (!PRODUCT_TYPES.includes(productType)) throw new Refused(400, 'Unknown product type');
  return productType;
};

module.exports = { Refused, answer, nameOf, findAgency, checkType };
