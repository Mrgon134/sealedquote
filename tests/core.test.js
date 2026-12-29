import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore,
  validateCatalog,
  searchProducts,
  getQuote,
  createReceipt,
  verifyReceipt,
  buildWhatsAppLink,
  SealedQuoteError,
} from '../src/index.js';

// Effective bounds in this fixture (must never leak):
//  kopi-a: max(31777, ceil(50000 * 0.8) = 40000) = 40000
//  kopi-b: 12345
//  kopi-c: 10000 (no bounds configured -> no discount)
function fixture() {
  return {
    shop: { name: 'Warung Uji', currency: 'IDR', whatsapp: '620000000000' },
    products: [
      { id: 'kopi-a', name: 'Kopi A', price: 50000, stock: 10, floorPrice: 31777, maxDiscountPct: 20, counterPrice: 46000 },
      { id: 'kopi-b', name: 'Kopi B', price: 20000, stock: 5, floorPrice: 12345, counterPrice: 16000 },
      { id: 'teh-c', name: 'Teh C', price: 10000, stock: 3 },
      { id: 'kopi-habis', name: 'Kopi Habis', price: 15000, stock: 0, floorPrice: 11111 },
    ],
  };
}

function assertNoLeak(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of ['31777', '12345', '11111', 'floorPrice', 'maxDiscountPct', 'bound']) {
    assert.ok(!text.includes(secret), `${label} leaked "${secret}": ${text}`);
  }
}

test('validateCatalog accepts a valid catalog and returns a clean summary', () => {
  const summary = validateCatalog(fixture());
  assert.equal(summary.productCount, 4);
  assert.equal(summary.shop.currency, 'IDR');
  assertNoLeak(summary, 'validate summary');
});

test('search is case-insensitive substring over id/name and can filter stock', () => {
  const store = createStore(fixture());
  assert.deepEqual(store.searchProducts('KOPI').map((p) => p.id), ['kopi-a', 'kopi-b', 'kopi-habis']);
  assert.deepEqual(
    store.searchProducts('kopi', { inStockOnly: true }).map((p) => p.id),
    ['kopi-a', 'kopi-b'],
  );
  assert.equal(store.searchProducts('').length, 4);
  assert.equal(store.searchProducts('tidak-ada').length, 0);
  assertNoLeak(store.searchProducts(''), 'search output');
});

test('quote computes lines and subtotal, merges duplicate ids', () => {
  const quote = getQuote(fixture(), [
    { id: 'kopi-a', qty: 2 },
    { id: 'kopi-a', qty: 1 },
    { id: 'teh-c', qty: 1 },
  ]);
  assert.equal(quote.subtotal, 3 * 50000 + 10000);
  assert.equal(quote.items.find((i) => i.id === 'kopi-a').qty, 3);
  assertNoLeak(quote, 'quote output');
});

test('quote accepts an {id: qty} object', () => {
  const quote = getQuote(fixture(), { 'kopi-b': 2 });
  assert.equal(quote.total, 40000);
});

test('offer at or above list is accepted at list price, never higher', () => {
  const store = createStore(fixture());
  const atList = store.createNegotiationSession([{ id: 'kopi-a', qty: 1 }]).negotiate(50000);
  assert.equal(atList.status, 'accepted');
  assert.equal(atList.agreedTotal, 50000);
  const above = createStore(fixture())
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }])
    .negotiate(999999);
  assert.equal(above.agreedTotal, 50000);
});

test('offer inside bounds is accepted at the offer', () => {
  const result = createStore(fixture())
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }])
    .negotiate(42000);
  assert.equal(result.status, 'accepted');
  assert.equal(result.agreedTotal, 42000);
  assertNoLeak(result, 'negotiation output');
});

test('offer below bounds counters at the pre-committed counterPrice only', () => {
  const result = createStore(fixture())
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }])
    .negotiate(1);
  assert.equal(result.status, 'countered');
  // Exactly the catalog counterPrice — NOT a function of the bound.
  // (The old midpoint counter leaked the bound: bound = 2*counter-list.)
  assert.equal(result.counterTotal, 46000);
  assert.equal(result.agreedTotal, 46000);
  assertNoLeak(result, 'counter output');
});

test('counter does not encode the floor: different floors, same counterPrice, same counter', () => {
  const mk = (floorPrice) =>
    createStore({
      shop: { name: 'Toko Uji', currency: 'IDR', whatsapp: '620000000000' },
      products: [{ id: 'x', name: 'X', price: 575000, stock: 5, floorPrice, counterPrice: 560000 }],
    });
  // Offer 1 against both: identical counter, so the floor (540000 vs
  // 500000) cannot be derived from it (2*560000-575000 = 545000, neither).
  const a = mk(540000).createNegotiationSession([{ id: 'x', qty: 1 }]).negotiate(1);
  const b = mk(500000).createNegotiationSession([{ id: 'x', qty: 1 }]).negotiate(1);
  assert.equal(a.status, 'countered');
  assert.equal(a.counterTotal, 560000);
  assert.deepEqual(
    { status: a.status, counterTotal: a.counterTotal, listTotal: a.listTotal },
    { status: b.status, counterTotal: b.counterTotal, listTotal: b.listTotal },
  );
  assert.notEqual(2 * a.counterTotal - a.listTotal, 540000);
  assert.notEqual(2 * b.counterTotal - b.listTotal, 500000);
});

test('below-bound offer without counterPrice is rejected with no counter', () => {
  const catalog = fixture();
  delete catalog.products[0].counterPrice;
  const store = createStore(catalog);
  const rejected = store.createNegotiationSession([{ id: 'kopi-a', qty: 1 }]).negotiate(1);
  assert.equal(rejected.status, 'rejected');
  assert.ok(!('counterTotal' in rejected));
  assert.ok(!('agreedTotal' in rejected));
  assertNoLeak(rejected, 'rejected output');
  // Mixed basket: one item lacks counterPrice -> no counter for the basket.
  const mixed = createStore(fixture())
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }, { id: 'teh-c', qty: 1 }])
    .negotiate(1);
  assert.equal(mixed.status, 'rejected');
  // But an in-bounds offer on a no-counterPrice item is still accepted.
  const inBounds = createStore(catalog)
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }])
    .negotiate(42000);
  assert.equal(inBounds.status, 'accepted');
  assert.equal(inBounds.agreedTotal, 42000);
});

test('counterPrice is validated against the effective bound and list price', () => {
  const mk = (product) => ({ shop: fixture().shop, products: [product] });
  const base = { id: 'a', name: 'A', price: 50000, stock: 1, floorPrice: 40000 };
  assert.equal(validateCatalog(mk({ ...base, counterPrice: 40000 })).productCount, 1);
  assert.equal(validateCatalog(mk({ ...base, counterPrice: 50000 })).productCount, 1);
  for (const counterPrice of [39999, 50001, 45000.5, '45000', 0, -1]) {
    assert.throws(() => validateCatalog(mk({ ...base, counterPrice })), SealedQuoteError);
  }
  // Effective bound via maxDiscountPct also constrains counterPrice.
  assert.throws(
    () => validateCatalog(mk({ id: 'a', name: 'A', price: 50000, stock: 1, maxDiscountPct: 20, counterPrice: 39999 })),
    SealedQuoteError,
  );
});

test('both bounds present: the more protective one wins', () => {
  // floorPrice 31777 alone would allow 35000, but maxDiscountPct 20 caps
  // the discount at 40000, so 35000 must be countered, not accepted.
  const result = createStore(fixture())
    .createNegotiationSession([{ id: 'kopi-a', qty: 1 }])
    .negotiate(35000);
  assert.equal(result.status, 'countered');
  assert.equal(result.counterTotal, 46000); // pre-committed counterPrice
});

test('product without bounds allows no discount (rejected, no counter)', () => {
  const result = createStore(fixture())
    .createNegotiationSession([{ id: 'teh-c', qty: 2 }])
    .negotiate(15000);
  assert.equal(result.status, 'rejected');
  assert.ok(!('agreedTotal' in result));
  assert.ok(!('counterTotal' in result));
});

test('second negotiation round is rejected', () => {
  const session = createStore(fixture()).createNegotiationSession([{ id: 'kopi-a', qty: 1 }]);
  session.negotiate(42000);
  assert.throws(
    () => session.negotiate(41000),
    (err) => err instanceof SealedQuoteError && err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
});

test('malformed offer does not consume the round and reveals nothing', () => {
  const session = createStore(fixture()).createNegotiationSession([{ id: 'kopi-a', qty: 1 }]);
  for (const bad of [0, -5, 1.5, '42000', null, undefined, NaN]) {
    assert.throws(() => session.negotiate(bad), SealedQuoteError);
  }
  assert.equal(session.negotiate(42000).status, 'accepted');
});

test('agreed price is never below the bound across many offers', () => {
  for (let offer = 1; offer <= 120000; offer += 977) {
    const result = createStore(fixture())
      .createNegotiationSession([
        { id: 'kopi-a', qty: 2 },
        { id: 'kopi-b', qty: 3 },
      ])
      .negotiate(offer);
    const boundTotal = 2 * 40000 + 3 * 12345;
    const listTotal = 2 * 50000 + 3 * 20000;
    if (result.status === 'rejected') {
      assert.ok(offer < boundTotal, `offer ${offer} rejected but was in bounds`);
      assert.ok(!('agreedTotal' in result));
      continue;
    }
    assert.ok(result.agreedTotal >= boundTotal, `offer ${offer} -> ${result.agreedTotal} below bound`);
    assert.ok(result.agreedTotal <= listTotal, `offer ${offer} -> ${result.agreedTotal} above list`);
    if (result.status === 'countered') {
      assert.equal(result.counterTotal, 2 * 46000 + 3 * 16000, 'counter = pre-committed total');
    }
  }
});

test('handoff without explicit consent=true is rejected (fail-closed)', () => {
  const store = createStore(fixture());
  for (const consent of [undefined, false, 'true', 1, null, {}]) {
    assert.throws(
      () => store.createOrderHandoff({ items: [{ id: 'kopi-a', qty: 1 }], consent }),
      (err) => err.code === 'ERR_CONSENT',
      `consent=${JSON.stringify(consent)} must be rejected`,
    );
  }
});

test('handoff at list price builds a wa.me link and receipt', () => {
  const store = createStore(fixture());
  const handoff = store.createOrderHandoff({ items: [{ id: 'kopi-b', qty: 2 }], consent: true });
  assert.equal(handoff.total, 40000);
  assert.ok(handoff.whatsappUrl.startsWith('https://wa.me/620000000000?text='));
  assert.ok(decodeURIComponent(handoff.whatsappUrl.split('?text=')[1]).includes('Total: IDR 40000'));
  assert.equal(verifyReceipt(handoff.receipt), true);
  assertNoLeak(handoff, 'handoff output');
});

test('handoff accepts the exact negotiated total, rejects arbitrary totals', () => {
  const store = createStore(fixture());
  const items = [{ id: 'kopi-a', qty: 1 }];
  const negotiated = store.createNegotiationSession(items).negotiate(1000);
  assert.equal(negotiated.status, 'countered');
  const ok = store.createOrderHandoff({ items, agreedTotal: negotiated.counterTotal, consent: true });
  assert.equal(ok.total, negotiated.counterTotal);
  // Probing oracle check: totals that were not negotiated are rejected,
  // including ones inside the bounds and ones below them, identically.
  for (const probe of [40000, 41000, 44999, 31777, 1]) {
    assert.throws(
      () => store.createOrderHandoff({ items, agreedTotal: probe, consent: true }),
      (err) => err.code === 'ERR_HANDOFF',
    );
  }
});

test('receipt verifies, tampering fails, expiry fails', () => {
  const now = 1_700_000_000_000;
  const receipt = createReceipt({ shop: 'Warung Uji', total: 45000 }, { now });
  assert.equal(verifyReceipt(receipt, { now: now + 1000 }), true);
  assert.equal(receipt.payload.expiresAt, new Date(now + 15 * 60 * 1000).toISOString());

  const tampered = structuredClone(receipt);
  tampered.payload.total = 1;
  assert.equal(verifyReceipt(tampered, { now: now + 1000 }), false);

  const tamperedHash = structuredClone(receipt);
  tamperedHash.hash = '0'.repeat(64);
  assert.equal(verifyReceipt(tamperedHash, { now: now + 1000 }), false);

  assert.equal(verifyReceipt(receipt, { now: now + 16 * 60 * 1000 }), false, 'expired must fail');
  assert.equal(verifyReceipt(null), false);
  assert.equal(verifyReceipt({ payload: {}, hash: 'zz' }), false);
});

test('invalid catalogs are rejected without leaking bound details', () => {
  const variants = [
    null,
    {},
    { shop: { name: '', currency: 'IDR', whatsapp: '620000000000' }, products: fixture().products },
    { shop: { name: 'X', currency: 'idr', whatsapp: '620000000000' }, products: fixture().products },
    { shop: { name: 'X', currency: 'IDRX', whatsapp: '620000000000' }, products: fixture().products },
    { shop: { name: 'X', currency: 'IDR', whatsapp: '+628123456789' }, products: fixture().products },
    { shop: { name: 'X', currency: 'IDR', whatsapp: '0812-3456' }, products: fixture().products },
    { shop: fixture().shop, products: [] },
    { shop: fixture().shop, products: [{ id: 'Bad Slug!', name: 'X', price: 1000, stock: 1 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 0, stock: 1 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 10.5, stock: 1 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: -1 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: 1.5 }] },
    {
      shop: fixture().shop,
      products: [
        { id: 'a', name: 'X', price: 1000, stock: 1 },
        { id: 'a', name: 'Y', price: 1000, stock: 1 },
      ],
    },
    // Invalid owner bounds: messages must stay generic.
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: 1, floorPrice: 2000 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: 1, floorPrice: 0 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: 1, maxDiscountPct: 95 }] },
    { shop: fixture().shop, products: [{ id: 'a', name: 'X', price: 1000, stock: 1, maxDiscountPct: -1 }] },
  ];
  for (const [i, catalog] of variants.entries()) {
    assert.throws(
      () => validateCatalog(catalog),
      (err) => {
        assertNoLeak(err.message, `error for variant ${i}`);
        return err instanceof SealedQuoteError;
      },
      `variant ${i} must be rejected`,
    );
  }
});

test('qty must be a positive integer; unknown ids and low stock rejected', () => {
  const store = createStore(fixture());
  for (const qty of [0, -1, 1.5, '2', null]) {
    assert.throws(() => store.getQuote([{ id: 'kopi-a', qty }]), SealedQuoteError);
  }
  assert.throws(() => store.getQuote([]), SealedQuoteError);
  assert.throws(() => store.getQuote([{ id: 'tidak-ada', qty: 1 }]), /unknown product/);
  assert.throws(
    () => store.getQuote([{ id: 'kopi-b', qty: 6 }]),
    (err) => err.code === 'ERR_STOCK',
  );
  // Merged duplicates are stock-checked as a whole.
  assert.throws(
    () => store.getQuote([{ id: 'kopi-b', qty: 3 }, { id: 'kopi-b', qty: 3 }]),
    (err) => err.code === 'ERR_STOCK',
  );
  assert.throws(() => store.getQuote([{ id: 'kopi-habis', qty: 1 }]), (err) => err.code === 'ERR_STOCK');
});

test('buildWhatsAppLink encodes the message and validates the number', () => {
  const url = buildWhatsAppLink('620000000000', 'Halo & selamat pagi?\nTotal: IDR 1000');
  assert.ok(url.startsWith('https://wa.me/620000000000?text='));
  assert.ok(!url.includes(' '));
  assert.equal(decodeURIComponent(url.split('?text=')[1]), 'Halo & selamat pagi?\nTotal: IDR 1000');
  assert.throws(() => buildWhatsAppLink('+620000000000', 'x'), SealedQuoteError);
  assert.throws(() => buildWhatsAppLink('620000000000', ''), SealedQuoteError);
});

test('standalone searchProducts wrapper works and does not leak', () => {
  const results = searchProducts(fixture(), 'teh');
  assert.deepEqual(results.map((p) => p.id), ['teh-c']);
  assertNoLeak(results, 'standalone search');
});

test('one-round lock: second session / varied qty / varied rfq.id all rejected', () => {
  const store = createStore(fixture());
  const first = store.createNegotiationSession([{ id: 'kopi-a', qty: 1 }]);
  const preCreated = store.createNegotiationSession([{ id: 'kopi-a', qty: 2 }]);
  assert.equal(first.negotiate(42000).status, 'accepted');
  // Session created before the round was used still cannot negotiate.
  assert.throws(
    () => preCreated.negotiate(42000),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  // New session, same product set, different qty: rejected at creation.
  assert.throws(
    () => store.createNegotiationSession([{ id: 'kopi-a', qty: 5 }]),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  // RFQ path with a fresh rfq.id and different qty: still rejected.
  assert.throws(
    () => store.negotiateRfq({ id: 'rfq-baru', currency: 'IDR', items: [{ id: 'kopi-a', qty: 3 }] }, 42000),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  // Superset filler attack: adding another product does not reopen a
  // round on an already-negotiated product (floor probing via subsets).
  assert.throws(
    () => store.createNegotiationSession([{ id: 'kopi-a', qty: 1 }, { id: 'kopi-b', qty: 1 }]),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  assert.throws(
    () => store.negotiateRfq(
      { id: 'rfq-superset', currency: 'IDR', items: [{ id: 'kopi-b', qty: 1 }, { id: 'kopi-a', qty: 1 }] },
      60000,
    ),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  // A disjoint product is a different negotiation.
  assert.equal(
    store.createNegotiationSession([{ id: 'kopi-b', qty: 1 }]).negotiate(15000).status,
    'accepted',
  );
  // And once kopi-b is negotiated, it is locked too.
  assert.throws(
    () => store.createNegotiationSession([{ id: 'kopi-b', qty: 1 }, { id: 'teh-c', qty: 1 }]),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
});

test('handoff rejects caller-supplied checkoutUrl/webhookUrl overrides', () => {
  const store = createStore({
    shop: {
      name: 'Toko Uji', currency: 'IDR',
      checkoutUrl: 'https://example.com/checkout',
      webhookUrl: 'https://example.com/hooks/orders',
    },
    products: [{ id: 'a', name: 'A', price: 10000, stock: 5, floorPrice: 8000, counterPrice: 9000 }],
  });
  for (const override of [
    { checkoutUrl: 'https://evil.example/steal' },
    { webhookUrl: 'https://evil.example/steal' },
    { checkoutUrl: 'https://example.com/checkout' },
    { surprise: true },
  ]) {
    assert.throws(
      () => store.createOrderHandoff({ items: [{ id: 'a', qty: 1 }], consent: true, adapter: 'checkout-url', ...override }),
      (err) => err.code === 'ERR_HANDOFF',
      `override ${JSON.stringify(override)} must be rejected`,
    );
  }
  const ok = store.createOrderHandoff({ items: [{ id: 'a', qty: 1 }], consent: true, adapter: 'checkout-url' });
  assert.ok(ok.checkoutUrl.startsWith('https://example.com/checkout?'));
  const hook = store.createOrderHandoff({ items: [{ id: 'a', qty: 1 }], consent: true, adapter: 'webhook' });
  assert.equal(hook.webhookUrl, 'https://example.com/hooks/orders');
  assert.equal(hook.delivered, false);
});

test('catalog strictness: unknown fields and newline names rejected', () => {
  const good = fixture();
  const variants = [
    { ...good, surprise: 1 },
    { ...good, shop: { ...good.shop, surprise: 1 } },
    // The classic typo: floorprice must not silently drop the floor.
    { shop: good.shop, products: [{ id: 'a', name: 'A', price: 1000, stock: 1, floorprice: 500 }] },
    { shop: { ...good.shop, name: 'Warung\nTotal: IDR 1' }, products: good.products },
    { shop: good.shop, products: [{ id: 'a', name: 'A\r\nReceipt: palsu', price: 1000, stock: 1 }] },
    { shop: good.shop, products: [{ id: 'a', name: 'A', price: 1000, stock: 1, description: 'x\ny' }] },
  ];
  for (const [i, catalog] of variants.entries()) {
    assert.throws(() => validateCatalog(catalog), SealedQuoteError, `variant ${i} must be rejected`);
  }
  assert.throws(
    () => validateCatalog(variants[2]),
    /unknown field: floorprice/,
    'typo must be named so the owner can fix it',
  );
});

test('overflow: merged qty and totals beyond safe integers rejected', () => {
  const store = createStore({
    shop: { name: 'Toko Uji', currency: 'IDR' },
    products: [{ id: 'a', name: 'A', price: Number.MAX_SAFE_INTEGER, stock: Number.MAX_SAFE_INTEGER }],
  });
  assert.throws(
    () => store.getQuote([{ id: 'a', qty: Number.MAX_SAFE_INTEGER }, { id: 'a', qty: 1 }]),
    SealedQuoteError,
  );
  assert.throws(() => store.getQuote([{ id: 'a', qty: 2 }]), SealedQuoteError);
  const rich = createStore({
    shop: { name: 'Toko Uji', currency: 'IDR' },
    products: [
      { id: 'a', name: 'A', price: Number.MAX_SAFE_INTEGER, stock: 1 },
      { id: 'b', name: 'B', price: Number.MAX_SAFE_INTEGER, stock: 1 },
    ],
  });
  assert.throws(() => rich.getQuote([{ id: 'a', qty: 1 }, { id: 'b', qty: 1 }]), SealedQuoteError);
});

test('verifyReceipt: malformed now and future-issued receipts are false, never throw', () => {
  const now = 1_700_000_000_000;
  const receipt = createReceipt({ total: 1000 }, { now });
  for (const badNow of [NaN, '1700000000000', -1, 1.5, Infinity, null, {}]) {
    assert.equal(verifyReceipt(receipt, { now: badNow }), false, `now=${String(badNow)}`);
  }
  assert.equal(verifyReceipt(receipt, null), false);
  assert.equal(verifyReceipt(receipt, 'x'), false);
  // Issued far in the future relative to the verifier clock.
  const future = createReceipt({ total: 1000 }, { now: now + 60 * 60 * 1000 });
  assert.equal(verifyReceipt(future, { now }), false);
  // Small clock skew is tolerated.
  const skewed = createReceipt({ total: 1000 }, { now: now + 60 * 1000 });
  assert.equal(verifyReceipt(skewed, { now }), true);
  // Invalid ttlMs / now on creation fail with a clean SealedQuoteError.
  for (const opts of [{ ttlMs: 0 }, { ttlMs: -5 }, { ttlMs: 1.5 }, { ttlMs: NaN }, { now: 'x' }, { now: NaN }]) {
    assert.throws(() => createReceipt({ total: 1 }, opts), (err) => err.code === 'ERR_RECEIPT');
  }
});
