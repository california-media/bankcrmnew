const normalizePhone = (p) => {
  const c = String(p).replace(/[\s\-\+\(\)\.]/g, '');
  return /^0/.test(c) ? '971' + c.slice(1) : c;
};
const isValidUAEPhone = (p) => /^9715\d{8}$/.test(normalizePhone(p));

module.exports = { normalizePhone, isValidUAEPhone };
