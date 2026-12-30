const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { saveTogether, NOT_SAVED_MESSAGE } = require('../utils/saveTogether');

// connection.transaction runs the work again when the database asks for it. After a
// failed commit the documents already count as saved, so a second round would save
// the rest without them: a debt without the rejection it belongs to.

test('saveTogether: the answer of the work is passed on', async (t) => {
  t.mock.method(mongoose.connection, 'transaction', async (work) => work('session'));
  assert.equal(await saveTogether(async (session) => `${session} ok`), 'session ok');
});

test('saveTogether: work that failed half-way is run again', async (t) => {
  t.mock.method(mongoose.connection, 'transaction', async (work) => { await work('s').catch(() => {}); return work('s'); });
  let runs = 0;
  assert.equal(await saveTogether(async () => { runs += 1; if (runs === 1) throw new Error('write conflict'); return runs; }), 2);
});

test('saveTogether: finished work is never run a second time, nothing is saved and the person is told', async (t) => {
  t.mock.method(mongoose.connection, 'transaction', async (work) => { await work('s'); return work('s'); }); // the commit failed
  let runs = 0;
  await assert.rejects(saveTogether(async () => { runs += 1; }), { message: NOT_SAVED_MESSAGE });
  assert.equal(runs, 1);
});
