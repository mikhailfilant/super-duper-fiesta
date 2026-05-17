'use strict';

/**
 * Simple in-process keyed mutex. Guarantees that callbacks sharing the same
 * key run strictly one-at-a-time, preventing race conditions on promo-code
 * assignment and invoice processing.
 */

const chains = new Map();

/**
 * Run `fn` exclusively for the given `key`. Calls with the same key queue up.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withLock(key, fn) {
  const previous = chains.get(key) || Promise.resolve();

  let releaseHeld;
  const held = new Promise((resolve) => {
    releaseHeld = resolve;
  });

  // The chained promise resolves only once both the predecessor finished and
  // this caller has released its hold.
  const chained = previous.then(() => held);
  chains.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseHeld();
    // Clean up the map if no later caller queued behind us.
    if (chains.get(key) === chained) {
      chains.delete(key);
    }
  }
}

module.exports = { withLock };
