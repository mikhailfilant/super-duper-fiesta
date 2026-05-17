'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Roblox API client.
 *
 * Authentication uses the .ROBLOSECURITY cookie. State-changing requests
 * additionally require an X-CSRF-TOKEN which Roblox returns on a 403 response;
 * the token is fetched lazily, cached, and refreshed automatically.
 *
 * IMPORTANT: Roblox does not publish stable public endpoints for every
 * operation here. The endpoints below reflect the current web/app behaviour.
 * See the "Roblox API limitations" section of the README.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Roblox is sensitive to a malformed cookie. Strip whitespace; keep the
// warning banner if the user pasted the full value (Roblox accepts both).
const COOKIE_HEADER = `.ROBLOSECURITY=${(config.ROBLOX_COOKIE || '').trim()}`;

const http = axios.create({ timeout: 20000 });

/** @type {string|null} */
let csrfToken = null;

/**
 * Obtain a fresh X-CSRF-TOKEN by deliberately triggering a 403.
 * @returns {Promise<string>}
 */
async function fetchCsrfToken() {
  try {
    await http.post(
      'https://auth.roblox.com/v2/logout',
      {},
      { headers: { Cookie: COOKIE_HEADER } },
    );
  } catch (err) {
    const token = err.response?.headers?.['x-csrf-token'];
    if (token) {
      csrfToken = token;
      return token;
    }
    if (err.response?.status === 401) {
      throw new Error('Roblox rejected the .ROBLOSECURITY cookie (401). Update ROBLOX_COOKIE.');
    }
    throw new Error('Failed to obtain an X-CSRF-TOKEN from Roblox.');
  }
  throw new Error('Unexpected response while fetching the X-CSRF-TOKEN.');
}

/**
 * Perform an authenticated Roblox request, handling CSRF refresh and 429s.
 * @param {('get'|'post'|'patch'|'put')} method
 * @param {string} url
 * @param {object|undefined} [data]
 * @param {object} [options]
 * @param {number} [options.attempt]
 * @param {boolean} [options.needsCsrf] include X-CSRF-TOKEN (default: true for writes)
 * @returns {Promise<import('axios').AxiosResponse>}
 */
async function robloxRequest(method, url, data, options = {}) {
  const attempt = options.attempt || 0;
  const needsCsrf = options.needsCsrf ?? method !== 'get';

  if (needsCsrf && !csrfToken) {
    await fetchCsrfToken();
  }

  const headers = { Cookie: COOKIE_HEADER };
  if (needsCsrf) headers['X-CSRF-TOKEN'] = csrfToken;
  if (data !== undefined) headers['Content-Type'] = 'application/json';

  try {
    return await http.request({ method, url, data, headers });
  } catch (err) {
    const status = err.response?.status;
    const refreshedToken = err.response?.headers?.['x-csrf-token'];

    // Stale CSRF token — Roblox handed us a new one. Retry once with it.
    if (status === 403 && refreshedToken && attempt < 2) {
      csrfToken = refreshedToken;
      return robloxRequest(method, url, data, { ...options, attempt: attempt + 1 });
    }

    // Rate limited — back off and retry.
    if (status === 429 && attempt < 3) {
      const waitMs = 2000 * (attempt + 1);
      logger.warn(`Roblox rate limited on ${url} — retrying in ${waitMs}ms.`);
      await sleep(waitMs);
      return robloxRequest(method, url, data, { ...options, attempt: attempt + 1 });
    }

    if (status === 401) {
      throw new Error('Roblox authentication failed (401). The ROBLOX_COOKIE is invalid or expired.');
    }

    const body = err.response?.data ? JSON.stringify(err.response.data) : err.message;
    throw new Error(`Roblox API request to ${url} failed (${status || 'network'}): ${body}`);
  }
}

/**
 * Verify the configured cookie is valid; logs the authenticated username.
 * @returns {Promise<{id:number,name:string}>}
 */
async function validateAuth() {
  const { data } = await robloxRequest(
    'get',
    'https://users.roblox.com/v1/users/authenticated',
    undefined,
    { needsCsrf: false },
  );
  logger.info(`Roblox authenticated as ${data.name} (id ${data.id}).`);
  return { id: data.id, name: data.name };
}

// ---------------------------------------------------------------------------
// Game Passes
// ---------------------------------------------------------------------------

/**
 * Read a Game Pass's current price (in Robux).
 * @param {string|number} gamePassId
 * @returns {Promise<number>}
 */
async function getGamePassPrice(gamePassId) {
  const { data } = await robloxRequest(
    'get',
    `https://economy.roblox.com/v1/game-pass/${gamePassId}/game-pass-product-info`,
    undefined,
    { needsCsrf: false },
  );
  return Number(data.PriceInRobux ?? data.priceInRobux ?? 0);
}

/**
 * Read full Game Pass configuration details.
 * @param {string|number} gamePassId
 * @returns {Promise<object>}
 */
async function getGamePassDetails(gamePassId) {
  const { data } = await robloxRequest(
    'get',
    `https://apis.roblox.com/game-passes/v1/game-passes/${gamePassId}/details`,
  );
  return data;
}

/**
 * Set a Game Pass price (Robux) and keep it for sale.
 * @param {string|number} gamePassId
 * @param {number} price
 * @returns {Promise<void>}
 */
async function setGamePassPrice(gamePassId, price) {
  const details = await getGamePassDetails(gamePassId);
  await robloxRequest(
    'post',
    `https://apis.roblox.com/game-passes/v1/game-passes/${gamePassId}/details`,
    {
      name: details.name,
      description: details.description ?? '',
      price: Math.max(1, Math.round(price)),
      isForSale: true,
    },
  );
  logger.info(`Game Pass ${gamePassId} price set to ${price} Robux.`);
}

// ---------------------------------------------------------------------------
// Developer Products
// ---------------------------------------------------------------------------

/**
 * Read a Developer Product's configuration.
 * @param {string|number} universeId
 * @param {string|number} developerProductId
 * @returns {Promise<object>}
 */
async function getDeveloperProduct(universeId, developerProductId) {
  const { data } = await robloxRequest(
    'get',
    `https://apis.roblox.com/developer-products/v1/universes/${universeId}/developerproducts/${developerProductId}`,
  );
  return data;
}

/**
 * Read a Developer Product's price (in Robux).
 * @param {string|number} universeId
 * @param {string|number} developerProductId
 * @returns {Promise<number>}
 */
async function getDeveloperProductPrice(universeId, developerProductId) {
  const dp = await getDeveloperProduct(universeId, developerProductId);
  return Number(dp.priceInRobux ?? dp.PriceInRobux ?? 0);
}

/**
 * Set a Developer Product's price (in Robux).
 * @param {string|number} universeId
 * @param {string|number} developerProductId
 * @param {number} price
 * @returns {Promise<void>}
 */
async function setDeveloperProductPrice(universeId, developerProductId, price) {
  const dp = await getDeveloperProduct(universeId, developerProductId);
  await robloxRequest(
    'post',
    `https://apis.roblox.com/developer-products/v1/universes/${universeId}/developerproducts/${developerProductId}`,
    {
      name: dp.name,
      description: dp.description ?? '',
      priceInRobux: Math.max(1, Math.round(price)),
    },
  );
  logger.info(`Developer Product ${developerProductId} price set to ${price} Robux.`);
}

// ---------------------------------------------------------------------------
// Sale location (avatar / UGC asset "Sell in Marketplace" / "Sell in Experiences")
// ---------------------------------------------------------------------------

/**
 * Update where an avatar asset may be sold.
 *
 * Roblox sale-location types:
 *   ShopOnly                -> marketplace only
 *   ExperiencesById         -> only the listed experiences (no marketplace)
 *   ShopAndExperiencesById  -> marketplace + listed experiences
 *
 * To "disable Sell in Marketplace" and "enable Sell in Experiences" for the
 * single experience 15108736400, we use ExperiencesById.
 *
 * @param {string|number} assetId
 * @param {string|number} experienceId
 * @returns {Promise<void>}
 */
async function restrictSaleToExperience(assetId, experienceId) {
  await robloxRequest(
    'post',
    `https://itemconfiguration.roblox.com/v1/assets/${assetId}/sale-locations`,
    {
      saleLocationType: 'ExperiencesById',
      places: [Number(experienceId)],
      universeIds: [Number(experienceId)],
    },
  );
  logger.info(
    `Asset ${assetId} sale location restricted to experience ${experienceId} ` +
      '(marketplace disabled, experience sales enabled).',
  );
}

// ---------------------------------------------------------------------------
// Type-agnostic helpers driven by the product config object
// ---------------------------------------------------------------------------

/**
 * Read the current price of a product described by a config block.
 * @param {{robloxProductType:string,robloxProductId:string,universeId?:string|number}} product
 * @returns {Promise<number>}
 */
async function getProductPrice(product) {
  if (product.robloxProductType === 'developerProduct') {
    return getDeveloperProductPrice(product.universeId, product.robloxProductId);
  }
  return getGamePassPrice(product.robloxProductId);
}

/**
 * Set the price of a product described by a config block.
 * @param {{robloxProductType:string,robloxProductId:string,universeId?:string|number}} product
 * @param {number} price
 * @returns {Promise<void>}
 */
async function setProductPrice(product, price) {
  if (product.robloxProductType === 'developerProduct') {
    return setDeveloperProductPrice(product.universeId, product.robloxProductId, price);
  }
  return setGamePassPrice(product.robloxProductId, price);
}

module.exports = {
  validateAuth,
  getGamePassPrice,
  setGamePassPrice,
  getDeveloperProductPrice,
  setDeveloperProductPrice,
  restrictSaleToExperience,
  getProductPrice,
  setProductPrice,
};
