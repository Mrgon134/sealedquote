// SealedQuote type definitions (hand-written, zero runtime dependencies).
// The missing negotiation layer for agentic commerce: RFQ -> sealed quotes
// -> one negotiation round -> arbiter (private ceiling) -> human consent
// -> receipt -> checkout handoff. Amounts are integers in the smallest
// currency unit (cents, rupiah, ...).

export const VERSION: string;
export const DEFAULT_RECEIPT_TTL_MS: number;

export class SealedQuoteError extends Error {
  name: 'SealedQuoteError';
  code: string;
  constructor(code: string, message: string);
}

// ---------------------------------------------------------------------------
// Catalog (seller side)
// ---------------------------------------------------------------------------

export interface CatalogShop {
  /** Lowercase slug. Defaults to a slug derived from the shop name. */
  id?: string;
  name: string;
  /** 3-letter uppercase currency code, e.g. "USD". */
  currency: string;
  /** Optional WhatsApp number: 8-15 digits, country code first, no "+". */
  whatsapp?: string;
  /**
   * Optional merchant https checkout URL for the checkout-url adapter.
   * Catalog-only: handoff requests cannot override it.
   */
  checkoutUrl?: string;
  /**
   * Optional https URL the webhook payload is intended for (payload is
   * never sent automatically). Catalog-only, like checkoutUrl.
   */
  webhookUrl?: string;
}

export interface CatalogProduct {
  /** Lowercase slug; this is the id/sku buyers reference in an RFQ. */
  id: string;
  name: string;
  /** List price, positive integer in the smallest currency unit. */
  price: number;
  stock: number;
  description?: string;
  /** Sealed seller floor. Never appears in any output. */
  floorPrice?: number;
  /** Sealed seller bound: max discount percent, 0-90. Never disclosed. */
  maxDiscountPct?: number;
  /**
   * Pre-committed counter price: the one below-list price the seller
   * agrees in advance to disclose when an offer is below the sealed
   * bound. Must satisfy bound <= counterPrice <= price (bound = the more
   * protective of floorPrice / maxDiscountPct). A counter is NEVER
   * computed from the bound, so it cannot be inverted to recover the
   * floor. Omit it and below-bound offers are rejected with no counter.
   */
  counterPrice?: number;
}

export interface Catalog {
  shop: CatalogShop;
  products: CatalogProduct[];
  /** Marker for fictional example catalogs. */
  fictional?: boolean;
  note?: string;
  // Strict validation: unknown fields at root/shop/product level are
  // rejected at runtime (a "floorprice" typo fails loudly).
}

export interface CatalogSummary {
  shop: { id: string; name: string; currency: string };
  productCount: number;
}

export function validateCatalog(catalog: Catalog): CatalogSummary;

// ---------------------------------------------------------------------------
// Items, quotes, RFQ
// ---------------------------------------------------------------------------

export interface ItemRequest {
  id?: string;
  sku?: string;
  qty: number;
}

export type ItemsInput = ItemRequest[] | Record<string, number>;

export interface QuoteLine {
  id: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface ShopSummary {
  id: string;
  name: string;
  currency: string;
}

export interface Quote {
  shop: ShopSummary;
  sellerId: string;
  currency: string;
  items: QuoteLine[];
  subtotal: number;
  total: number;
}

export interface Rfq {
  id?: string;
  currency: string;
  items: ItemRequest[];
}

export interface NormalizedRfq {
  id?: string;
  currency: string;
  items: Array<{ id: string; qty: number }>;
}

export function validateRfq(rfq: Rfq): NormalizedRfq;

export type QuoteStatus = 'quoted' | 'accepted' | 'countered' | 'rejected' | 'unavailable';
export type UnavailableReason = 'currency-mismatch' | 'item-unavailable' | 'insufficient-stock';

export interface SealedQuote {
  sellerId: string;
  rfqId?: string;
  status: QuoteStatus;
  reason?: UnavailableReason;
  currency: string;
  items?: QuoteLine[];
  listTotal?: number;
  /**
   * Agreed/quoted total. Absent when status is "unavailable" or
   * "rejected" (below-bound offer with no pre-committed counter).
   */
  total?: number;
  round?: 1;
}

export interface QuotesResult {
  rfqId?: string;
  currency: string;
  quotes: SealedQuote[];
}

/**
 * A seller entry: a store, or { sellerId?, store }, or { sellerId?, catalog }.
 * The { catalog } form is accepted by requestQuotes only; negotiation
 * rejects it (a fresh store per call would reset the one-round lock).
 */
export type SellerEntry =
  | Store
  | { sellerId?: string; store: Store }
  | { sellerId?: string; catalog: Catalog };

/** Seller entry for negotiation: a persistent store, reused across calls. */
export type NegotiatingSellerEntry = Store | { sellerId?: string; store: Store };

export function requestQuotes(sellers: SellerEntry[], rfq: Rfq): QuotesResult;
/**
 * One negotiation round for the RFQ's product-id set. The lock ignores
 * rfq.id and quantities and is shared with createNegotiationSession/MCP;
 * a second round for the same product on the same store throws
 * ERR_NEGOTIATION_ROUND_EXCEEDED.
 */
export function negotiateWithSeller(
  seller: NegotiatingSellerEntry,
  rfq: Rfq,
  offer: number,
): SealedQuote;
/**
 * One round per seller, with an atomic pre-check: every seller's round
 * availability is validated before any round is consumed.
 */
export function negotiateWithSellers(
  sellers: NegotiatingSellerEntry[],
  rfq: Rfq,
  offer: number,
): QuotesResult;

// ---------------------------------------------------------------------------
// Arbiter (buyer ceiling is private and never echoed)
// ---------------------------------------------------------------------------

export interface ArbitrateOptions {
  /** Private buyer ceiling total. Never appears in results or errors. */
  ceiling: number;
}

export type ArbitrationResult =
  | {
      status: 'winner';
      considered: number;
      eligible: number;
      currency?: string;
      winner: SealedQuote;
    }
  | { status: 'no-deal'; considered: number; eligible: number };

/**
 * Pick the cheapest eligible quote at/under the private ceiling (never
 * echoed); rejected/unavailable quotes are ineligible. Validates quote
 * consistency (shared currency + rfqId, safe-integer totals, valid
 * statuses) but NOT authenticity: a forged quote with total 1 would win.
 * Only pass quotes from requestQuotes/negotiateWithSellers in the same
 * trusted process, never untrusted client-supplied quote objects.
 * Repeated arbitration against a secret ceiling is a binary-search
 * oracle — arbitrate once per RFQ and rate-limit at your transport.
 */
export function arbitrate(quotes: SealedQuote[], options: ArbitrateOptions): ArbitrationResult;

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

export interface Receipt {
  payload: Record<string, unknown> & { issuedAt: string; expiresAt: string };
  /** SHA-256 hex over the canonical JSON of payload. Integrity, not a signature. */
  hash: string;
}

export function createReceipt(
  payload: Record<string, unknown>,
  options?: { now?: number; ttlMs?: number },
): Receipt;

/**
 * Verify integrity hash + expiry. Never throws: malformed receipt or
 * options (now NaN/string/negative/...) return false, as do receipts
 * issued far in the future or expiring at/before issuance.
 */
export function verifyReceipt(receipt: unknown, options?: { now?: number }): boolean;

// ---------------------------------------------------------------------------
// Handoff adapters
// ---------------------------------------------------------------------------

export type HandoffAdapter = 'whatsapp' | 'checkout-url' | 'webhook';

export interface HandoffRequest {
  items: ItemsInput;
  /**
   * Must be exactly boolean true (fail-closed). This is a flag the caller
   * sets after REAL human consent — the library cannot verify a human
   * consented, so never wire it straight from agent/tool input.
   */
  consent: boolean;
  /** Defaults to the list total; must be list or the exact negotiated total. */
  agreedTotal?: number;
  adapter?: HandoffAdapter;
  // No checkoutUrl/webhookUrl here by design: both come only from the
  // seller catalog (shop.checkoutUrl / shop.webhookUrl). Passing either
  // (or any unknown field) throws ERR_HANDOFF.
  now?: number;
  receiptTtlMs?: number;
}

export interface WebhookPayload {
  event: 'sealedquote.handoff.created';
  receipt: Receipt;
  order: {
    sellerId: string;
    shop: string;
    currency: string;
    items: QuoteLine[];
    listTotal: number;
    total: number;
  };
}

export interface Handoff {
  adapter: HandoffAdapter;
  sellerId: string;
  shop: ShopSummary;
  currency: string;
  items: QuoteLine[];
  listTotal: number;
  total: number;
  receipt: Receipt;
  /** checkout-url adapter only. */
  checkoutUrl?: string;
  /** webhook adapter only: payload object, never sent automatically. */
  webhookPayload?: WebhookPayload;
  webhookUrl?: string;
  /** webhook adapter only: always false — SealedQuote sends nothing. */
  delivered?: false;
  /** whatsapp adapter only. */
  message?: string;
  whatsappUrl?: string;
}

export function buildWhatsAppLink(whatsapp: string, message: string): string;

export function buildCheckoutUrl(
  checkoutUrl: string,
  receiptHash: string,
  options?: { total?: number; currency?: string },
): string;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface ProductSummary {
  id: string;
  name: string;
  description?: string;
  price: number;
  stock: number;
  currency: string;
}

export interface NegotiationResult {
  status: 'accepted' | 'countered' | 'rejected';
  /** Absent when status is "rejected" (no counter, no agreed total). */
  agreedTotal?: number;
  /** Pre-committed counter total; present only when status is "countered". */
  counterTotal?: number;
  round: 1;
  sellerId: string;
  listTotal: number;
  currency: string;
  items: QuoteLine[];
}

export interface NegotiationSession {
  quote: Quote;
  /**
   * Exactly one round per product-id set per store (shared with
   * negotiateRfq/MCP; rfq.id and quantities cannot reset it). A second
   * round throws ERR_NEGOTIATION_ROUND_EXCEEDED.
   */
  negotiate(offer: number): NegotiationResult;
}

export interface Store {
  readonly sellerId: string;
  readonly shop: ShopSummary;
  searchProducts(query?: string, options?: { inStockOnly?: boolean }): ProductSummary[];
  getQuote(items: ItemsInput): Quote;
  createNegotiationSession(items: ItemsInput): NegotiationSession;
  respondToRfq(rfq: Rfq, sellerId?: string): SealedQuote;
  negotiateRfq(rfq: Rfq, offer: number, sellerId?: string): SealedQuote;
  createOrderHandoff(request: HandoffRequest): Handoff;
}

export function createStore(catalog: Catalog): Store;

// Owner-side convenience wrappers (fresh store per call — do not expose
// directly to an untrusted agent; use a long-lived store or the MCP server).
export function searchProducts(
  catalog: Catalog,
  query?: string,
  options?: { inStockOnly?: boolean },
): ProductSummary[];
export function getQuote(catalog: Catalog, items: ItemsInput): Quote;
