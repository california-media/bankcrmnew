// Short in-memory cache for the public card list (website + referral form).
// Card edits clear it right away; bank/category edits show within TTL_MS.
const TTL_MS = 60 * 1000;
const cache = new Map();

exports.getCached = (key) => {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? hit.data : null;
};

exports.setCached = (key, data) => cache.set(key, { data, at: Date.now() });

exports.clearPublicCardCache = () => cache.clear();

// The website keeps the card, loan and account lists inside its product pages.
// After product saves (2s later, so a burst of saves counts once): the AWS copy is
// rebuilt (services/websitePages.service), and Hostinger is told to re-fetch while
// it still serves the site. Drop the Hostinger ping once mysilah.ae points to AWS.
const WEBSITE_REFRESH_URL = 'https://mysilah.ae/card-cache-refresh.php';
let notifyTimer = null;

exports.notifyWebsiteProductsChanged = () => {
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => {
    require('../services/websitePages.service').rebuildSoon();
    fetch(WEBSITE_REFRESH_URL, { method: 'POST', signal: AbortSignal.timeout(15000) })
      .catch((err) => console.warn('[publicCardCache] website refresh ping failed:', err.message));
  }, 2000);
};
