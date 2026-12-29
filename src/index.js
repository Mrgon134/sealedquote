// SealedQuote core — zero runtime dependencies, Node >= 20, ESM.
//
// The missing negotiation layer for agentic commerce. ACP/UCP standardize
// catalog/cart/checkout, AP2 proves payment authorization, MCP connects
// tools — none of them is built for quote/negotiation. SealedQuote sits
// BEFORE checkout: a buyer agent sends an RFQ to many sellers, each seller
// replies with a sealed quote, negotiation is bounded to one round, an
// arbiter picks a winner (or no-deal) against the buyer's private ceiling,
// a human consents, and the deal hands off to the merchant's checkout.
// (Adapter roadmap only — this package does not claim ACP/UCP/AP2
// compliance.)
//
// Security model (read before exposing this to an agent):
// - Each seller's per-product price bounds (floor) are sealed inside a
//   store instance (private fields). They never appear in any output:
//   search, quote, RFQ response, negotiation, receipt, errors, or logs.
// - The buyer's ceiling is equally private: arbitrate() never echoes it
//   in results, errors, or logs, and a no-deal result reveals neither the
//   ceiling nor how far quotes were from it.
// - Negotiation is exactly ONE round per seller per product-id set for
//   the lifetime of a store, across every entry point (negotiation
//   session, RFQ, MCP). The lock key ignores rfq.id and quantities, so
//   varying either cannot reset the round. A second attempt throws.
//   This prevents binary-search probing of a seller's bounds. It only
//   holds while the SAME store instance is reused: whoever holds the
//   raw catalog (or can create fresh stores / restart the process) is
//   outside this boundary and can already see the floor.
// - A below-bound offer is never answered with a value derived from the
//   bound (a midpoint counter would reveal the bound exactly:
//   bound = 2*counter - list). The only counter is the seller's
//   pre-committed counterPrice from the catalog — a price the seller
//   has agreed in advance to disclose. Without one, the offer is
//   simply rejected (one bit: below bound), with no counter.
// - Checkout handoff is fail-closed: it requires consent === true
//   (boolean), and the agreed total must be either the list total or the
//   exact total produced by the single negotiation round for the same
//   items. Arbitrary totals are rejected, so handoff cannot be used as a
//   probing oracle.
// - No network calls, no payments, no automatic message sending. A
//   handoff only produces a checkout URL, a webhook payload object, or a
//   wa.me link that a human (or the merchant's own system) acts on.

import { createHash, timingSafeEqual } from 'node:crypto';

export const VERSION = '0.1.0';

export class SealedQuoteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SealedQuoteError';
    this.code = code;
  }
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const WHATSAPP_RE = /^[0-9]{8,15}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const HANDOFF_ADAPTERS = new Set(['whatsapp', 'checkout-url', 'webhook']);
const QUOTE_STATUSES = new Set(['quoted', 'accepted', 'countered', 'rejected', 'unavailable']);
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const CATALOG_ROOT_FIELDS = new Set(['shop', 'products', 'fictional', 'note']);
const CATALOG_SHOP_FIELDS = new Set(['id', 'name', 'currency', 'whatsapp', 'checkoutUrl', 'webhookUrl']);
const CATALOG_PRODUCT_FIELDS = new Set([
  'id', 'name', 'price', 'stock', 'description', 'floorPrice', 'maxDiscountPct', 'counterPrice',
]);
// Internal negotiation-lock probe used by negotiateWithSellers for its
// atomic pre-check. Symbol-keyed so it is not part of the public API.
const NEGOTIATION_STATE = Symbol('sealedquote.negotiationState');

function rejectUnknownFields(obj, allowed, where) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail('ERR_CATALOG', `${where} has an unknown field: ${key}`);
  }
}

function validateDisplayName(value, where) {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL_CHARS_RE.test(value)) {
    fail('ERR_CATALOG', `${where} must be a non-empty string without control characters or newlines`);
  }
  return value.trim();
}

function fail(code, message) {
  throw new SealedQuoteError(code, message);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function slugify(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'seller' : slug;
}

// Validate an https URL for checkout/webhook use. The URL itself is never
// echoed in error messages (it may carry credentials or tokens in query
// strings), and URLs with embedded credentials are rejected outright.
function validateHttpsUrl(value, code, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(code, `${label} must be an https URL string`);
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    fail(code, `${label} must be a valid https URL`);
  }
  if (url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '') {
    fail(code, `${label} must be an https URL without embedded credentials`);
  }
  return url;
}

// ---------------------------------------------------------------------------
// Catalog validation
// ---------------------------------------------------------------------------

/**
 * Validate a seller catalog object. Returns a normalized public summary
 * ({ shop, productCount }) that contains no seller bounds.
 * Throws SealedQuoteError with a generic message on any problem; messages
 * never echo bound field names or values.
 *
 * Catalog shape (strict: unknown fields at root/shop/product level are
 * rejected, so a typo like "floorprice" fails loudly instead of silently
 * dropping the seller's floor; root may also carry fictional/note):
 *   { shop: { id?, name, currency, whatsapp?, checkoutUrl?, webhookUrl? },
 *     products: [{ id, name, price, stock, description?,
 *                  floorPrice?, maxDiscountPct?, counterPrice? }] }
 * Prices are integers in the smallest currency unit (cents, rupiah, ...).
 * floorPrice / maxDiscountPct are the seller's sealed bounds (effective
 * bound = the more protective of the two). counterPrice is the seller's
 * PRE-COMMITTED counter: the one price below list the seller agrees in
 * advance to disclose when an offer comes in below the bound. It must
 * satisfy bound <= counterPrice <= price. Without it, below-bound offers
 * are rejected with no counter. A counter is never computed from the
 * bound, so it cannot be inverted to recover the floor.
 */
export function validateCatalog(catalog) {
  const { shop, table } = normalizeCatalog(catalog);
  return {
    shop: { id: shop.id, name: shop.name, currency: shop.currency },
    productCount: table.size,
  };
}

// Internal: validate + build the sealed product table. The returned
// structure holds bounds and must never be serialized to an agent.
function normalizeCatalog(catalog) {
  if (!isPlainObject(catalog)) fail('ERR_CATALOG', 'catalog must be an object');
  rejectUnknownFields(catalog, CATALOG_ROOT_FIELDS, 'catalog');
  if (catalog.fictional !== undefined && typeof catalog.fictional !== 'boolean') {
    fail('ERR_CATALOG', 'catalog.fictional must be a boolean when present');
  }
  if (catalog.note !== undefined && typeof catalog.note !== 'string') {
    fail('ERR_CATALOG', 'catalog.note must be a string when present');
  }
  const { shop, products } = catalog;
  if (!isPlainObject(shop)) fail('ERR_CATALOG', 'catalog.shop must be an object');
  rejectUnknownFields(shop, CATALOG_SHOP_FIELDS, 'catalog.shop');
  const shopName = validateDisplayName(shop.name, 'catalog.shop.name');
  if (shop.id !== undefined && (typeof shop.id !== 'string' || !SLUG_RE.test(shop.id))) {
    fail('ERR_CATALOG', 'catalog.shop.id must be a lowercase slug when present');
  }
  if (typeof shop.currency !== 'string' || !CURRENCY_RE.test(shop.currency)) {
    fail('ERR_CATALOG', 'catalog.shop.currency must be a 3-letter uppercase code');
  }
  if (shop.whatsapp !== undefined && (typeof shop.whatsapp !== 'string' || !WHATSAPP_RE.test(shop.whatsapp))) {
    fail('ERR_CATALOG', 'catalog.shop.whatsapp must be 8-15 digits, country code first, no plus sign');
  }
  let checkoutUrl;
  if (shop.checkoutUrl !== undefined) {
    checkoutUrl = validateHttpsUrl(shop.checkoutUrl, 'ERR_CATALOG', 'catalog.shop.checkoutUrl').href;
  }
  let webhookUrl;
  if (shop.webhookUrl !== undefined) {
    webhookUrl = validateHttpsUrl(shop.webhookUrl, 'ERR_CATALOG', 'catalog.shop.webhookUrl').href;
  }
  if (!Array.isArray(products) || products.length === 0) {
    fail('ERR_CATALOG', 'catalog.products must be a non-empty array');
  }

  const seen = new Set();
  const table = new Map();
  for (const [index, product] of products.entries()) {
    const where = `catalog.products[${index}]`;
    if (!isPlainObject(product)) fail('ERR_CATALOG', `${where} must be an object`);
    rejectUnknownFields(product, CATALOG_PRODUCT_FIELDS, where);
    if (typeof product.id !== 'string' || !SLUG_RE.test(product.id)) {
      fail('ERR_CATALOG', `${where}.id must be a lowercase slug`);
    }
    if (seen.has(product.id)) fail('ERR_CATALOG', `duplicate product id: ${product.id}`);
    seen.add(product.id);
    const productName = validateDisplayName(product.name, `${where}.name`);
    if (!isInt(product.price) || product.price <= 0) {
      fail('ERR_CATALOG', `${where}.price must be a positive integer (smallest currency unit)`);
    }
    if (!isInt(product.stock) || product.stock < 0) {
      fail('ERR_CATALOG', `${where}.stock must be a non-negative integer`);
    }
    if (
      product.description !== undefined &&
      (typeof product.description !== 'string' || CONTROL_CHARS_RE.test(product.description))
    ) {
      fail('ERR_CATALOG', `${where}.description must be a string without control characters or newlines`);
    }

    // Seller bounds (the sealed floor). Error messages stay generic.
    let bound = product.price; // no bounds configured -> no discount
    const hasFloor = product.floorPrice !== undefined;
    const hasPct = product.maxDiscountPct !== undefined;
    if (hasFloor) {
      if (!isInt(product.floorPrice) || product.floorPrice <= 0 || product.floorPrice > product.price) {
        fail('ERR_CATALOG', `${where} has invalid pricing configuration`);
      }
      bound = Math.min(bound, product.floorPrice);
    }
    if (hasPct) {
      const pct = product.maxDiscountPct;
      if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 90) {
        fail('ERR_CATALOG', `${where} has invalid pricing configuration`);
      }
      const pctBound = Math.ceil(product.price * (1 - pct / 100));
      bound = hasFloor ? Math.max(bound, pctBound) : pctBound;
    }
    // Effective bound: max of the two constraints when both are present
    // (the more protective one wins); never above list price.
    bound = Math.min(bound, product.price);

    // Pre-committed counter price (disclosable by design). Validated
    // against the effective bound so a counter can never undercut it.
    let counterPrice;
    if (product.counterPrice !== undefined) {
      if (!isInt(product.counterPrice) || product.counterPrice < bound || product.counterPrice > product.price) {
        fail('ERR_CATALOG', `${where} has invalid pricing configuration`);
      }
      counterPrice = product.counterPrice;
    }

    table.set(product.id, {
      id: product.id,
      name: productName,
      description: product.description?.trim() || undefined,
      price: product.price,
      stock: product.stock,
      bound,
      counterPrice,
    });
  }

  return {
    shop: {
      id: shop.id ?? slugify(shopName),
      name: shopName,
      currency: shop.currency,
      whatsapp: shop.whatsapp,
      checkoutUrl,
      webhookUrl,
    },
    table,
  };
}

// ---------------------------------------------------------------------------
// Items / RFQ validation
// ---------------------------------------------------------------------------

function normalizeItems(items) {
  let entries;
  if (Array.isArray(items)) {
    entries = items.map((item) => {
      if (!isPlainObject(item)) fail('ERR_ITEMS', 'each item must be an object {id, qty}');
      for (const key of Object.keys(item)) {
        if (key !== 'id' && key !== 'sku' && key !== 'qty') {
          fail('ERR_ITEMS', `item has an unknown field: ${key}`);
        }
      }
      if (item.id !== undefined && item.sku !== undefined) {
        fail('ERR_ITEMS', 'each item must set exactly one of id or sku');
      }
      return [item.id ?? item.sku, item.qty];
    });
  } else if (isPlainObject(items)) {
    entries = Object.entries(items);
  } else {
    fail('ERR_ITEMS', 'items must be an array of {id, qty} or an {id: qty} object');
  }
  if (entries.length === 0) fail('ERR_ITEMS', 'items must not be empty');

  const merged = new Map();
  for (const [id, qty] of entries) {
    if (typeof id !== 'string' || id === '') fail('ERR_ITEMS', 'item id must be a non-empty string');
    if (!isInt(qty) || qty <= 0) fail('ERR_ITEMS', `qty for ${id} must be a positive integer`);
    const mergedQty = (merged.get(id) ?? 0) + qty;
    if (!Number.isSafeInteger(mergedQty)) fail('ERR_ITEMS', `qty for ${id} overflows the safe integer range`);
    merged.set(id, mergedQty);
  }
  return [...merged.entries()]
    .map(([id, qty]) => ({ id, qty }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function itemsFingerprint(normalized) {
  return normalized.map((i) => `${i.id}:${i.qty}`).join(',');
}

/**
 * Validate an RFQ (request for quote) strictly and return its normalized
 * form: { id?, currency, items: [{ id, qty }] } with duplicate ids merged
 * and items sorted by id. Unknown fields are rejected.
 * RFQ shape: { id?, currency, items: [{ id|sku, qty }] }.
 */
export function validateRfq(rfq) {
  if (!isPlainObject(rfq)) fail('ERR_RFQ', 'rfq must be an object');
  for (const key of Object.keys(rfq)) {
    if (key !== 'id' && key !== 'currency' && key !== 'items') {
      fail('ERR_RFQ', `rfq has an unknown field: ${key}`);
    }
  }
  if (rfq.id !== undefined && (typeof rfq.id !== 'string' || rfq.id.trim() === '' || rfq.id.length > 128)) {
    fail('ERR_RFQ', 'rfq.id must be a non-empty string of at most 128 characters when present');
  }
  if (typeof rfq.currency !== 'string' || !CURRENCY_RE.test(rfq.currency)) {
    fail('ERR_RFQ', 'rfq.currency must be a 3-letter uppercase code');
  }
  if (!Array.isArray(rfq.items) || rfq.items.length === 0) {
    fail('ERR_RFQ', 'rfq.items must be a non-empty array');
  }
  const items = rfq.items.map((item, index) => {
    const where = `rfq.items[${index}]`;
    if (!isPlainObject(item)) fail('ERR_RFQ', `${where} must be an object {id|sku, qty}`);
    for (const key of Object.keys(item)) {
      if (key !== 'id' && key !== 'sku' && key !== 'qty') {
        fail('ERR_RFQ', `${where} has an unknown field: ${key}`);
      }
    }
    const hasId = item.id !== undefined;
    const hasSku = item.sku !== undefined;
    if (hasId === hasSku) fail('ERR_RFQ', `${where} must set exactly one of id or sku`);
    const id = hasId ? item.id : item.sku;
    if (typeof id !== 'string' || id.trim() === '' || id.length > 128) {
      fail('ERR_RFQ', `${where} id/sku must be a non-empty string`);
    }
    if (!isInt(item.qty) || item.qty <= 0) {
      fail('ERR_RFQ', `${where}.qty must be a positive integer`);
    }
    return { id, qty: item.qty };
  });
  return {
    ...(rfq.id !== undefined ? { id: rfq.id } : {}),
    currency: rfq.currency,
    items: normalizeItems(items),
  };
}

// ---------------------------------------------------------------------------
// Receipt (SHA-256 integrity hash over a canonical payload)
// ---------------------------------------------------------------------------

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

export const DEFAULT_RECEIPT_TTL_MS = 15 * 60 * 1000;

/**
 * Create a receipt: { payload, hash } where hash is SHA-256 over the
 * canonical JSON of payload (which includes issuedAt/expiresAt).
 * Note: this is an integrity hash, not a signature — anyone can recompute
 * it. It detects tampering only when the original hash is kept/compared
 * through a trusted channel. Do not treat it as proof of payment.
 */
export function createReceipt(payload, options = {}) {
  if (!isPlainObject(payload)) fail('ERR_RECEIPT', 'receipt payload must be an object');
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_RECEIPT_TTL_MS;
  if (!isInt(now) || now < 0) fail('ERR_RECEIPT', 'now must be a non-negative integer (epoch ms)');
  if (!isInt(ttlMs) || ttlMs <= 0) fail('ERR_RECEIPT', 'ttlMs must be a positive integer');
  if (!Number.isSafeInteger(now + ttlMs) || Number.isNaN(new Date(now + ttlMs).getTime())) {
    fail('ERR_RECEIPT', 'now + ttlMs is outside the representable date range');
  }
  const fullPayload = {
    ...payload,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
  const hash = createHash('sha256').update(canonicalize(fullPayload), 'utf8').digest('hex');
  return { payload: fullPayload, hash };
}

// Receipts issued slightly "in the future" (clock skew between issuer and
// verifier) are tolerated up to this allowance; beyond it, false.
const RECEIPT_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Verify a receipt's integrity hash and expiry. Returns true/false and
 * never throws: a malformed receipt or malformed options (now NaN, a
 * string, negative, fractional, ...) simply verify as false. Receipts
 * issued far in the future, or expiring at/before issuance, are false.
 */
export function verifyReceipt(receipt, options = {}) {
  try {
    if (!isPlainObject(options)) return false;
    if (!isPlainObject(receipt) || !isPlainObject(receipt.payload)) return false;
    if (typeof receipt.hash !== 'string' || !HASH_RE.test(receipt.hash)) return false;
    const now = options.now ?? Date.now();
    if (!isInt(now) || now < 0) return false;
    const issuedAt = Date.parse(receipt.payload.issuedAt);
    const expiresAt = Date.parse(receipt.payload.expiresAt);
    if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)) return false;
    if (expiresAt <= issuedAt) return false;
    if (issuedAt > now + RECEIPT_CLOCK_SKEW_MS) return false;
    if (now > expiresAt) return false;
    const expected = createHash('sha256')
      .update(canonicalize(receipt.payload), 'utf8')
      .digest();
    const given = Buffer.from(receipt.hash, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Handoff link builders
// ---------------------------------------------------------------------------

export function buildWhatsAppLink(whatsapp, message) {
  if (typeof whatsapp !== 'string' || !WHATSAPP_RE.test(whatsapp)) {
    fail('ERR_WHATSAPP', 'whatsapp must be 8-15 digits, country code first, no plus sign');
  }
  if (typeof message !== 'string' || message.trim() === '') {
    fail('ERR_WHATSAPP', 'message must be a non-empty string');
  }
  return `https://wa.me/${whatsapp}?text=${encodeURIComponent(message)}`;
}

/**
 * Build a merchant checkout URL carrying the receipt hash (and optionally
 * total/currency) as query parameters. Only https URLs are accepted;
 * javascript:, data:, http:, and credential-bearing URLs are rejected.
 * Nothing is fetched — a human or the merchant's system opens the URL.
 */
export function buildCheckoutUrl(checkoutUrl, receiptHash, options = {}) {
  const url = validateHttpsUrl(checkoutUrl, 'ERR_HANDOFF', 'checkoutUrl');
  if (typeof receiptHash !== 'string' || !HASH_RE.test(receiptHash)) {
    fail('ERR_HANDOFF', 'receipt hash must be a 64-character lowercase hex string');
  }
  url.searchParams.set('sealedquote_receipt', receiptHash);
  if (options.total !== undefined) {
    if (!isInt(options.total) || options.total <= 0) fail('ERR_HANDOFF', 'total must be a positive integer');
    url.searchParams.set('sq_total', String(options.total));
  }
  if (options.currency !== undefined) {
    if (typeof options.currency !== 'string' || !CURRENCY_RE.test(options.currency)) {
      fail('ERR_HANDOFF', 'currency must be a 3-letter uppercase code');
    }
    url.searchParams.set('sq_currency', options.currency);
  }
  return url.href;
}

// ---------------------------------------------------------------------------
// Store (one seller, sealed bounds)
// ---------------------------------------------------------------------------

class Store {
  #shop;
  #table;
  // Exact totals produced by negotiation, keyed by items fingerprint.
  // Handoff accepts only the list total or one of these exact totals.
  #negotiatedTotals = new Map();
  // Product ids this seller has already negotiated. The lock is per
  // product, not per product: any later round whose items include
  // an already-negotiated product is rejected, so subset/superset
  // filler items cannot reopen probing of the same floor.
  #negotiatedProductIds = new Set();

  constructor(catalog) {
    const { shop, table } = normalizeCatalog(catalog);
    this.#shop = shop;
    this.#table = table;
  }

  get sellerId() {
    return this.#shop.id;
  }

  get shop() {
    return { id: this.#shop.id, name: this.#shop.name, currency: this.#shop.currency };
  }

  searchProducts(query = '', options = {}) {
    if (typeof query !== 'string') fail('ERR_SEARCH', 'query must be a string');
    const needle = query.trim().toLowerCase();
    const inStockOnly = options.inStockOnly === true;
    const results = [];
    for (const product of this.#table.values()) {
      if (inStockOnly && product.stock === 0) continue;
      const haystack = `${product.id} ${product.name} ${product.description ?? ''}`.toLowerCase();
      if (needle !== '' && !haystack.includes(needle)) continue;
      results.push({
        id: product.id,
        name: product.name,
        ...(product.description ? { description: product.description } : {}),
        price: product.price,
        stock: product.stock,
        currency: this.#shop.currency,
      });
    }
    return results;
  }

  // Internal quote computation; boundTotal stays sealed inside the store.
  #computeQuote(items) {
    const normalized = normalizeItems(items);
    const lines = [];
    let subtotal = 0;
    let boundTotal = 0;
    let counterTotal = 0; // null when any item lacks a pre-committed counter
    for (const { id, qty } of normalized) {
      const product = this.#table.get(id);
      if (!product) fail('ERR_ITEMS', `unknown product id: ${id}`);
      if (qty > product.stock) {
        fail('ERR_STOCK', `insufficient stock for ${id}: requested ${qty}, available ${product.stock}`);
      }
      const lineTotal = product.price * qty;
      const boundLine = product.bound * qty;
      if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(boundLine)) {
        fail('ERR_ITEMS', 'quote total overflows the safe integer range');
      }
      subtotal += lineTotal;
      boundTotal += boundLine;
      if (counterTotal !== null) {
        if (product.counterPrice === undefined) {
          counterTotal = null;
        } else {
          counterTotal += product.counterPrice * qty;
          if (!Number.isSafeInteger(counterTotal)) {
            fail('ERR_ITEMS', 'quote total overflows the safe integer range');
          }
        }
      }
      if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(boundTotal)) {
        fail('ERR_ITEMS', 'quote total overflows the safe integer range');
      }
      lines.push({ id, name: product.name, qty, unitPrice: product.price, lineTotal });
    }
    return { normalized, lines, subtotal, boundTotal, counterTotal };
  }

  getQuote(items) {
    const { lines, subtotal } = this.#computeQuote(items);
    return {
      shop: this.shop,
      sellerId: this.sellerId,
      currency: this.#shop.currency,
      items: lines,
      subtotal,
      total: subtotal,
    };
  }

  // Internal (symbol-keyed, not public API): has this store already used
  // its one round for the product-id set in `items`? Used by
  // negotiateWithSellers to pre-check every seller before consuming any.
  [NEGOTIATION_STATE](items) {
    return normalizeItems(items).some(({ id }) => this.#negotiatedProductIds.has(id));
  }

  /**
   * Start the single negotiation round for a set of items.
   * The round is locked per product-id set for this store's lifetime and
   * shared with negotiateRfq/MCP: creating a second session for the same
   * product (any quantities, any rfq.id, any subset/superset items) after a round was used
   * throws ERR_NEGOTIATION_ROUND_EXCEEDED, and two sessions created up
   * front cannot both negotiate. Reuse ONE long-lived store per seller
   * on the owner side; a fresh store (or process restart) resets the
   * lock, so never hand catalogs/stores to an untrusted agent.
   *
   * Outcomes: offer >= list -> accepted at list; bound <= offer < list
   * -> accepted at the offer; offer < bound -> countered at the
   * seller's pre-committed counterTotal (only when every item has a
   * counterPrice and it totals below list), otherwise rejected with no
   * counter and no agreedTotal. A counter is never derived from the
   * bound, so it cannot be inverted to recover the floor.
   */
  createNegotiationSession(items) {
    const quote = this.#computeQuote(items);
    const lockIds = quote.normalized.map(({ id }) => id);
    const lockHeld = () => lockIds.some((id) => this.#negotiatedProductIds.has(id));
    if (lockHeld()) {
      fail(
        'ERR_NEGOTIATION_ROUND_EXCEEDED',
        'negotiation is limited to one round per seller per product',
      );
    }
    const fingerprint = itemsFingerprint(quote.normalized);
    let used = false;
    const store = this;
    return {
      quote: {
        shop: this.shop,
        sellerId: this.sellerId,
        currency: this.#shop.currency,
        items: quote.lines,
        subtotal: quote.subtotal,
        total: quote.subtotal,
      },
      negotiate(offer) {
        if (used || lockHeld()) {
          fail(
            'ERR_NEGOTIATION_ROUND_EXCEEDED',
            'negotiation is limited to one round per seller per product',
          );
        }
        if (!isInt(offer) || offer <= 0) {
          // Invalid input does not consume the round and reveals nothing.
          fail('ERR_OFFER', 'offer must be a positive integer total in the smallest currency unit');
        }
        used = true;
        for (const id of lockIds) store.#negotiatedProductIds.add(id);
        const listTotal = quote.subtotal;
        const boundTotal = quote.boundTotal;
        let result;
        if (offer >= listTotal) {
          // Never raise the price above list, even if offered more.
          result = { status: 'accepted', agreedTotal: listTotal };
        } else if (offer >= boundTotal) {
          result = { status: 'accepted', agreedTotal: offer };
        } else if (quote.counterTotal !== null && quote.counterTotal < listTotal) {
          // Pre-committed counter only. counterTotal is a function of the
          // catalog counterPrice values the seller agreed to disclose —
          // never of the bound — so two catalogs with different floors
          // but the same counterPrice produce the identical counter.
          result = {
            status: 'countered',
            counterTotal: quote.counterTotal,
            agreedTotal: quote.counterTotal,
          };
        } else {
          // No pre-committed counter: reject without one. This reveals
          // only the single inherent bit "offer was below the bound".
          result = { status: 'rejected' };
        }
        if (result.agreedTotal !== undefined) {
          store.#recordNegotiated(fingerprint, result.agreedTotal);
        }
        return {
          ...result,
          round: 1,
          sellerId: store.sellerId,
          listTotal,
          currency: store.#shop.currency,
          items: quote.lines,
        };
      },
    };
  }

  #recordNegotiated(fingerprint, total) {
    this.#negotiatedTotals.set(fingerprint, total);
  }

  // Sealed quote for an RFQ, or an unavailable marker. Never throws for a
  // seller that simply cannot fulfil the RFQ (unknown item, low stock,
  // currency mismatch); throws only for a malformed RFQ.
  respondToRfq(rfqInput, sellerId = this.sellerId) {
    const rfq = validateRfq(rfqInput);
    const base = {
      sellerId,
      ...(rfq.id !== undefined ? { rfqId: rfq.id } : {}),
      currency: rfq.currency,
    };
    if (rfq.currency !== this.#shop.currency) {
      return { ...base, status: 'unavailable', reason: 'currency-mismatch' };
    }
    let quote;
    try {
      quote = this.#computeQuote(rfq.items);
    } catch (err) {
      if (err instanceof SealedQuoteError && err.code === 'ERR_ITEMS') {
        return { ...base, status: 'unavailable', reason: 'item-unavailable' };
      }
      if (err instanceof SealedQuoteError && err.code === 'ERR_STOCK') {
        return { ...base, status: 'unavailable', reason: 'insufficient-stock' };
      }
      throw err;
    }
    return {
      ...base,
      status: 'quoted',
      items: quote.lines,
      listTotal: quote.subtotal,
      total: quote.subtotal,
    };
  }

  /**
   * The single negotiation round with this seller for an RFQ's product
   * set. The lock ignores rfq.id and quantities (and is shared with
   * createNegotiationSession/MCP), so varying either cannot reset the
   * round: a second attempt throws ERR_NEGOTIATION_ROUND_EXCEEDED.
   * Unavailable sellers return an unavailable quote instead of throwing
   * and do not consume the round. A rejected quote carries listTotal
   * but no total/counter.
   */
  negotiateRfq(rfqInput, offer, sellerId = this.sellerId) {
    const rfq = validateRfq(rfqInput);
    const sealed = this.respondToRfq(rfq, sellerId);
    if (sealed.status === 'unavailable') return sealed;
    // createNegotiationSession enforces the per-product lock; negotiate()
    // validates the offer without consuming anything when it is malformed.
    const result = this.createNegotiationSession(rfq.items).negotiate(offer);
    return {
      sellerId,
      ...(rfq.id !== undefined ? { rfqId: rfq.id } : {}),
      status: result.status,
      round: 1,
      currency: rfq.currency,
      items: result.items,
      listTotal: result.listTotal,
      ...(result.agreedTotal !== undefined ? { total: result.agreedTotal } : {}),
    };
  }

  /**
   * Build the checkout handoff for an agreed deal. Fail-closed:
   * - consent must be exactly boolean true, anything else throws. (It is
   *   a flag the CALLER sets after real human consent; the library
   *   cannot verify a human actually consented — wire it to your own
   *   confirmation UI, never straight from agent/tool input.)
   * - agreedTotal (default: list total) must equal the list total or the
   *   exact total from this store's negotiation for the same items.
   *   Arbitrary totals are rejected, so handoff is not a probing oracle.
   * - checkout/webhook URLs come ONLY from the seller catalog
   *   (shop.checkoutUrl / shop.webhookUrl). A checkoutUrl or webhookUrl
   *   in the request is rejected outright: the party requesting handoff
   *   must not be able to redirect the buyer (or the receipt payload)
   *   to an attacker URL. Unknown request fields are rejected too.
   * Adapters (request.adapter, default 'whatsapp'):
   * - 'checkout-url': catalog shop.checkoutUrl + receipt hash parameter.
   * - 'webhook': returns a payload object { event, receipt, order } only
   *   (plus catalog shop.webhookUrl when configured). It is NEVER sent
   *   automatically; there is no fetch in this package.
   * - 'whatsapp': wa.me link (regional adapter) for shops that take
   *   orders over WhatsApp; requires shop.whatsapp in the catalog.
   * Nothing is sent or paid anywhere; a human acts on the result.
   */
  createOrderHandoff(request = {}) {
    if (!isPlainObject(request)) fail('ERR_HANDOFF', 'handoff request must be an object');
    if (request.consent !== true) {
      fail('ERR_CONSENT', 'explicit human consent (consent: true) is required before checkout handoff');
    }
    if (request.checkoutUrl !== undefined || request.webhookUrl !== undefined) {
      fail(
        'ERR_HANDOFF',
        'checkoutUrl/webhookUrl must come from the seller catalog (shop.checkoutUrl / shop.webhookUrl); request overrides are not accepted',
      );
    }
    for (const key of Object.keys(request)) {
      if (!['items', 'consent', 'agreedTotal', 'adapter', 'now', 'receiptTtlMs'].includes(key)) {
        fail('ERR_HANDOFF', `handoff request has an unknown field: ${key}`);
      }
    }
    const adapter = request.adapter ?? 'whatsapp';
    if (!HANDOFF_ADAPTERS.has(adapter)) {
      fail('ERR_HANDOFF', 'adapter must be one of: whatsapp, checkout-url, webhook');
    }
    const quote = this.#computeQuote(request.items);
    const listTotal = quote.subtotal;
    const agreedTotal = request.agreedTotal ?? listTotal;
    if (!isInt(agreedTotal) || agreedTotal <= 0) {
      fail('ERR_HANDOFF', 'agreedTotal must be a positive integer');
    }
    const negotiated = this.#negotiatedTotals.get(itemsFingerprint(quote.normalized));
    if (agreedTotal !== listTotal && agreedTotal !== negotiated) {
      fail('ERR_HANDOFF', 'agreedTotal must be the list total or the negotiated total for these items');
    }
    // Defense in depth: the checks above already imply this, but the
    // invariant "never below the seller's bound" is enforced explicitly.
    if (agreedTotal < quote.boundTotal) {
      fail('ERR_HANDOFF', 'agreedTotal is outside the accepted range');
    }

    // Validate adapter configuration before issuing a receipt.
    let checkoutUrl;
    let webhookUrl;
    if (adapter === 'whatsapp' && this.#shop.whatsapp === undefined) {
      fail('ERR_HANDOFF', 'whatsapp handoff is not configured for this seller');
    }
    if (adapter === 'checkout-url') {
      checkoutUrl = this.#shop.checkoutUrl;
      if (checkoutUrl === undefined) {
        fail('ERR_HANDOFF', 'checkout-url handoff requires shop.checkoutUrl in the seller catalog');
      }
    }
    if (adapter === 'webhook') {
      webhookUrl = this.#shop.webhookUrl; // catalog-only; may be undefined
    }

    const currency = this.#shop.currency;
    const receipt = createReceipt(
      {
        sellerId: this.sellerId,
        shop: this.#shop.name,
        currency,
        items: quote.lines.map(({ id, qty, unitPrice, lineTotal }) => ({ id, qty, unitPrice, lineTotal })),
        listTotal,
        total: agreedTotal,
      },
      { now: request.now, ttlMs: request.receiptTtlMs },
    );

    const base = {
      adapter,
      sellerId: this.sellerId,
      shop: this.shop,
      currency,
      items: quote.lines,
      listTotal,
      total: agreedTotal,
      receipt,
    };

    if (adapter === 'checkout-url') {
      return {
        ...base,
        checkoutUrl: buildCheckoutUrl(checkoutUrl, receipt.hash, { total: agreedTotal, currency }),
      };
    }
    if (adapter === 'webhook') {
      return {
        ...base,
        ...(webhookUrl !== undefined ? { webhookUrl } : {}),
        // Payload only. delivered:false is explicit: SealedQuote never
        // sends this; the merchant/buyer system delivers it itself.
        delivered: false,
        webhookPayload: {
          event: 'sealedquote.handoff.created',
          receipt,
          order: {
            sellerId: this.sellerId,
            shop: this.#shop.name,
            currency,
            items: quote.lines,
            listTotal,
            total: agreedTotal,
          },
        },
      };
    }
    const lines = [
      `Halo ${this.#shop.name}, saya mau pesan:`,
      ...quote.lines.map((l) => `- ${l.name} x${l.qty} = ${currency} ${l.lineTotal}`),
      `Total: ${currency} ${agreedTotal}`,
      `Receipt: ${receipt.hash}`,
      `Berlaku sampai: ${receipt.payload.expiresAt}`,
    ];
    const message = lines.join('\n');
    return {
      ...base,
      message,
      whatsappUrl: buildWhatsAppLink(this.#shop.whatsapp, message),
    };
  }
}

/** Create a seller store with sealed bounds from a catalog object. */
export function createStore(catalog) {
  return new Store(catalog);
}

// ---------------------------------------------------------------------------
// Multi-seller RFQ, negotiation, and arbiter
// ---------------------------------------------------------------------------

function normalizeSellerEntry(entry, { allowCatalog = true } = {}) {
  if (entry instanceof Store) return { sellerId: entry.sellerId, store: entry };
  if (isPlainObject(entry)) {
    for (const key of Object.keys(entry)) {
      if (key !== 'sellerId' && key !== 'store' && key !== 'catalog') {
        fail('ERR_SELLERS', `seller entry has an unknown field: ${key}`);
      }
    }
    if (entry.catalog !== undefined && !allowCatalog) {
      // A { catalog } entry would build a fresh store per call, resetting
      // the one-round negotiation lock. Negotiation requires a persistent
      // store: createStore(catalog) ONCE, keep it, pass it every time.
      fail(
        'ERR_SELLERS',
        'negotiation requires a persistent store: pass createStore(catalog) created once and reused; { catalog } entries are rejected because a fresh store would reset the one-round limit',
      );
    }
    const store = entry.store instanceof Store
      ? entry.store
      : isPlainObject(entry.catalog)
        ? createStore(entry.catalog)
        : undefined;
    if (store !== undefined) {
      const sellerId = entry.sellerId ?? store.sellerId;
      if (typeof sellerId !== 'string' || sellerId.trim() === '' || CONTROL_CHARS_RE.test(sellerId) || sellerId.length > 128) {
        fail('ERR_SELLERS', 'sellerId must be a non-empty string without control characters');
      }
      return { sellerId, store };
    }
  }
  fail('ERR_SELLERS', 'each seller must be a store or { sellerId?, store } or { sellerId?, catalog }');
}

function normalizeSellers(sellers, options) {
  if (!Array.isArray(sellers) || sellers.length === 0) {
    fail('ERR_SELLERS', 'sellers must be a non-empty array');
  }
  const entries = sellers.map((entry) => normalizeSellerEntry(entry, options));
  const seen = new Set();
  for (const { sellerId } of entries) {
    if (seen.has(sellerId)) fail('ERR_SELLERS', `duplicate sellerId: ${sellerId}`);
    seen.add(sellerId);
  }
  return entries;
}

/**
 * Send an RFQ to many sellers. Each seller replies with a sealed quote
 * ({ sellerId, status: 'quoted', listTotal, total, currency, items }) or
 * { sellerId, status: 'unavailable', reason }. Floors/bounds never appear.
 * Sellers: store instances, { sellerId?, store }, or { sellerId?, catalog }.
 * ({ catalog } is fine here — quoting reveals list totals only — but NOT
 * for negotiation; see negotiateWithSellers.)
 */
export function requestQuotes(sellers, rfqInput) {
  const rfq = validateRfq(rfqInput);
  const entries = normalizeSellers(sellers);
  return {
    ...(rfq.id !== undefined ? { rfqId: rfq.id } : {}),
    currency: rfq.currency,
    quotes: entries.map(({ sellerId, store }) => store.respondToRfq(rfq, sellerId)),
  };
}

/**
 * One negotiation round with a single seller for an RFQ. See
 * Store.negotiateRfq. The seller must be a persistent store (or
 * { sellerId?, store }); { catalog } is rejected (fresh store per call
 * would reset the one-round lock).
 */
export function negotiateWithSeller(seller, rfqInput, offer) {
  const { sellerId, store } = normalizeSellerEntry(seller, { allowCatalog: false });
  return store.negotiateRfq(rfqInput, offer, sellerId);
}

/**
 * One negotiation round with every seller for the same RFQ and offer
 * total. Sellers must be persistent stores (or { sellerId?, store });
 * { catalog } entries are rejected. Unavailable sellers pass through as
 * unavailable quotes and do not consume their round.
 *
 * Atomic pre-check: the offer and EVERY seller's round availability are
 * validated before any seller's round is consumed, so one locked seller
 * (or a duplicated store instance) cannot leave the others half-negotiated.
 */
export function negotiateWithSellers(sellers, rfqInput, offer) {
  const rfq = validateRfq(rfqInput);
  const entries = normalizeSellers(sellers, { allowCatalog: false });
  if (!isInt(offer) || offer <= 0) {
    fail('ERR_OFFER', 'offer must be a positive integer total in the smallest currency unit');
  }
  const willNegotiate = new Set();
  for (const { store } of entries) {
    if (store.respondToRfq(rfq).status === 'unavailable') continue;
    if (willNegotiate.has(store) || store[NEGOTIATION_STATE](rfq.items)) {
      fail(
        'ERR_NEGOTIATION_ROUND_EXCEEDED',
        'negotiation is limited to one round per seller per product',
      );
    }
    willNegotiate.add(store);
  }
  return {
    ...(rfq.id !== undefined ? { rfqId: rfq.id } : {}),
    currency: rfq.currency,
    quotes: entries.map(({ sellerId, store }) => store.negotiateRfq(rfq, offer, sellerId)),
  };
}

function sanitizeQuote(quote) {
  const clean = { sellerId: quote.sellerId, status: quote.status };
  if (typeof quote.rfqId === 'string') clean.rfqId = quote.rfqId;
  if (typeof quote.currency === 'string') clean.currency = quote.currency;
  if (isInt(quote.listTotal)) clean.listTotal = quote.listTotal;
  if (isInt(quote.total)) clean.total = quote.total;
  if (isInt(quote.round)) clean.round = quote.round;
  if (Array.isArray(quote.items)) {
    clean.items = quote.items
      .filter(isPlainObject)
      .map((line) => {
        const item = {};
        if (typeof line.id === 'string') item.id = line.id;
        if (typeof line.name === 'string') item.name = line.name;
        if (isInt(line.qty)) item.qty = line.qty;
        if (isInt(line.unitPrice)) item.unitPrice = line.unitPrice;
        if (isInt(line.lineTotal)) item.lineTotal = line.lineTotal;
        return item;
      });
  }
  return clean;
}

/**
 * Arbiter: pick the cheapest eligible quote at or under the buyer's
 * private ceiling. The ceiling NEVER appears in the result or in error
 * messages. When every quote is above the ceiling (or none is eligible)
 * the result is { status: 'no-deal' } with counts only — it reveals
 * neither the ceiling nor the distance to it. Ties break deterministically
 * by total, then sellerId. 'rejected' and 'unavailable' quotes are
 * ineligible.
 *
 * TRUST BOUNDARY: arbitrate() validates quote CONSISTENCY (one shared
 * currency on every quote, one shared rfqId, safe-integer positive
 * totals, valid statuses, no total on rejected/unavailable), but it
 * cannot verify AUTHENTICITY. A forged quote with total 1 would win.
 * Only pass quotes produced internally by requestQuotes /
 * negotiateWithSellers in the same trusted process — never quote objects
 * supplied by an untrusted client/agent. Likewise, calling arbitrate
 * repeatedly with varying quotes against a secret ceiling is a
 * binary-search oracle for that ceiling: arbitrate once per RFQ and
 * rate-limit at your transport layer.
 */
export function arbitrate(quotes, options = {}) {
  const ceiling = isPlainObject(options) ? options.ceiling : undefined;
  if (!isInt(ceiling) || ceiling <= 0) {
    // Generic on purpose: the ceiling value is never echoed.
    fail('ERR_ARBITER', 'ceiling must be a positive integer total in the smallest currency unit');
  }
  if (!Array.isArray(quotes) || quotes.length === 0) {
    fail('ERR_ARBITER', 'quotes must be a non-empty array');
  }
  const seen = new Set();
  const eligible = [];
  let currency;
  let rfqId;
  let rfqIdSeen = false;
  for (const quote of quotes) {
    if (!isPlainObject(quote)) fail('ERR_ARBITER', 'each quote must be an object');
    if (typeof quote.sellerId !== 'string' || quote.sellerId.trim() === '') {
      fail('ERR_ARBITER', 'each quote must have a sellerId');
    }
    if (seen.has(quote.sellerId)) fail('ERR_ARBITER', `duplicate quote for sellerId: ${quote.sellerId}`);
    seen.add(quote.sellerId);
    if (!QUOTE_STATUSES.has(quote.status)) {
      fail('ERR_ARBITER', 'each quote status must be quoted, accepted, countered, rejected, or unavailable');
    }
    // Currency is mandatory and identical on every quote (ineligible ones
    // included), so totals are never compared across currencies.
    if (typeof quote.currency !== 'string' || !CURRENCY_RE.test(quote.currency)) {
      fail('ERR_ARBITER', 'each quote must carry a 3-letter uppercase currency code');
    }
    if (currency === undefined) currency = quote.currency;
    else if (quote.currency !== currency) fail('ERR_ARBITER', 'all quotes must share one currency');
    // rfqId: all quotes carry the same one, or none carries any.
    if (quote.rfqId !== undefined && (typeof quote.rfqId !== 'string' || quote.rfqId === '')) {
      fail('ERR_ARBITER', 'quote rfqId must be a non-empty string when present');
    }
    if (!rfqIdSeen) {
      rfqId = quote.rfqId;
      rfqIdSeen = true;
    } else if (quote.rfqId !== rfqId) {
      fail('ERR_ARBITER', 'all quotes must belong to the same RFQ');
    }
    if (quote.round !== undefined && quote.round !== 1) {
      fail('ERR_ARBITER', 'quote round must be 1 when present');
    }
    if (quote.listTotal !== undefined && (!isInt(quote.listTotal) || quote.listTotal <= 0)) {
      fail('ERR_ARBITER', 'quote listTotal must be a positive safe integer when present');
    }
    if (quote.status === 'unavailable' || quote.status === 'rejected') {
      if (quote.total !== undefined) {
        fail('ERR_ARBITER', 'rejected/unavailable quotes must not carry a total');
      }
      continue;
    }
    if (!isInt(quote.total) || quote.total <= 0) {
      fail('ERR_ARBITER', 'each eligible quote must have a positive safe-integer total');
    }
    if (quote.listTotal !== undefined && quote.total > quote.listTotal) {
      fail('ERR_ARBITER', 'quote total must not exceed its listTotal');
    }
    eligible.push(quote);
  }

  const considered = quotes.length;
  if (eligible.length === 0) return { status: 'no-deal', considered, eligible: 0 };
  const ranked = [...eligible].sort((a, b) => {
    if (a.total !== b.total) return a.total - b.total;
    return a.sellerId < b.sellerId ? -1 : a.sellerId > b.sellerId ? 1 : 0;
  });
  const best = ranked[0];
  if (best.total > ceiling) return { status: 'no-deal', considered, eligible: eligible.length };
  return {
    status: 'winner',
    considered,
    eligible: eligible.length,
    currency,
    winner: sanitizeQuote(best),
  };
}

// ---------------------------------------------------------------------------
// Standalone convenience wrappers (owner-side; each call builds a fresh
// store, so do NOT expose these directly to an untrusted agent — use one
// long-lived store or the MCP server, where the one-round rule holds).
// ---------------------------------------------------------------------------

export function searchProducts(catalog, query = '', options = {}) {
  return createStore(catalog).searchProducts(query, options);
}

export function getQuote(catalog, items) {
  return createStore(catalog).getQuote(items);
}
