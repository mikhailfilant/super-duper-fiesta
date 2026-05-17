'use strict';

const config = require('../config');
const db = require('../utils/db');
const logger = require('../utils/logger');
const { withLock } = require('../utils/lock');

/**
 * Promo-code management. Codes are defined per product in config.products.
 * Usage state is persisted in the JSON store so codes are never re-issued,
 * even across restarts.
 */

/**
 * Atomically claim an unused promo code for a product.
 * @param {string} sellauthProductId
 * @returns {Promise<string>} the assigned code
 * @throws {Error} when no codes are configured or all are exhausted
 */
async function assignCode(sellauthProductId) {
  return withLock(`promo:${sellauthProductId}`, async () => {
    const product = config.products[sellauthProductId];
    if (!product) {
      throw new Error(`No product configuration for SellAuth product ${sellauthProductId}.`);
    }

    const codes = Array.isArray(product.promoCodes) ? product.promoCodes : [];
    if (codes.length === 0) {
      throw new Error(`No promo codes configured for product ${sellauthProductId}.`);
    }

    const store = db.load();
    const used = store.promoUsage[sellauthProductId] || {};

    const available = codes.find((code) => !used[code]);
    if (!available) {
      throw new Error(`All promo codes for product ${sellauthProductId} have been used.`);
    }

    used[available] = { usedAt: new Date().toISOString() };
    store.promoUsage[sellauthProductId] = used;
    await db.persist();

    logger.info(
      `Assigned a promo code for product ${sellauthProductId} ` +
        `(${remainingCount(sellauthProductId)} remaining).`,
    );
    return available;
  });
}

/**
 * Count promo codes still available for a product.
 * @param {string} sellauthProductId
 * @returns {number}
 */
function remainingCount(sellauthProductId) {
  const product = config.products[sellauthProductId];
  if (!product || !Array.isArray(product.promoCodes)) return 0;
  const store = db.load();
  const used = store.promoUsage[sellauthProductId] || {};
  return product.promoCodes.filter((code) => !used[code]).length;
}

module.exports = { assignCode, remainingCount };
