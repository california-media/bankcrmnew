const test = require('node:test');
const assert = require('node:assert/strict');
const { S3Client } = require('@aws-sdk/client-s3');
const privateFiles = require('../utils/privateFiles');
const ctrl = require('../controllers/files.controller');

// Customer documents (lead documents, receipts, bank documents, support files)
// open through short-lived signed links handed out to logged-in users, instead
// of public links that work for anyone, forever. Signing is done offline: no
// AWS call, the fake keys below never leave the test.

const fakeS3 = new S3Client({
  region: 'us-east-1',
  credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secretexample' },
});

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const call = async (body, user = { _id: 'u1', role: 'agent' }) => {
  const res = fakeRes();
  await ctrl.signedUrls({ body, user }, res);
  return res;
};

test.beforeEach(() => privateFiles.setClient(fakeS3));

test('a signed link points at the file and stops working after 10 minutes', async () => {
  const url = new URL(await privateFiles.signedUrl('lead-documents', 'a1b2c3d4e5f60718.pdf'));
  assert.equal(url.hostname, 'mysilah.s3.us-east-1.amazonaws.com');
  assert.equal(url.pathname, '/lead-documents/a1b2c3d4e5f60718.pdf');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '600');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
});

test('only the 4 private folders, and only plain file names', () => {
  for (const f of ['lead-documents', 'receipts', 'bank-docs', 'support-files']) {
    assert.equal(privateFiles.isAllowed(f, 'abc123.png'), true, f);
  }
  assert.equal(privateFiles.isAllowed('card-images', 'abc.png'), false);
  assert.equal(privateFiles.isAllowed('lead-documents', '../avatars/x.png'), false);
  assert.equal(privateFiles.isAllowed('lead-documents', 'a/b.pdf'), false);
  assert.equal(privateFiles.isAllowed('lead-documents', '..'), false);
  assert.equal(privateFiles.isAllowed('lead-documents', ''), false);
  assert.equal(privateFiles.isAllowed('lead-documents', null), false);
});

test('POST /api/files/signed-urls returns a link per allowed file, keyed folder/name', async () => {
  const res = await call({ files: [
    { folder: 'receipts', name: 'r1.pdf' },
    { folder: 'bank-docs', name: 'cheque.jpg' },
    { folder: 'card-images', name: 'public.webp' },
    { folder: 'lead-documents', name: '../../etc/passwd' },
  ] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(res.body.urls).sort(), ['bank-docs/cheque.jpg', 'receipts/r1.pdf']);
  assert.match(res.body.urls['receipts/r1.pdf'], /^https:\/\/mysilah\.s3\.us-east-1\.amazonaws\.com\/receipts\/r1\.pdf\?/);
  assert.equal(res.body.expiresIn, 600);
});

test('a bad request is refused', async () => {
  assert.equal((await call({})).statusCode, 400);
  assert.equal((await call({ files: 'x' })).statusCode, 400);
  assert.equal((await call({ files: [] })).statusCode, 400);
  const many = Array.from({ length: 101 }, (_, i) => ({ folder: 'receipts', name: `r${i}.pdf` }));
  assert.equal((await call({ files: many })).statusCode, 400);
});

test('the route needs a logged-in user', () => {
  const router = require('../routes/files.routes');
  const layer = router.stack.find((l) => l.route?.path === '/signed-urls');
  assert.ok(layer, 'route exists');
  assert.ok(layer.route.methods.post);
  const { protect } = require('../middleware/auth.middleware');
  assert.equal(layer.route.stack[0].handle, protect);
});
