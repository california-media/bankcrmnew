const mongoose = require('mongoose');

const NOT_SAVED_MESSAGE = 'The database was busy and nothing was saved. Please try again.';

/**
 * connection.transaction for work that saves documents loaded before it. When only
 * the commit fails, mongoose runs the work again but the documents already count as
 * saved: the second round would write everything except them. So finished work is
 * not repeated: nothing is saved and the person tries again.
 */
const saveTogether = (work) => {
  let isDone = false;
  return mongoose.connection.transaction(async (session) => {
    if (isDone) throw new Error(NOT_SAVED_MESSAGE);
    const result = await work(session);
    isDone = true;
    return result;
  });
};

module.exports = { saveTogether, NOT_SAVED_MESSAGE };
