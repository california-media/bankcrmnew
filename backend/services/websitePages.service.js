// Builds the website's 9 product pages with the product lists already inside them,
// so visitors see the products straight away (no loading boxes) and search engines
// see them too. On Hostinger, PHP did this on every visit (card-cache-lib.php); the
// website now lives in S3 + CloudFront, which can't run PHP, so the backend does it.
//
// Templates: the page files uploaded by infra/website/deploy-website.sh (bucket root).
// Built pages: _built/<page>.html, where the CloudFront function sends visitors.
// Rebuilt shortly after a product save (utils/publicCardCache) and every 5 minutes
// (bank/category edits, template uploads); a page is only written when it changed.
// Off unless WEBSITE_BUCKET is set (local and tests).

const crypto = require('crypto');
const { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

// Public API lists, the same ones the PHP read
const LISTS = {
  cards: '/card-products',
  cats: '/card-categories',
  loans: '/loan-products',
  accounts: '/account-products',
};

// Page => which list goes inside it
const PAGES = {
  'credit-cards-in-uae': 'cards',
  'personal-loans-in-uae': 'loans',
  'auto-loan-in-uae': 'loans',
  'mortgage-loan-in-uae': 'loans',
  'business-loans-in-uae': 'loans',
  'pos-loans-in-uae': 'loans',
  'current-account-in-uae': 'accounts',
  'savings-accounts-in-uae': 'accounts',
  'business-accounts-in-uae': 'accounts',
};

const INTERVAL_MS = 5 * 60 * 1000;
const builtKey = (page) => `_built/${page}.html`;

// Like PHP's `if ($list)`: an empty list counts as no list.
const usable = (v) => v !== null && typeof v === 'object' && Object.keys(v).length > 0;

// JSON that is safe inside <script>: like PHP's JSON_HEX_TAG, "<" and ">" are escaped
// so product text can't close the tag.
const scriptJson = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003C')
  .replace(/>/g, '\\u003E')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');

const PRELOAD_HINT = /<link rel="preload" href="https:\/\/api\.mysilah\.ae\/api\/public\/card-products"[^>]*>\s*/g;

// The page as visitors get it. Without its list it is the template unchanged: the
// page then loads the products itself, as it did before.
function buildPage(page, template, lists) {
  let html = template;
  let inject;
  if (PAGES[page] === 'cards') {
    if (!usable(lists.cards)) return template;
    inject = `<script>window.__PRELOADED_CARDS__=${scriptJson(lists.cards)};`
      + (usable(lists.cats) ? `window.__PRELOADED_CARD_CATS__=${scriptJson(lists.cats)};` : '')
      + '</script>\n';
    // The cards are already here: no early download of them
    html = html.replace(PRELOAD_HINT, '');
  } else {
    const list = lists[PAGES[page]];
    if (!usable(list)) return template;
    inject = `<script>window.__PRELOADED_PRODUCTS__=${scriptJson(list)};</script>\n`;
  }
  // A function, so "$" in product text is never read as a replace pattern
  return html.replace(/<\/head>/i, (head) => inject + head);
}

// Memory between rebuilds: the last good copy of each list (used when a fetch
// fails, like the PHP saved copy) and a hash of each page last written.
const createState = () => ({ lists: {}, written: {}, running: null, again: false });

const isMissing = (err) => err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404;

async function readObject(s3, bucket, key) {
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return await out.Body.transformToString();
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function exists(s3, bucket, key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

async function rebuildAll({ s3, bucket, fetchList, state }) {
  const fresh = {};
  await Promise.all(Object.keys(LISTS).map(async (name) => {
    fresh[name] = await fetchList(name).catch(() => null);
    if (fresh[name] !== null) state.lists[name] = fresh[name];
  }));
  const lists = { ...state.lists };

  const result = { written: [], skipped: [], failedLists: Object.keys(LISTS).filter((n) => fresh[n] === null) };
  for (const page of Object.keys(PAGES)) {
    const template = await readObject(s3, bucket, `${page}.html`);
    if (template === null) { result.skipped.push(page); continue; }

    const needs = PAGES[page] === 'cards' ? ['cards'] : [PAGES[page]];
    const haveData = needs.every((n) => lists[n] !== undefined);
    // No good copy of its list yet: keep a page that is already there; a missing
    // one gets the plain template so visitors never hit a missing page.
    if (!haveData && await exists(s3, bucket, builtKey(page))) continue;

    const html = buildPage(page, template, lists);
    const hash = crypto.createHash('sha1').update(html).digest('hex');
    if (state.written[page] === hash) continue;

    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: builtKey(page),
      Body: html,
      ContentType: 'text/html; charset=utf-8',
      // Browsers always re-check; CloudFront keeps it a minute, so a product
      // change shows within about a minute.
      CacheControl: 'public, max-age=0, s-maxage=60',
    }));
    state.written[page] = hash;
    result.written.push(page);
  }
  return result;
}

// ---- Running inside the server ----

const state = createState();
let s3Client = null;

const apiBase = () => process.env.WEBSITE_API_BASE || `http://127.0.0.1:${process.env.PORT || 5000}/api/public`;

async function fetchList(name) {
  const res = await fetch(apiBase() + LISTS[name], {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status !== 200) return null;
  const data = await res.json();
  return data !== null && typeof data === 'object' ? data : null;
}

function client() {
  if (!s3Client) {
    s3Client = new S3Client({
      region: process.env.AWS_REGION || 'us-east-1',
      credentials: { accessKeyId: process.env.ACCESS_KEY, secretAccessKey: process.env.SECRET_ACCESS },
    });
  }
  return s3Client;
}

// One rebuild at a time; a request that comes in meanwhile runs once more after it.
function rebuildSoon() {
  const bucket = process.env.WEBSITE_BUCKET;
  if (!bucket) return;
  if (state.running) { state.again = true; return; }
  state.running = rebuildAll({ s3: client(), bucket, fetchList, state })
    .then((r) => {
      if (r.written.length || r.skipped.length || r.failedLists.length) {
        console.log(`[websitePages] written: ${r.written.join(', ') || '-'}; missing templates: ${r.skipped.join(', ') || '-'}; lists not loaded: ${r.failedLists.join(', ') || '-'}`);
      }
    })
    .catch((err) => console.warn('[websitePages] rebuild failed:', err.name, err.message))
    .finally(() => {
      state.running = null;
      if (state.again) { state.again = false; rebuildSoon(); }
    });
}

// Called once when the server starts. Returns whether it is on.
function start() {
  if (!process.env.WEBSITE_BUCKET) return false;
  setTimeout(rebuildSoon, 10 * 1000).unref();
  setInterval(rebuildSoon, INTERVAL_MS).unref();
  return true;
}

module.exports = { PAGES, LISTS, buildPage, createState, rebuildAll, rebuildSoon, start };
