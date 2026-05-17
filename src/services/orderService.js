'use strict';

const config = require('../config');
const db = require('../utils/db');
const logger = require('../utils/logger');
const { withLock } = require('../utils/lock');
const sellauthService = require('./sellauthService');
const robloxService = require('./robloxService');
const promoService = require('./promoService');
const discordService = require('./discordService');

/**
 * Order orchestration: ties SellAuth verification, Roblox price/sale changes,
 * promo-code assignment and Discord role granting into two atomic operations.
 */

const DELIVERY_PRICE = 1; // Robux

/**
 * Verify a purchase and deliver the product.
 *
 * @param {object} input
 * @param {string} [input.invoiceId]   invoice ID supplied by the buyer
 * @param {string} [input.email]       email supplied by the buyer
 * @param {import('discord.js').GuildMember} input.member
 * @param {string} input.channelId
 * @returns {Promise<object>} result object describing the outcome
 */
async function processVerification({ invoiceId, email, member, channelId }) {
  // 1. Resolve the invoice from SellAuth.
  let invoice = null;
  if (invoiceId) {
    invoice = await sellauthService.getInvoiceById(invoiceId.trim());
  } else if (email) {
    invoice = await sellauthService.findInvoiceByEmail(email.trim());
  }

  if (!invoice) {
    return { ok: false, reason: 'NOT_FOUND' };
  }
  if (invoice.status !== 'completed') {
    return { ok: false, reason: 'NOT_COMPLETED', status: invoice.status };
  }

  // 2. Match an invoice line item to a configured product.
  let sellauthProductId = null;
  let matchedItem = null;
  for (const item of invoice.items) {
    if (config.products[item.productId]) {
      sellauthProductId = item.productId;
      matchedItem = item;
      break;
    }
  }
  if (!sellauthProductId) {
    return { ok: false, reason: 'NO_CONFIGURED_PRODUCT' };
  }

  const product = config.products[sellauthProductId];

  // 3. Everything below is serialised per-invoice to block duplicates/races.
  return withLock(`invoice:${invoice.id}`, async () => {
    const store = db.load();
    const existing = store.invoices[invoice.id];

    if (existing && existing.status !== 'failed') {
      return { ok: false, reason: 'ALREADY_PROCESSED', record: existing };
    }

    // Reserve the invoice immediately so a concurrent ticket cannot reuse it.
    store.invoices[invoice.id] = {
      status: 'processing',
      sellauthProductId,
      userId: member.id,
      channelId,
      startedAt: new Date().toISOString(),
    };
    await db.persist();

    try {
      // 4. Roblox: drop price to the delivery price.
      await robloxService.setProductPrice(product, DELIVERY_PRICE);

      // 5. Roblox: restrict sale location (optional, only if an asset is set).
      if (product.saleAssetId) {
        await robloxService.restrictSaleToExperience(product.saleAssetId, config.EXPERIENCE_ID);
      }

      // 6. Promo code is claimed last so it is only consumed on full success.
      const code = await promoService.assignCode(sellauthProductId);

      store.invoices[invoice.id] = {
        status: 'delivered',
        sellauthProductId,
        productName: matchedItem.name,
        userId: member.id,
        channelId,
        promoCode: code,
        deliveryPrice: DELIVERY_PRICE,
        redeemed: false,
        deliveredAt: new Date().toISOString(),
      };
      await db.persist();

      // 7. Discord role (non-fatal on failure).
      const roleAssigned = await discordService.assignRole(member, product.roleId);

      logger.info(`Invoice ${invoice.id} delivered to ${member.user.tag}.`);
      return {
        ok: true,
        invoiceId: invoice.id,
        productName: matchedItem.name,
        code,
        roleAssigned,
      };
    } catch (err) {
      logger.error(`Delivery failed for invoice ${invoice.id}`, err);
      // Mark as failed so the buyer can retry without it counting as "used".
      store.invoices[invoice.id] = {
        status: 'failed',
        sellauthProductId,
        userId: member.id,
        channelId,
        error: err.message,
        failedAt: new Date().toISOString(),
      };
      await db.persist();
      return { ok: false, reason: 'DELIVERY_ERROR', error: err.message };
    }
  });
}

/**
 * Restore a delivered product's price after the buyer has redeemed it.
 * The restored price mirrors the live price of the configured mirror product.
 *
 * @param {string} invoiceId
 * @returns {Promise<object>} result object describing the outcome
 */
async function processRedemption(invoiceId) {
  return withLock(`invoice:${invoiceId}`, async () => {
    const store = db.load();
    const record = store.invoices[invoiceId];

    if (!record || record.status !== 'delivered') {
      return { ok: false, reason: 'NOT_DELIVERED' };
    }
    if (record.redeemed) {
      return { ok: false, reason: 'ALREADY_REDEEMED', restoredPrice: record.restoredPrice };
    }

    const product = config.products[record.sellauthProductId];
    if (!product) {
      return { ok: false, reason: 'NO_CONFIGURED_PRODUCT' };
    }
    if (!product.mirrorProductId) {
      return { ok: false, reason: 'NO_MIRROR' };
    }

    try {
      const mirror = {
        robloxProductType: product.mirrorProductType || product.robloxProductType,
        robloxProductId: product.mirrorProductId,
        universeId: product.mirrorUniverseId || product.universeId,
      };

      const mirrorPrice = await robloxService.getProductPrice(mirror);
      if (!Number.isFinite(mirrorPrice) || mirrorPrice < 1) {
        return { ok: false, reason: 'BAD_MIRROR_PRICE', mirrorPrice };
      }

      await robloxService.setProductPrice(product, mirrorPrice);

      record.redeemed = true;
      record.restoredPrice = mirrorPrice;
      record.redeemedAt = new Date().toISOString();
      await db.persist();

      logger.info(
        `Invoice ${invoiceId} redeemed — price restored to ${mirrorPrice} Robux ` +
          `(mirrored from product ${product.mirrorProductId}).`,
      );
      return { ok: true, restoredPrice: mirrorPrice };
    } catch (err) {
      logger.error(`Redemption/restore failed for invoice ${invoiceId}`, err);
      return { ok: false, reason: 'RESTORE_ERROR', error: err.message };
    }
  });
}

module.exports = { processVerification, processRedemption };
