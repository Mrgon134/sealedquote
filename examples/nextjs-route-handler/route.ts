// SealedQuote + Next.js App Router — integration SNIPPET, not a runnable
// app. Copy into app/api/sealedquote/route.ts of a real Next.js project,
// replace the placeholder auth with your real auth, add persistence, and
// load catalogs from your own server-side config. Seller floors and the
// buyer ceiling must never leave the server.
//
// SECURITY NOTES (do not skip):
// - AUTH IS MANDATORY. Without it this endpoint is an oracle: anyone
//   could probe the buyer ceiling (winner/no-deal per offer) and burn
//   sellers' one negotiation round. The header-token check below is a
//   PLACEHOLDER — replace it with your real session/API-key auth and
//   per-user authorization before deploying.
// - RATE-LIMIT this route (per user/IP) at your platform/middleware:
//   negotiation + arbitration are exactly the calls an attacker would
//   repeat to binary-search private bounds.
// - Arbitration runs ONCE per product (see arbitratedProductIds below);
//   a second negotiate-and-arbitrate for the same items gets 409, so
//   varying rfq.id or the offer cannot re-probe the ceiling. The
//   in-memory Set is single-instance only — back it with your DB/Redis
//   in production (same for the stores: one long-lived store per seller
//   per process, or persist negotiation state).

import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  SealedQuoteError,
  arbitrate,
  createStore,
  negotiateWithSellers,
  requestQuotes,
  type Catalog,
  type Rfq,
} from 'sealedquote';

// One long-lived store per seller (module scope) so the one-round
// negotiation rule cannot be reset per request.
const sellerCatalogs: Catalog[] = [
  // Load from env/DB in a real app. Fictional placeholder:
  {
    shop: {
      id: 'acme-supplies',
      name: 'Acme Supplies (Fictional)',
      currency: 'USD',
      checkoutUrl: 'https://example.com/checkout',
    },
    products: [
      {
        id: 'saas-seat',
        name: 'SaaS Seat (annual)',
        price: 12000,
        stock: 500,
        floorPrice: 10000, // sealed; never leaves the server
        counterPrice: 11250, // pre-committed counter, safe to disclose
      },
    ],
  },
];
const sellers = sellerCatalogs.map((catalog) => createStore(catalog));

// Buyer ceiling: server-side config only, never from the request body,
// never echoed in any response.
const BUYER_CEILING = Number(process.env.SEALEDQUOTE_BUYER_CEILING ?? '0');

// PLACEHOLDER AUTH: shared-secret header. Replace with real auth
// (session cookie / API key per buyer) before deploying. Fail-closed:
// when the env token is unset, every request is rejected.
function isAuthorized(request: Request): boolean {
  const expected = process.env.SEALEDQUOTE_API_TOKEN ?? '';
  const given = request.headers.get('x-sealedquote-token') ?? '';
  if (expected === '' || given === '') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// One negotiate+arbitrate per product, ever (per process — use
// DB/Redis in production). Keyed by product id, NOT by rfq.id or qty,
// and subset/superset item lists cannot reopen probing of a product
// that was already arbitrated.
const arbitratedProductIds = new Set<string>();
function rfqProductIds(rfq: Rfq): string[] {
  return [...new Set(rfq.items.map((item) => item.id ?? item.sku ?? ''))];
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const body = (await request.json()) as {
      action?: string;
      rfq?: Rfq;
      offer?: number;
      sellerId?: string;
      agreedTotal?: number;
      consent?: boolean;
    };

    switch (body.action) {
      case 'request-quotes': {
        if (!body.rfq) return NextResponse.json({ error: 'rfq is required' }, { status: 400 });
        return NextResponse.json(requestQuotes(sellers, body.rfq));
      }
      case 'negotiate-and-arbitrate': {
        if (!body.rfq || typeof body.offer !== 'number') {
          return NextResponse.json({ error: 'rfq and offer are required' }, { status: 400 });
        }
        const productIds = rfqProductIds(body.rfq);
        if (productIds.some((id) => arbitratedProductIds.has(id))) {
          return NextResponse.json(
            { error: 'this RFQ has already been negotiated and arbitrated' },
            { status: 409 },
          );
        }
        // Mark BEFORE negotiating: a failed/varied retry must not become
        // a second probe of the ceiling or the sellers' bounds.
        for (const id of productIds) arbitratedProductIds.add(id);
        // Quotes come from negotiateWithSellers in this trusted process —
        // never accept quote objects from the request body (arbitrate
        // checks consistency, not authenticity; a forged total would win).
        const { quotes } = negotiateWithSellers(sellers, body.rfq, body.offer);
        const decision = arbitrate(quotes, { ceiling: BUYER_CEILING });
        return NextResponse.json({ quotes, decision });
      }
      case 'handoff': {
        const winner = sellers.find((s) => s.sellerId === body.sellerId);
        if (!winner || !body.rfq) {
          return NextResponse.json({ error: 'sellerId and rfq are required' }, { status: 400 });
        }
        const handoff = winner.createOrderHandoff({
          items: body.rfq.items,
          agreedTotal: body.agreedTotal,
          // Fail-closed human consent. In a real app derive this from an
          // authenticated human confirmation, not raw agent input.
          // Checkout URL comes from the seller catalog only — the
          // request cannot override it.
          consent: body.consent === true,
          adapter: 'checkout-url',
        });
        return NextResponse.json({
          checkoutUrl: handoff.checkoutUrl,
          total: handoff.total,
          currency: handoff.currency,
          receipt: handoff.receipt,
        });
      }
      default:
        return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    }
  } catch (err) {
    const message = err instanceof SealedQuoteError ? err.message : 'internal error';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
