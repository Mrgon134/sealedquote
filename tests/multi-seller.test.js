import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SealedQuoteError,
  arbitrate,
  buildCheckoutUrl,
  createStore,
  negotiateWithSeller,
  negotiateWithSellers,
  requestQuotes,
  validateCatalog,
  validateRfq,
  verifyReceipt,
} from '../src/index.js';
import { createMcpHandler } from '../src/mcp.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'bin', 'sealedquote.mjs');
const b2b = join(root, 'examples', 'b2b-procurement');

// Sealed floors (per seat): acme 10000, globex 10800, initech 9500.
// Buyer ceiling used in leak checks: 987654 (distinctive on purpose).
const CEILING = 987654;

function sellers() {
  return [
    createStore({
      shop: { id: 'acme-supplies', name: 'Acme (Fictional)', currency: 'USD', checkoutUrl: 'https://example.com/acme/checkout', webhookUrl: 'https://example.com/hooks/orders' },
      products: [{ id: 'saas-seat', name: 'SaaS Seat', price: 12000, stock: 500, floorPrice: 10000, counterPrice: 11250 }],
    }),
    createStore({
      shop: { id: 'globex-it', name: 'Globex (Fictional)', currency: 'USD', checkoutUrl: 'https://example.com/globex/checkout' },
      products: [{ id: 'saas-seat', name: 'SaaS Seat', price: 11500, stock: 300, floorPrice: 10800, counterPrice: 11200 }],
    }),
    createStore({
      shop: { id: 'initech', name: 'Initech (Fictional)', currency: 'USD' },
      products: [{ id: 'saas-seat', name: 'SaaS Seat', price: 11000, stock: 40, floorPrice: 9500, counterPrice: 10400 }],
    }),
  ];
}

const rfq = { id: 'rfq-1', currency: 'USD', items: [{ sku: 'saas-seat', qty: 50 }] };

function assertNoSecrets(value, label, extra = []) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const secrets = ['floorPrice', 'maxDiscountPct', 'bound', 'ceiling', String(CEILING), ...extra];
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), `${label} leaked "${secret}": ${text}`);
  }
}

test('requestQuotes: sealed quotes, unavailable sellers do not crash', () => {
  const eur = createStore({
    shop: { id: 'eur-seller', name: 'Euro (Fictional)', currency: 'EUR' },
    products: [{ id: 'saas-seat', name: 'SaaS Seat', price: 11000, stock: 500 }],
  });
  const missing = createStore({
    shop: { id: 'no-seats', name: 'No Seats (Fictional)', currency: 'USD' },
    products: [{ id: 'other-thing', name: 'Other', price: 100, stock: 9 }],
  });
  const result = requestQuotes([...sellers(), eur, missing], rfq);
  assert.equal(result.rfqId, 'rfq-1');
  const byId = Object.fromEntries(result.quotes.map((q) => [q.sellerId, q]));
  assert.equal(byId['acme-supplies'].status, 'quoted');
  assert.equal(byId['acme-supplies'].total, 600000);
  assert.equal(byId['acme-supplies'].listTotal, 600000);
  assert.equal(byId['globex-it'].total, 575000);
  assert.equal(byId.initech.status, 'unavailable');
  assert.equal(byId.initech.reason, 'insufficient-stock');
  assert.equal(byId['eur-seller'].reason, 'currency-mismatch');
  assert.equal(byId['no-seats'].reason, 'item-unavailable');
  assert.ok(!('total' in byId.initech));
  // Bound totals (500000 / 540000) and bound fields must not appear.
  assertNoSecrets(result, 'requestQuotes output', ['500000', '540000']);
});

test('requestQuotes accepts {catalog} entries and rejects duplicate sellerIds', () => {
  const catalog = {
    shop: { id: 'solo', name: 'Solo (Fictional)', currency: 'USD' },
    products: [{ id: 'saas-seat', name: 'Seat', price: 100, stock: 10 }],
  };
  const result = requestQuotes([{ catalog }], { currency: 'USD', items: [{ id: 'saas-seat', qty: 2 }] });
  assert.equal(result.quotes[0].sellerId, 'solo');
  assert.throws(() => requestQuotes([{ catalog }, { catalog }], rfq), SealedQuoteError);
  assert.throws(() => requestQuotes([], rfq), SealedQuoteError);
});

test('validateRfq is strict: shape, sku/id exclusivity, qty, currency, unknown fields', () => {
  assert.deepEqual(validateRfq(rfq).items, [{ id: 'saas-seat', qty: 50 }]);
  const bad = [
    null,
    {},
    { currency: 'usd', items: [{ id: 'a', qty: 1 }] },
    { currency: 'USD', items: [] },
    { currency: 'USD', items: [{ id: 'a', sku: 'a', qty: 1 }] },
    { currency: 'USD', items: [{ qty: 1 }] },
    { currency: 'USD', items: [{ id: 'a', qty: 0 }] },
    { currency: 'USD', items: [{ id: 'a', qty: 1.5 }] },
    { currency: 'USD', items: [{ id: 'a', qty: '2' }] },
    { currency: 'USD', items: [{ id: 'a', qty: 1, price: 1 }] },
    { currency: 'USD', items: [{ id: 'a', qty: 1 }], ceiling: 123 },
    { id: '', currency: 'USD', items: [{ id: 'a', qty: 1 }] },
  ];
  for (const [i, value] of bad.entries()) {
    assert.throws(() => validateRfq(value), (err) => err.code === 'ERR_RFQ', `variant ${i}`);
  }
});

test('arbitrate picks the cheapest at/under ceiling, deterministic tie-break', () => {
  const quotes = [
    { sellerId: 'zeta', status: 'countered', total: 500000, listTotal: 600000, currency: 'USD' },
    { sellerId: 'alpha', status: 'accepted', total: 500000, listTotal: 575000, currency: 'USD' },
    { sellerId: 'mid', status: 'quoted', total: 510000, listTotal: 510000, currency: 'USD' },
    { sellerId: 'gone', status: 'unavailable', currency: 'USD' },
  ];
  const decision = arbitrate(quotes, { ceiling: CEILING });
  assert.equal(decision.status, 'winner');
  assert.equal(decision.winner.sellerId, 'alpha'); // tie on total -> sellerId
  assert.equal(decision.winner.total, 500000);
  assert.equal(decision.considered, 4);
  assert.equal(decision.eligible, 3);
  assertNoSecrets(decision, 'winner decision');
  // Exactly at the ceiling wins.
  assert.equal(arbitrate(quotes, { ceiling: 500000 }).status, 'winner');
});

test('arbitrate no-deal when all quotes exceed ceiling, leaking neither ceiling nor gap', () => {
  const { quotes } = requestQuotes(sellers(), rfq);
  const decision = arbitrate(quotes, { ceiling: 400000 });
  assert.deepEqual(decision, { status: 'no-deal', considered: 3, eligible: 2 });
  assertNoSecrets(decision, 'no-deal decision', ['400000', '175000', '200000']);
  // All unavailable is also a clean no-deal.
  const none = arbitrate([{ sellerId: 'x', status: 'unavailable', currency: 'USD' }], { ceiling: CEILING });
  assert.deepEqual(none, { status: 'no-deal', considered: 1, eligible: 0 });
  assertNoSecrets(none, 'all-unavailable decision');
});

test('arbitrate errors never echo the ceiling', () => {
  const quotes = [{ sellerId: 'a', status: 'quoted', total: 100, currency: 'USD' }];
  for (const ceiling of [0, -1, 1.5, '100', undefined, null]) {
    assert.throws(
      () => arbitrate(quotes, { ceiling }),
      (err) => err.code === 'ERR_ARBITER' && !err.message.includes(String(ceiling)),
    );
  }
  assert.throws(() => arbitrate([], { ceiling: CEILING }), (err) => {
    assertNoSecrets(err.message, 'empty quotes error');
    return err.code === 'ERR_ARBITER';
  });
  assert.throws(
    () => arbitrate([...quotes, ...quotes], { ceiling: CEILING }),
    (err) => err.code === 'ERR_ARBITER' && !err.message.includes(String(CEILING)),
  );
  assert.throws(
    () => arbitrate([{ sellerId: 'a', status: 'quoted', currency: 'USD' }], { ceiling: CEILING }),
    SealedQuoteError,
  );
});

test('negotiateWithSellers: one round per seller per RFQ, floors stay sealed', () => {
  const list = sellers();
  const result = negotiateWithSellers(list, rfq, 520000);
  const byId = Object.fromEntries(result.quotes.map((q) => [q.sellerId, q]));
  assert.equal(byId['acme-supplies'].status, 'accepted');
  assert.equal(byId['acme-supplies'].total, 520000);
  assert.equal(byId['globex-it'].status, 'countered');
  // Pre-committed counterPrice total (11200 x 50). NOT the old midpoint
  // 557500, which leaked the bound exactly (2*557500-575000 = 540000).
  assert.equal(byId['globex-it'].total, 560000);
  assert.notEqual(2 * byId['globex-it'].total - byId['globex-it'].listTotal, 540000);
  assert.equal(byId.initech.status, 'unavailable');
  assertNoSecrets(result, 'negotiated quotes', ['500000', '540000']);

  // Second round is rejected per seller (anti-probing) — varying the
  // offer, the rfq.id, or the quantity cannot reset the round.
  for (const attack of [
    rfq,
    { ...rfq, id: 'rfq-2' },
    { id: 'rfq-3', currency: 'USD', items: [{ sku: 'saas-seat', qty: 1 }] },
    { currency: 'USD', items: [{ sku: 'saas-seat', qty: 51 }] },
  ]) {
    assert.throws(
      () => negotiateWithSeller(list[0], attack, 510000),
      (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
      `attack rfq ${JSON.stringify(attack)} must be rejected`,
    );
  }
});

test('negotiateRfq: malformed offer does not consume the round', () => {
  const [acme] = sellers();
  assert.throws(() => negotiateWithSeller(acme, rfq, 0), (err) => err.code === 'ERR_OFFER');
  assert.equal(negotiateWithSeller(acme, rfq, 520000).status, 'accepted');
});

test('full flow: RFQ -> negotiate -> arbitrate -> consent -> checkout-url handoff', () => {
  const list = sellers();
  const { quotes } = negotiateWithSellers(list, rfq, 520000);
  const decision = arbitrate(quotes, { ceiling: CEILING });
  assert.equal(decision.winner.sellerId, 'acme-supplies');
  const winner = list.find((s) => s.sellerId === decision.winner.sellerId);
  const handoff = winner.createOrderHandoff({
    items: rfq.items,
    agreedTotal: decision.winner.total,
    consent: true,
    adapter: 'checkout-url',
  });
  assert.equal(handoff.adapter, 'checkout-url');
  assert.equal(handoff.total, 520000);
  const url = new URL(handoff.checkoutUrl);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.searchParams.get('sealedquote_receipt'), handoff.receipt.hash);
  assert.equal(verifyReceipt(handoff.receipt), true);
  assertNoSecrets(handoff, 'checkout handoff', ['500000']);
  // Anti-probing still applies to the new adapter.
  assert.throws(
    () => winner.createOrderHandoff({ items: rfq.items, agreedTotal: 519999, consent: true, adapter: 'checkout-url' }),
    (err) => err.code === 'ERR_HANDOFF',
  );
});

test('checkout-url adapter rejects bad catalog URLs and any caller override', () => {
  const [acme] = sellers();
  const hash = 'a'.repeat(64);
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'http://example.com/checkout',
    'https://user:pass@example.com/checkout',
    'not a url',
    '',
  ]) {
    assert.throws(() => buildCheckoutUrl(bad, hash), SealedQuoteError, `must reject ${bad}`);
    // Bad URLs are rejected in the catalog itself...
    assert.throws(
      () => validateCatalog({
        shop: { id: 'x', name: 'X', currency: 'USD', checkoutUrl: bad },
        products: [{ id: 'a', name: 'A', price: 100, stock: 1 }],
      }),
      SealedQuoteError,
      `catalog must reject ${bad}`,
    );
    // ...and a caller-supplied checkoutUrl is rejected whatever it is,
    // including a perfectly valid https attacker URL.
    assert.throws(
      () => acme.createOrderHandoff({ items: rfq.items, consent: true, adapter: 'checkout-url', checkoutUrl: bad }),
      (err) => err.code === 'ERR_HANDOFF',
      `handoff override must reject ${bad}`,
    );
  }
  assert.throws(
    () => acme.createOrderHandoff({
      items: rfq.items, consent: true, adapter: 'checkout-url',
      checkoutUrl: 'https://evil.example/steal',
    }),
    (err) => err.code === 'ERR_HANDOFF',
  );
  // Consent is checked before adapter config (fail-closed).
  assert.throws(
    () => acme.createOrderHandoff({ items: rfq.items, consent: false, adapter: 'checkout-url', checkoutUrl: 'javascript:x' }),
    (err) => err.code === 'ERR_CONSENT',
  );
  assert.throws(
    () => acme.createOrderHandoff({ items: rfq.items, consent: true, adapter: 'carrier-pigeon' }),
    (err) => err.code === 'ERR_HANDOFF',
  );
});

test('webhook adapter returns a payload only and never fetches', async () => {
  const [acme] = sellers();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetchCalls++;
    throw new Error('network must not be called');
  };
  try {
    const handoff = acme.createOrderHandoff({
      items: rfq.items,
      consent: true,
      adapter: 'webhook',
    });
    // Webhook URL comes from the seller catalog only.
    assert.equal(handoff.webhookUrl, 'https://example.com/hooks/orders');
    assert.throws(
      () => acme.createOrderHandoff({
        items: rfq.items, consent: true, adapter: 'webhook',
        webhookUrl: 'https://evil.example/steal',
      }),
      (err) => err.code === 'ERR_HANDOFF',
    );
    assert.equal(handoff.delivered, false);
    assert.equal(handoff.webhookPayload.event, 'sealedquote.handoff.created');
    assert.equal(handoff.webhookPayload.order.total, 600000);
    assert.equal(handoff.webhookPayload.receipt.hash, handoff.receipt.hash);
    assertNoSecrets(handoff, 'webhook handoff', ['500000']);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0);
  // Source-level guard: the package contains no fetch/http client at all.
  for (const file of ['src/index.js', 'src/mcp.js', 'bin/sealedquote.mjs']) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(source), `${file} must not call fetch`);
    assert.ok(!/node:https?/.test(source), `${file} must not import http/https`);
  }
});

test('catalog without whatsapp is valid; whatsapp adapter then fails closed', () => {
  const catalog = {
    shop: { id: 'b2b-only', name: 'B2B Only (Fictional)', currency: 'USD', checkoutUrl: 'https://example.com/checkout' },
    products: [{ id: 'saas-seat', name: 'Seat', price: 12000, stock: 10, floorPrice: 10000 }],
  };
  assert.equal(validateCatalog(catalog).shop.id, 'b2b-only');
  const store = createStore(catalog);
  assert.throws(
    () => store.createOrderHandoff({ items: [{ id: 'saas-seat', qty: 1 }], consent: true, adapter: 'whatsapp' }),
    (err) => err.code === 'ERR_HANDOFF',
  );
  const ok = store.createOrderHandoff({ items: [{ id: 'saas-seat', qty: 1 }], consent: true, adapter: 'checkout-url' });
  assert.ok(ok.checkoutUrl.startsWith('https://example.com/checkout?'));
  // Invalid checkoutUrl / shop.id in a catalog are rejected generically.
  assert.throws(
    () => validateCatalog({ ...catalog, shop: { ...catalog.shop, checkoutUrl: 'javascript:alert(1)' } }),
    SealedQuoteError,
  );
  assert.throws(
    () => validateCatalog({ ...catalog, shop: { ...catalog.shop, id: 'Bad Id!' } }),
    SealedQuoteError,
  );
});

test('MCP request_quotes + arbitrate: ceiling never echoed, one round per seller', () => {
  const list = sellers();
  const handle = createMcpHandler(list[0], { sellers: list.slice(1) });
  const call = (name, args, id = 1) =>
    handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

  const quoted = call('request_quotes', { rfq });
  assert.equal(quoted.result.isError, false);
  assert.equal(quoted.result.structuredContent.quotes.length, 3);

  const decision = call('arbitrate', { ceiling: CEILING }, 2);
  assert.equal(decision.result.structuredContent.status, 'winner');
  assert.equal(decision.result.structuredContent.winner.sellerId, 'globex-it');
  assertNoSecrets(JSON.stringify(decision), 'MCP arbitrate response', ['540000']);

  const noDeal = call('arbitrate', { ceiling: 400000 }, 3);
  assert.equal(noDeal.result.structuredContent.status, 'no-deal');
  assert.ok(!JSON.stringify(noDeal).includes('400000'));

  // One negotiation round per seller per session; another seller is fine.
  const first = call('negotiate', { sellerId: 'acme-supplies', items: rfq.items, offer: 520000 }, 4);
  assert.equal(first.result.isError, false);
  const second = call('negotiate', { sellerId: 'acme-supplies', items: rfq.items, offer: 510000 }, 5);
  assert.equal(second.result.isError, true);
  assert.match(second.result.content[0].text, /one round/);
  const other = call('negotiate', { sellerId: 'globex-it', items: rfq.items, offer: 520000 }, 6);
  assert.equal(other.result.isError, false);
  assert.equal(other.result.structuredContent.status, 'countered');
  assertNoSecrets(JSON.stringify(other), 'MCP negotiate response', ['540000']);
});

test('CLI rfq prints quotes + arbiter decision without floor or ceiling', () => {
  const args = [
    bin, 'rfq', join(b2b, 'rfq.json'),
    '--seller', join(b2b, 'seller-acme.json'),
    '--seller', join(b2b, 'seller-globex.json'),
    '--seller', join(b2b, 'seller-initech.json'),
    '--offer', '520000',
    '--ceiling', String(CEILING),
  ];
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.quotes.length, 3);
  assert.equal(parsed.decision.status, 'winner');
  assert.equal(parsed.decision.winner.sellerId, 'acme-supplies');
  assertNoSecrets(res.stdout, 'CLI rfq output', ['500000', '540000']);

  const noDeal = spawnSync(
    process.execPath,
    [...args.slice(0, -1), '400000'],
    { encoding: 'utf8' },
  );
  assert.equal(noDeal.status, 0, noDeal.stderr);
  assert.equal(JSON.parse(noDeal.stdout).decision.status, 'no-deal');
  assert.ok(!noDeal.stdout.includes('400000'), 'CLI must not print the ceiling');
});

test('b2b-procurement demo runs end to end without leaking floor or ceiling', () => {
  const res = spawnSync(process.execPath, [join(b2b, 'demo.mjs')], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /acme-supplies/);
  assert.match(res.stdout, /"status": "winner"/);
  assert.match(res.stdout, /sealedquote_receipt=/);
  assert.match(res.stdout, /"receiptValid": true/);
  for (const secret of ['floorPrice', '565000', '500000', '540000']) {
    assert.ok(!res.stdout.includes(secret), `demo output leaked ${secret}`);
  }
});

test('schemas are valid JSON Schema documents with urn ids; openapi is spec-only', () => {
  for (const name of ['catalog', 'rfq', 'quote', 'receipt']) {
    const schema = JSON.parse(readFileSync(join(root, 'schemas', `${name}.schema.json`), 'utf8'));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.$id, `urn:sealedquote:schema:${name}`);
    assert.equal(schema.type, 'object');
  }
  const openapi = readFileSync(join(root, 'openapi.yaml'), 'utf8');
  assert.match(openapi, /SPEC ONLY/);
  assert.match(openapi, /no HTTP server implementation yet/);
  for (const path of ['/rfq:', '/quotes:', '/negotiate:', '/handoff:', '/receipts/{id}:']) {
    assert.ok(openapi.includes(path), `openapi missing ${path}`);
  }
  assert.ok(!/sealedquote\.dev/.test(openapi), 'openapi must not claim an unowned domain');
});

test('example catalogs and RFQ pass library validation', () => {
  for (const file of ['seller-acme.json', 'seller-globex.json', 'seller-initech.json']) {
    const catalog = JSON.parse(readFileSync(join(b2b, file), 'utf8'));
    assert.equal(catalog.fictional, true);
    assert.equal(validateCatalog(catalog).shop.currency, 'USD');
  }
  const exampleRfq = JSON.parse(readFileSync(join(b2b, 'rfq.json'), 'utf8'));
  assert.deepEqual(validateRfq(exampleRfq).items, [{ id: 'saas-seat', qty: 50 }]);
  const regional = JSON.parse(readFileSync(join(root, 'examples', 'whatsapp-regional', 'catalog.json'), 'utf8'));
  assert.equal(regional.shop.whatsapp, '620000000000');
  assert.equal(validateCatalog(regional).productCount, 6);
});

test('negotiation rejects {catalog} entries; requestQuotes still accepts them', () => {
  const catalog = {
    shop: { id: 'solo', name: 'Solo (Fictional)', currency: 'USD' },
    products: [{ id: 'saas-seat', name: 'Seat', price: 12000, stock: 500, floorPrice: 10000, counterPrice: 11250 }],
  };
  assert.throws(
    () => negotiateWithSellers([{ catalog }], rfq, 520000),
    (err) => err.code === 'ERR_SELLERS' && /persistent store/.test(err.message),
  );
  assert.throws(() => negotiateWithSeller({ catalog }, rfq, 520000), SealedQuoteError);
  // Quoting with {catalog} reveals list totals only, so it stays allowed.
  assert.equal(requestQuotes([{ catalog }], rfq).quotes[0].total, 600000);
  // The persistent-store path works and locks after one round.
  const store = createStore(catalog);
  assert.equal(negotiateWithSellers([store], rfq, 520000).quotes[0].status, 'accepted');
  assert.throws(() => negotiateWithSellers([store], { ...rfq, id: 'lain' }, 520000), SealedQuoteError);
});

test('multi-seller negotiation is atomic: one locked seller consumes nobody', () => {
  const list = sellers();
  // Burn acme's round first.
  negotiateWithSeller(list[0], rfq, 520000);
  // Now the whole batch must fail WITHOUT consuming globex's round.
  assert.throws(
    () => negotiateWithSellers(list, rfq, 520000),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  const globex = negotiateWithSeller(list[1], rfq, 520000);
  assert.equal(globex.status, 'countered');
  assert.equal(globex.total, 560000);
  // Same store instance twice under different sellerIds: also atomic.
  const fresh = sellers()[0];
  assert.throws(
    () => negotiateWithSellers([{ sellerId: 'satu', store: fresh }, { sellerId: 'dua', store: fresh }], rfq, 520000),
    (err) => err.code === 'ERR_NEGOTIATION_ROUND_EXCEEDED',
  );
  assert.equal(negotiateWithSeller(fresh, rfq, 520000).status, 'accepted');
});

test('arbitrate validates quote consistency (currency, rfqId, totals, status)', () => {
  const ok = [
    { sellerId: 'a', status: 'accepted', total: 500000, listTotal: 600000, currency: 'USD', rfqId: 'r1', round: 1 },
    { sellerId: 'b', status: 'rejected', listTotal: 575000, currency: 'USD', rfqId: 'r1', round: 1 },
    { sellerId: 'c', status: 'unavailable', currency: 'USD', rfqId: 'r1' },
  ];
  const decision = arbitrate(ok, { ceiling: CEILING });
  assert.equal(decision.winner.sellerId, 'a');
  assert.equal(decision.eligible, 1);
  const bad = [
    [{ sellerId: 'a', status: 'quoted', total: 100 }], // currency missing
    [...ok, { sellerId: 'd', status: 'quoted', total: 1, currency: 'EUR', rfqId: 'r1' }],
    [...ok, { sellerId: 'd', status: 'quoted', total: 1, currency: 'USD', rfqId: 'r2' }],
    [{ sellerId: 'a', status: 'quoted', total: 100, currency: 'USD', rfqId: 'r1' },
     { sellerId: 'b', status: 'quoted', total: 90, currency: 'USD' }], // rfqId on one only
    [{ sellerId: 'a', status: 'quoted', total: 1.5, currency: 'USD' }],
    [{ sellerId: 'a', status: 'quoted', total: Number.MAX_SAFE_INTEGER + 1, currency: 'USD' }],
    [{ sellerId: 'a', status: 'quoted', total: 200, listTotal: 100, currency: 'USD' }],
    [{ sellerId: 'a', status: 'rejected', total: 1, currency: 'USD' }],
    [{ sellerId: 'a', status: 'unavailable', total: 1, currency: 'USD' }],
    [{ sellerId: 'a', status: 'menang', total: 1, currency: 'USD' }],
    [{ sellerId: 'a', status: 'quoted', total: 100, currency: 'usd' }],
  ];
  for (const [i, quotes] of bad.entries()) {
    assert.throws(
      () => arbitrate(quotes, { ceiling: CEILING }),
      (err) => err.code === 'ERR_ARBITER' && !err.message.includes(String(CEILING)),
      `variant ${i} must be rejected without echoing the ceiling`,
    );
  }
});
