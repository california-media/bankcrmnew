import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSignedUrls, fileKey, PRIVATE_FOLDERS } from './privateFiles.js';

// Customer documents open through short-lived links from the backend.

test('asks the backend once for the private files, without repeats', async () => {
  const sent = [];
  const post = async (body) => {
    sent.push(body);
    return { urls: Object.fromEntries(body.files.map((f) => [fileKey(f.folder, f.name), `signed:${f.name}`])) };
  };
  const urls = await fetchSignedUrls([
    { folder: 'lead-documents', name: 'a.pdf' },
    { folder: 'lead-documents', name: 'a.pdf' },
    { folder: 'receipts', name: 'r.png' },
    { folder: 'card-images', name: 'public.webp' },
    { folder: 'bank-docs', name: '' },
    null,
  ], post);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].files, [{ folder: 'lead-documents', name: 'a.pdf' }, { folder: 'receipts', name: 'r.png' }]);
  assert.deepEqual(urls, { 'lead-documents/a.pdf': 'signed:a.pdf', 'receipts/r.png': 'signed:r.png' });
});

test('nothing private: no request', async () => {
  let called = false;
  const urls = await fetchSignedUrls([{ folder: 'avatars', name: 'x.png' }], async () => { called = true; });
  assert.deepEqual(urls, {});
  assert.equal(called, false);
});

test('more than 100 files go in batches of 100 (the backend limit)', async () => {
  const sizes = [];
  const files = Array.from({ length: 230 }, (_, i) => ({ folder: 'support-files', name: `f${i}.png` }));
  await fetchSignedUrls(files, async (body) => { sizes.push(body.files.length); return { urls: {} }; });
  assert.deepEqual(sizes, [100, 100, 30]);
});

test('the same 4 folders as the backend', () => {
  assert.deepEqual(PRIVATE_FOLDERS, ['lead-documents', 'receipts', 'bank-docs', 'support-files']);
});
