'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

/**
 * Tiny JSON-file persistence layer with atomic writes.
 *
 * Store shape:
 *   {
 *     invoices:    { [invoiceId]: { ...processing record... } },
 *     promoUsage:  { [sellauthProductId]: { [code]: { usedAt } } },
 *     tickets:     { [channelId]: { userId, openedAt } }
 *   }
 */

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const TMP_PATH = STORE_PATH + '.tmp';

const DEFAULT_STORE = { invoices: {}, promoUsage: {}, tickets: {} };

/** @type {object|null} */
let cache = null;
let writeChain = Promise.resolve();

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

/**
 * Load the store into memory (cached). Safe to call repeatedly.
 * @returns {object}
 */
function load() {
  if (cache) return cache;
  ensureDir();
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      cache = { ...DEFAULT_STORE, ...parsed };
    } else {
      cache = JSON.parse(JSON.stringify(DEFAULT_STORE));
    }
  } catch (err) {
    logger.error('Failed to read store.json — starting with an empty store.', err);
    cache = JSON.parse(JSON.stringify(DEFAULT_STORE));
  }
  return cache;
}

/**
 * Atomically write the in-memory store to disk. Writes are serialised so two
 * concurrent persist() calls cannot corrupt the file.
 * @returns {Promise<void>}
 */
function persist() {
  writeChain = writeChain.then(
    () =>
      new Promise((resolve) => {
        ensureDir();
        const payload = JSON.stringify(cache, null, 2);
        fs.writeFile(TMP_PATH, payload, (writeErr) => {
          if (writeErr) {
            logger.error('store.json write failed', writeErr);
            return resolve();
          }
          fs.rename(TMP_PATH, STORE_PATH, (renameErr) => {
            if (renameErr) logger.error('store.json rename failed', renameErr);
            resolve();
          });
        });
      }),
  );
  return writeChain;
}

module.exports = { load, persist, STORE_PATH };
