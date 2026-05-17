'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * SellAuth API client.
 *
 * Docs: https://docs.sellauth.com/
 * Authentication is a Bearer API key. All calls are scoped to a shop ID.
 */

const client = axios.create({
  baseURL: 'https://api.sellauth.com/v1',
  timeout: 15000,
  headers: {
    Authorization: `Bearer ${config.SELLAUTH_API_KEY}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Transparently retry on HTTP 429 (rate limit), honouring Retry-After.
client.interceptors.response.use(null, async (error) => {
  const cfg = error.config || {};
  const status = error.response?.status;

  if (status === 429 && (cfg.__retryCount || 0) < 3) {
    cfg.__retryCount = (cfg.__retryCount || 0) + 1;
    const retryAfter = Number(error.response.headers['retry-after']);
    const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 1500 * cfg.__retryCount;
    logger.warn(`SellAuth rate limited — retrying in ${waitMs}ms (attempt ${cfg.__retryCount}).`);
    await sleep(waitMs);
    return client.request(cfg);
  }
  return Promise.reject(error);
});

/**
 * Normalise a raw SellAuth invoice into the shape the bot consumes.
 * @param {object} raw
 * @returns {{id:string,status:string,email:string|null,items:Array<{productId:string,name:string,quantity:number}>}}
 */
function normaliseInvoice(raw) {
  const items = Array.isArray(raw.items) ? raw.items : [];
  return {
    id: String(raw.id),
    status: String(raw.status || '').toLowerCase(),
    email: raw.email || raw.customer_email || null,
    items: items.map((item) => ({
      productId: String(item.product_id ?? item.productId ?? ''),
      name: item.product?.name ?? item.name ?? 'Unknown product',
      quantity: Number(item.quantity ?? 1),
    })),
  };
}

/**
 * Fetch a single invoice by its ID.
 * @param {string} invoiceId
 * @returns {Promise<object|null>} normalised invoice, or null if not found
 */
async function getInvoiceById(invoiceId) {
  try {
    const { data } = await client.get(
      `/shops/${config.SELLAUTH_SHOP_ID}/invoices/${encodeURIComponent(invoiceId)}`,
    );
    const raw = data?.invoice ?? data?.data ?? data;
    if (!raw || !raw.id) return null;
    return normaliseInvoice(raw);
  } catch (err) {
    if (err.response?.status === 404) return null;
    logger.error(`SellAuth getInvoiceById failed for ${invoiceId}`, err);
    throw new Error('SellAuth API request failed while looking up the invoice.');
  }
}

/**
 * Find the most recent completed invoice for a customer email.
 * @param {string} email
 * @returns {Promise<object|null>} normalised invoice, or null if none found
 */
async function findInvoiceByEmail(email) {
  try {
    const { data } = await client.get(`/shops/${config.SELLAUTH_SHOP_ID}/invoices`, {
      params: { email, search: email, sort: 'created_at', direction: 'desc' },
    });

    const list = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.invoices)
        ? data.invoices
        : Array.isArray(data)
          ? data
          : [];

    const matches = list
      .map(normaliseInvoice)
      .filter((inv) => (inv.email || '').toLowerCase() === email.toLowerCase());

    if (matches.length === 0) return null;

    // Prefer a completed invoice; otherwise return the first match.
    return matches.find((inv) => inv.status === 'completed') || matches[0];
  } catch (err) {
    logger.error(`SellAuth findInvoiceByEmail failed for ${email}`, err);
    throw new Error('SellAuth API request failed while searching by email.');
  }
}

module.exports = { getInvoiceById, findInvoiceByEmail };
