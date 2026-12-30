// Customer links: for a product that is on the referral form the agent does not submit the lead. The agent sends
// the customer a link to the same form, already filled in, and the lead is created when the customer submits it.

const HOUR = 3600000;
/** A link lasts 7 days (backend models/CustomerLink.js). Caps the text when this computer's clock is behind the server. */
const LINK_DAYS = 7;

/** True when this product must go to the customer as a link. Agency users submit directly, as before. */
export const needsCustomerLink = (role, product) => role === 'agent' && !!product?.referralVisible;

export const customerLinkUrl = (token, origin = window.location.origin) => `${origin}/apply/${token}`;

/** Bank and product in one line. Many product names already start with the bank ("ADCB 365 Cashback"): it is not repeated. */
export const linkProduct = ({ bankName = '', productName = '' }) => (
  `${productName} `.toLowerCase().startsWith(`${bankName} `.toLowerCase()) ? productName : `${bankName} ${productName}`.trim()
);

export const customerLinkWhatsApp = (link, origin) => {
  const msg = `Hello ${link.customerName}, your ${linkProduct(link)} application is ready. Please check your details and submit it here: ${customerLinkUrl(link.token, origin)}`;
  return `https://wa.me/${link.phone}?text=${encodeURIComponent(msg)}`;
};

export const customerLinkTimeLeft = (expiresAt, now = new Date()) => {
  const hours = Math.ceil((new Date(expiresAt) - now) / HOUR);
  if (hours <= 0) return 'Expired';
  const [n, unit] = hours < 24 ? [hours, 'hour'] : [Math.min(LINK_DAYS, Math.ceil(hours / 24)), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'} left`;
};

/** First values of the customer's form for an opened link (GET /public/customer-links/:token). */
export const linkFormValues = ({ productType, product, details, loanAmount, loanType }) => ({
  ...details,
  phone: details.phone.replace(/^971/, ''),
  ...(productType === 'loan'
    ? { loanProduct: product._id, loanAmount, ...(loanType ? { loanType } : {}) }
    : { cardProduct: product._id }),
});
