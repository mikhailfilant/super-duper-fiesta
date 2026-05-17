'use strict';

require('dotenv').config();

/**
 * Central configuration.
 *
 * Secrets are pulled exclusively from environment variables (.env).
 * The `products` map links a SellAuth product ID to its Roblox asset and
 * Discord role. Edit the `products` map to match your store.
 */
const config = {
  // ---- Discord ----
  DISCORD_TOKEN: process.env.DISCORD_TOKEN,
  DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
  GUILD_ID: process.env.GUILD_ID,
  CATEGORY_ID: process.env.CATEGORY_ID,

  // ---- SellAuth ----
  SELLAUTH_API_KEY: process.env.SELLAUTH_API_KEY,
  SELLAUTH_SHOP_ID: process.env.SELLAUTH_SHOP_ID,

  // ---- Roblox ----
  ROBLOX_COOKIE: process.env.ROBLOX_COOKIE,
  EXPERIENCE_ID: process.env.EXPERIENCE_ID || '15108736400',

  // ---- Misc ----
  LOG_LEVEL: process.env.LOG_LEVEL || 'info',

  /**
   * Product mapping.
   * Key   = SellAuth product ID (string, as returned by the SellAuth API).
   * Value = delivery configuration.
   *
   *   robloxProductType : "gamepass" | "developerProduct"
   *   robloxProductId   : the Game Pass ID or Developer Product ID
   *   universeId        : required ONLY for developerProduct types
   *   saleAssetId       : (optional) avatar/UGC asset ID whose sale location
   *                       should be updated. Omit if not applicable.
   *   mirrorProductType : type of the product whose price is mirrored on restore
   *   mirrorProductId   : product whose live price the original is restored to
   *   mirrorUniverseId  : universe of the mirror product (developerProduct only)
   *   roleId            : Discord role granted to the buyer
   *
   * Promo codes are NOT stored here (this file is committed to git).
   * For each product set an environment variable named:
   *     PROMO_<sellauthProductId>
   * containing the codes separated by commas or new lines, e.g.:
   *     PROMO_48291=CODE-0001,CODE-0002,CODE-0003,...
   * The code below loads them from the environment at startup.
   */
  products: {
    'EXAMPLE_SELLAUTH_PRODUCT_ID': {
      robloxProductType: 'gamepass',
      robloxProductId: '123456789',
      universeId: null,
      saleAssetId: null,
      mirrorProductType: 'gamepass',
      mirrorProductId: '987654321',
      mirrorUniverseId: null,
      roleId: 'DISCORD_ROLE_ID_HERE',
      // promoCodes are injected from process.env — do not hardcode them here.
      promoCodes: [],
    },
  },
};

/**
 * Load promo codes from environment variables so secrets never live in git.
 * For each configured product, PROMO_<productId> (comma/newline separated)
 * overrides the inline promoCodes array.
 */
for (const [productId, product] of Object.entries(config.products)) {
  const raw = process.env[`PROMO_${productId}`];
  if (raw) {
    product.promoCodes = raw
      .split(/[,\n\r]+/)
      .map((code) => code.trim())
      .filter(Boolean);
  }
}

/**
 * Fail fast if any required secret is missing. Called once at startup.
 * @throws {Error} when configuration is invalid.
 */
function validateConfig() {
  const required = [
    'DISCORD_TOKEN',
    'DISCORD_CLIENT_ID',
    'CATEGORY_ID',
    'SELLAUTH_API_KEY',
    'SELLAUTH_SHOP_ID',
    'ROBLOX_COOKIE',
  ];

  const missing = required.filter((key) => !config[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill in the values.',
    );
  }

  const productIds = Object.keys(config.products);
  if (productIds.length === 0) {
    throw new Error('No products configured in src/config.js (products map is empty).');
  }

  for (const [id, product] of Object.entries(config.products)) {
    if (!product.robloxProductId) {
      throw new Error(`Product "${id}" is missing robloxProductId.`);
    }
    if (product.robloxProductType === 'developerProduct' && !product.universeId) {
      throw new Error(`Product "${id}" is a developerProduct but has no universeId.`);
    }
    if (!Array.isArray(product.promoCodes)) {
      throw new Error(`Product "${id}" has an invalid promoCodes value (must be an array).`);
    }
  }
}

module.exports = config;
module.exports.validateConfig = validateConfig;
