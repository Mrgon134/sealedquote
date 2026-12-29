// SealedQuote B2B procurement demo — all sellers and prices are FICTIONAL.
// Flow: RFQ -> sealed quotes -> one negotiation round per seller ->
// arbiter (buyer ceiling stays private) -> human consent -> SHA-256
// receipt -> checkout-url handoff. Seller floors and the buyer ceiling
// never appear in the printed output.
//
// Run: node examples/b2b-procurement/demo.mjs   (or: npm run demo)

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  arbitrate,
  createStore,
  negotiateWithSellers,
  requestQuotes,
  verifyReceipt,
} from '../../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (name) => JSON.parse(readFileSync(join(here, name), 'utf8'));

const sellers = ['seller-acme.json', 'seller-globex.json', 'seller-initech.json'].map((file) =>
  createStore(load(file)),
);
const rfq = load('rfq.json'); // 50 SaaS seats, USD

const print = (label, value) => {
  console.log(`\n== ${label} ==`);
  console.log(JSON.stringify(value, null, 2));
};

print('RFQ (buyer -> all sellers)', rfq);

// 1. Sealed quotes: list totals only, floors stay inside each seller.
//    Initech has only 40 seats in stock, so it replies "unavailable".
const quoted = requestQuotes(sellers, rfq);
print('Sealed quotes', quoted.quotes);

// 2. Exactly one negotiation round per seller at the buyer's offer total
//    (USD cents). Acme accepts (offer inside its bounds); Globex counters
//    at its PRE-COMMITTED counterPrice total (11200 x 50) — a price it
//    agreed in advance to disclose. The counter is never computed from
//    the sealed floor, so it cannot be inverted to recover the floor.
//    (A seller without counterPrice would simply reject, no counter.)
const offer = 520_000;
const negotiated = negotiateWithSellers(sellers, rfq, offer);
print(`After one negotiation round (offer ${offer})`, negotiated.quotes);

// 3. Arbiter against the buyer's private ceiling. The ceiling is never
//    printed or returned — only the winner (or no-deal) is.
const ceiling = 565_000; // buyer-private: do not log or send to sellers
const decision = arbitrate(negotiated.quotes, { ceiling });
print('Arbiter decision (ceiling not disclosed)', decision);

if (decision.status !== 'winner') {
  console.log('\nNo deal within the buyer ceiling. Nothing is ordered.');
  process.exit(0);
}

// 4. Human consent, then handoff to the winning merchant's checkout.
//    agreedTotal must be the exact negotiated total (anti-probing).
const winnerStore = sellers.find((s) => s.sellerId === decision.winner.sellerId);
const handoff = winnerStore.createOrderHandoff({
  items: rfq.items,
  agreedTotal: decision.winner.total,
  consent: true, // set only after the human explicitly agrees
  adapter: 'checkout-url',
});
print('Checkout handoff (human opens this URL; nothing is sent automatically)', {
  adapter: handoff.adapter,
  sellerId: handoff.sellerId,
  total: handoff.total,
  currency: handoff.currency,
  checkoutUrl: handoff.checkoutUrl,
  receiptHash: handoff.receipt.hash,
  receiptExpiresAt: handoff.receipt.payload.expiresAt,
  receiptValid: verifyReceipt(handoff.receipt),
});
