const test = require('node:test');
const assert = require('node:assert/strict');
const pages = require('../services/websitePages.service');

// The website (mysilah.ae on S3 + CloudFront) can't run PHP, so the backend builds
// the 9 product pages with the product lists inside, like Hostinger's
// card-cache-lib.php did. No S3 or network: both are passed in as fakes.

const CARDS_TEMPLATE = [
  '<html><head><title>Cards</title>',
  '<link rel="preload" href="https://api.mysilah.ae/api/public/card-products" as="fetch" crossorigin />',
  '  <script src="x.js"></script>',
  '</head><body></body></html>',
].join('\n');
const LOANS_TEMPLATE = '<html><HEAD><title>Loans</title></HEAD><body></body></html>';

function fakeS3(objects = {}) {
  const store = { ...objects };
  const puts = [];
  return {
    store,
    puts,
    send: async (cmd) => {
      const name = cmd.constructor.name;
      const { Key } = cmd.input;
      if (name === 'GetObjectCommand' || name === 'HeadObjectCommand') {
        if (!(Key in store)) {
          const err = new Error('NoSuchKey');
          err.name = name === 'GetObjectCommand' ? 'NoSuchKey' : 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return name === 'GetObjectCommand' ? { Body: { transformToString: async () => store[Key] } } : {};
      }
      if (name === 'PutObjectCommand') {
        puts.push(cmd.input);
        store[Key] = cmd.input.Body;
        return {};
      }
      throw new Error(`unexpected ${name}`);
    },
  };
}

const allTemplates = () => Object.fromEntries(
  Object.keys(pages.PAGES).map((p) => [`${p}.html`, p === 'credit-cards-in-uae' ? CARDS_TEMPLATE : LOANS_TEMPLATE]),
);
const lists = (over = {}) => ({
  cards: [{ name: 'Card A' }], cats: [{ name: 'Cashback' }],
  loans: [{ name: 'Loan A' }], accounts: [{ name: 'Account A' }], ...over,
});
const fetcher = (data) => async (name) => (data[name] === undefined ? null : data[name]);

test('cards page: cards and categories go in before </head>, the early-download hint is dropped', () => {
  const html = pages.buildPage('credit-cards-in-uae', CARDS_TEMPLATE, lists());
  assert.ok(html.includes('<script>window.__PRELOADED_CARDS__=[{"name":"Card A"}];window.__PRELOADED_CARD_CATS__=[{"name":"Cashback"}];</script>\n</head>'));
  assert.ok(!html.includes('rel="preload"'));
  assert.ok(html.includes('<script src="x.js"></script>'));
});

test('cards page without categories: only the cards go in', () => {
  const html = pages.buildPage('credit-cards-in-uae', CARDS_TEMPLATE, lists({ cats: null }));
  assert.ok(html.includes('<script>window.__PRELOADED_CARDS__=[{"name":"Card A"}];</script>'));
  assert.ok(!html.includes('__PRELOADED_CARD_CATS__'));
});

test('loan/account pages get their list (</head> in any case)', () => {
  assert.ok(pages.buildPage('auto-loan-in-uae', LOANS_TEMPLATE, lists())
    .includes('<script>window.__PRELOADED_PRODUCTS__=[{"name":"Loan A"}];</script>\n</HEAD>'));
  assert.ok(pages.buildPage('savings-accounts-in-uae', LOANS_TEMPLATE, lists())
    .includes('window.__PRELOADED_PRODUCTS__=[{"name":"Account A"}];'));
});

test('no list, or an empty one: the page is sent unchanged and loads the products itself', () => {
  assert.equal(pages.buildPage('credit-cards-in-uae', CARDS_TEMPLATE, lists({ cards: null })), CARDS_TEMPLATE);
  assert.equal(pages.buildPage('auto-loan-in-uae', LOANS_TEMPLATE, lists({ loans: [] })), LOANS_TEMPLATE);
});

test('product text can not close the script tag, and $ signs stay as they are', () => {
  const html = pages.buildPage('auto-loan-in-uae', LOANS_TEMPLATE, lists({ loans: [{ name: '</script><b>x', note: 'AED $1 $& \u2028' }] }));
  assert.ok(html.includes('"name":"\\u003C/script\\u003E\\u003Cb\\u003Ex"'));
  assert.ok(html.includes('"note":"AED $1 $& \\u2028"'));
  assert.equal(html.match(/<\/script>/g).length, 1);
});

test('rebuild writes all 9 built pages for CloudFront, then only what changed', async () => {
  const state = pages.createState();
  const s3 = fakeS3(allTemplates());
  const data = lists();
  const first = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(data), state });
  assert.equal(first.written.length, 9);
  const put = s3.puts.find((p) => p.Key === '_built/credit-cards-in-uae.html');
  assert.equal(put.Bucket, 'site');
  assert.equal(put.ContentType, 'text/html; charset=utf-8');
  assert.equal(put.CacheControl, 'public, max-age=0, s-maxage=60');
  assert.ok(put.Body.includes('__PRELOADED_CARDS__'));

  const again = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(data), state });
  assert.equal(again.written.length, 0);

  data.accounts = [{ name: 'Account B' }];
  const third = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(data), state });
  assert.deepEqual(third.written.sort(), ['business-accounts-in-uae', 'current-account-in-uae', 'savings-accounts-in-uae']);
});

test('a template upload is picked up on the next rebuild', async () => {
  const state = pages.createState();
  const s3 = fakeS3(allTemplates());
  await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists()), state });
  s3.store['pos-loans-in-uae.html'] = LOANS_TEMPLATE.replace('Loans', 'POS');
  const next = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists()), state });
  assert.deepEqual(next.written, ['pos-loans-in-uae']);
});

test('a list that fails to load: the last good copy is used, like the PHP saved copy', async () => {
  const state = pages.createState();
  const s3 = fakeS3(allTemplates());
  await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists()), state });
  const failed = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists({ loans: null })), state });
  assert.equal(failed.written.length, 0);
  assert.ok(s3.store['_built/auto-loan-in-uae.html'].includes('Loan A'));
});

test('no good copy yet: an existing built page is kept, a missing one gets the plain template', async () => {
  const s3 = fakeS3({ ...allTemplates(), '_built/auto-loan-in-uae.html': 'old built page' });
  const out = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists({ loans: null })), state: pages.createState() });
  assert.equal(s3.store['_built/auto-loan-in-uae.html'], 'old built page');
  assert.equal(s3.store['_built/personal-loans-in-uae.html'], LOANS_TEMPLATE);
  assert.ok(!out.written.includes('auto-loan-in-uae'));
});

test('a missing template is skipped, the other pages are still built', async () => {
  const templates = allTemplates();
  delete templates['mortgage-loan-in-uae.html'];
  const s3 = fakeS3(templates);
  const out = await pages.rebuildAll({ s3, bucket: 'site', fetchList: fetcher(lists()), state: pages.createState() });
  assert.equal(out.written.length, 8);
  assert.deepEqual(out.skipped, ['mortgage-loan-in-uae']);
});

test('switched off when WEBSITE_BUCKET is not set', () => {
  const saved = process.env.WEBSITE_BUCKET;
  delete process.env.WEBSITE_BUCKET;
  try {
    assert.equal(pages.start(), false);
  } finally {
    if (saved !== undefined) process.env.WEBSITE_BUCKET = saved;
  }
});
